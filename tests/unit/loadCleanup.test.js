jest.mock('../../src/config/prisma', () => ({createDatabase: jest.fn()}));

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createDatabase} = require('../../src/config/prisma');
const {validateConfig, fixtureForSeed, writeJson} = require('../../load/scripts/helpers');
const {cleanup} = require('../../load/scripts/cleanup');
const {report} = require('../../load/scripts/report');

describe('guarded load cleanup and report validity', () => {
  let directory; let config; let manifest; let tx; let database;
  const fixture = fixtureForSeed(10);
  beforeEach(async () => {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'messenger-load-owned-'));
    config = validateConfig({LOAD_DATABASE_URL: 'postgresql://user:secret@localhost/sample_load', LOAD_UPLOAD_ROOT: path.join(directory, 'uploads'), LOAD_ARTIFACT_ROOT: path.join(directory, 'artifacts'), LOAD_PYTHON: '/usr/bin/python3'}, 'sample');
    await fs.mkdir(config.artifactRoot, {recursive: true}); await fs.mkdir(config.uploadRoot, {recursive: true});
    manifest = {measurementVersion: 2, runId: config.runId, targetHash: config.targetHash, projectName: config.projectName, uploadRoot: config.uploadRoot, artifactRoot: config.artifactRoot, environment: 'kaggle', seed: 10, fixture: {checksum: fixture.checksum}, fixtureIds: {users: fixture.users.map(row => row.id), rooms: fixture.rooms.map(row => row.id)}, status: 'VERIFIED', runCompleted: true, parameters: {kind: 'smoke', users: 3, scenario: 'hot-room-chat', measureSeconds: 5}, appShutdown: {forced: false, exitCode: 0, signal: null}, generatorShutdown: {forced: false, exitCode: 0, signal: null}};
    await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
    await writeJson(path.join(config.uploadRoot, '.messenger-load-owner.json'), {runId: config.runId, targetHash: config.targetHash});
    tx = {user: {findMany: jest.fn().mockResolvedValue(fixture.users), deleteMany: jest.fn()}, chatRoom: {count: jest.fn().mockResolvedValue(0), deleteMany: jest.fn()}, chatMessage: {count: jest.fn().mockResolvedValue(0)}, roomMembership: {count: jest.fn().mockResolvedValue(0)}};
    database = {prisma: {$connect: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([{name: 'sample_load', schema: 'public'}]), $transaction: jest.fn(callback => callback(tx))}, close: jest.fn()};
    createDatabase.mockReturnValue(database);
  });
  afterEach(async () => { await fs.rm(directory, {recursive: true, force: true}); });

  test.each(['lock', 'owner', 'connection', 'foreign-room', 'foreign-message', 'outsider-message', 'outsider-membership'])('refuses destructive cleanup on %s mismatch', async failure => {
    if (failure === 'lock') await fs.writeFile(path.join(config.artifactRoot, '.run.lock'), 'owned');
    if (failure === 'owner') await writeJson(path.join(config.uploadRoot, '.messenger-load-owner.json'), {runId: 'other', targetHash: config.targetHash});
    if (failure === 'connection') database.prisma.$queryRaw.mockResolvedValue([{name: 'development_dev', schema: 'public'}]);
    if (failure === 'foreign-room') tx.chatRoom.count.mockResolvedValue(1);
    if (failure === 'foreign-message') tx.chatMessage.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);
    if (failure === 'outsider-message') tx.chatMessage.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
    if (failure === 'outsider-membership') tx.roomMembership.count.mockResolvedValue(1);
    await expect(cleanup(config, {})).rejects.toThrow();
    expect(tx.chatRoom.deleteMany).not.toHaveBeenCalled(); expect(tx.user.deleteMany).not.toHaveBeenCalled();
    expect((await fs.stat(config.uploadRoot)).isDirectory()).toBe(true);
  });
  test('removes only claimed fixture/root while retaining public evidence and removing sessions', async () => {
    await fs.writeFile(path.join(config.artifactRoot, 'runtime.json'), 'private sessions');
    await fs.writeFile(path.join(config.artifactRoot, 'verification.json'), 'public evidence');
    const result = await cleanup(config, {});
    expect(result.cleanedAt).toBeDefined();
    expect(tx.chatRoom.deleteMany).toHaveBeenCalledWith({where: {id: {in: manifest.fixtureIds.rooms}}});
    expect(tx.user.deleteMany).toHaveBeenCalledWith({where: {id: {in: manifest.fixtureIds.users}}});
    await expect(fs.access(config.uploadRoot)).rejects.toThrow(); await expect(fs.access(path.join(config.artifactRoot, 'runtime.json'))).rejects.toThrow();
    expect(await fs.readFile(path.join(config.artifactRoot, 'verification.json'), 'utf8')).toBe('public evidence');
  });

  async function reportArtifacts({evidenceComplete = true, executionStatus = 'DONE', correctnessPassed = true} = {}) {
    for (const name of ['capture-manifest.json', 'pre-shutdown-quiescence.json', 'database-before-shutdown.json', 'database-after-shutdown.json', 'external-processes.jsonl', 'postgres-observations.jsonl', 'locust-stats.csv', 'locust-history.csv', 'locust-failures.csv', 'locust-report.html', 'delivery-samples.jsonl', 'send-attempts.jsonl', 'app.log', 'runner.log']) await fs.writeFile(path.join(config.artifactRoot, name), 'test');
    await writeJson(path.join(config.artifactRoot, 'phase-times.json'), {status: 'DONE', valid: true, readyUsers: 3, requestedUsers: 3, measurementSeconds: 5});
    await writeJson(path.join(config.artifactRoot, 'verification.json'), {valid: correctnessPassed, correctnessPassed});
    await writeJson(path.join(config.artifactRoot, 'socket-summary.json'), {http: {rps: 5}});
    await writeJson(path.join(config.artifactRoot, 'delivery-summary.json'), {byTransport: {socket: {expected: 10, timely: 10, late: 0, unobserved: 0}}});
    await writeJson(path.join(config.artifactRoot, 'measurement-quality.json'), {executionStatus, evidenceComplete, correctnessPassed, generatorQualified: null});
    await writeJson(path.join(config.artifactRoot, 'monitor-summary.json'), {evidenceComplete: true});
  }
  test('smoke DONE is excluded from baseline and internal application metrics remain unmeasured', async () => {
    await reportArtifacts();
    const result = await report(config, {});
    expect(result.status).toBe('DONE'); expect(result.baseline).toBe(false);
    expect(result.measurementVersion).toBe(2);
    expect(result.generatorQualified).toBeNull();
    expect(result.missingMetrics).toContain('application event-loop lag');
    expect(result.missingMetrics).toContain('application pool wait');
    expect(result.missingMetrics.some(metric => metric.includes('resources.csv'))).toBe(false);
  });
  test.each([{evidenceComplete: false}, {executionStatus: 'FAILED'}, {correctnessPassed: false}])('cannot report DONE with invalid measurement %j', async mutation => {
    await reportArtifacts(mutation);
    expect((await report(config, {})).status).toBe('FAILED');
  });
  test('legacy reports are rejected instead of being reinterpreted as v2', async () => {
    manifest.measurementVersion = 1;
    await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
    await expect(report(config, {})).rejects.toThrow(/version 2/);
  });
  test('missing required artifacts invalidate report', async () => {
    await reportArtifacts(); await fs.rm(path.join(config.artifactRoot, 'send-attempts.jsonl'));
    expect((await report(config, {})).status).toBe('FAILED');
  });
});
