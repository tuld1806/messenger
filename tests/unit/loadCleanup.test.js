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
    manifest = {runId: config.runId, targetHash: config.targetHash, projectName: config.projectName, uploadRoot: config.uploadRoot, artifactRoot: config.artifactRoot, environment: 'kaggle', seed: 10, fixture: {checksum: fixture.checksum}, fixtureIds: {users: fixture.users.map(row => row.id), rooms: fixture.rooms.map(row => row.id)}, status: 'VERIFIED', runCompleted: true, parameters: {users: 3, scenario: 'hot-room-chat', measureSeconds: 5, smoke: true}};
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

  async function reportArtifacts({seconds = 5, ready = 3, overflow = 0} = {}) {
    for (const name of ['fixture-summary.json', 'locust-stats.csv', 'locust-history.csv', 'locust-failures.csv', 'locust-report.html', 'delivery-samples.jsonl', 'send-attempts.jsonl', 'app.log', 'runner.log', 'resources.csv']) await fs.writeFile(path.join(config.artifactRoot, name), 'test');
    await writeJson(path.join(config.artifactRoot, 'phase-times.json'), {status: 'DONE', valid: true, readyUsers: ready, requestedUsers: 3, measurementSeconds: seconds});
    await writeJson(path.join(config.artifactRoot, 'verification.json'), {valid: true, status: 'DONE'});
    await writeJson(path.join(config.artifactRoot, 'socket-summary.json'), {http: {rps: 5}, missingMetrics: ['PostgreSQL CPU/RSS']});
    await writeJson(path.join(config.artifactRoot, 'delivery-summary.json'), {registryOverflow: overflow});
  }
  test('smoke DONE is excluded from baseline and generator metrics do not imply app/database metrics', async () => {
    await reportArtifacts();
    const result = await report(config, {});
    expect(result.status).toBe('DONE'); expect(result.baseline).toBe(false);
    expect(result.missingMetrics).toContain('PostgreSQL CPU/RSS');
    expect(result.missingMetrics).toContain('app and PostgreSQL process RSS');
    expect(result.missingMetrics.some(metric => metric.includes('app-db-resources.csv missing'))).toBe(true);
  });
  test.each([{seconds: 4}, {ready: 2}, {overflow: 1}])('cannot report DONE with invalid measurement %j', async mutation => {
    await reportArtifacts(mutation);
    expect((await report(config, {})).status).toBe('FAILED');
  });
  test('missing required artifacts invalidate report', async () => {
    await reportArtifacts(); await fs.rm(path.join(config.artifactRoot, 'send-attempts.jsonl'));
    expect((await report(config, {})).status).toBe('FAILED');
  });
});
