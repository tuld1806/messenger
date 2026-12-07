const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {parseArgs, validateConfig, noSymlinkPath, fixtureForSeed, loadManifest, writeJson, sourceChecksum, composeEnv} = require('../../load/scripts/helpers');
const {snapshotEvidence} = require('../../load/scripts/verify');
const {runnerArguments} = require('../../load/scripts/cli');

const env = {LOAD_DATABASE_URL: 'postgresql://load:secret@127.0.0.1:55433/messenger_load', LOAD_UPLOAD_ROOT: '/tmp/messenger-load-uploads', LOAD_ARTIFACT_ROOT: '/tmp/messenger-load-artifacts', LOAD_PYTHON: '/tmp/load-venv/bin/python'};
const baseline = ['--environment', 'local', '--run-id', 'sample-r1', '--scenario', 'shared-rooms-chat', '--users', '50', '--spawn-rate', '5', '--warmup-seconds', '60', '--measure-seconds', '180'];

describe('load isolation and strict CLI contract', () => {
  test.each(['LOAD_DATABASE_URL', 'LOAD_UPLOAD_ROOT', 'LOAD_ARTIFACT_ROOT', 'LOAD_PYTHON'])('requires explicit %s without development fallbacks', name => {
    const copy = {...env, DATABASE_URL: env.LOAD_DATABASE_URL, UPLOAD_ROOT: env.LOAD_UPLOAD_ROOT}; delete copy[name];
    expect(() => validateConfig(copy, 'run')).toThrow();
  });
  test.each(['postgresql://u:p@localhost/messenger_dev', 'postgresql://u:p@localhost/messenger_test', 'postgresql://u:p@localhost/messenger_load?schema=other', 'postgresql://u:p@localhost/messenger_load?options=-csearch_path%3Dother', 'postgresql://u:p@localhost/messenger_load%2F..'])('rejects unsafe database target %s', databaseUrl => {
    expect(() => validateConfig({...env, LOAD_DATABASE_URL: databaseUrl}, 'run')).toThrow();
  });
  test('rejects overlapping roots, filesystem root and production', () => {
    expect(() => validateConfig({...env, LOAD_UPLOAD_ROOT: '/'}, 'run')).toThrow();
    expect(() => validateConfig({...env, LOAD_UPLOAD_ROOT: `${env.LOAD_ARTIFACT_ROOT}/uploads`}, 'run')).toThrow();
    expect(() => validateConfig({...env, NODE_ENV: 'production'}, 'run')).toThrow();
    expect(() => validateConfig(env, '../escape')).toThrow();
  });
  test('strict arguments prevent silent typos, duplicate options and implicit shortened baseline', () => {
    expect(parseArgs('run', baseline)['timeout-seconds']).toBe(5);
    expect(() => parseArgs('run', [...baseline, '--unknown', '5'])).toThrow();
    expect(() => parseArgs('run', [...baseline, '--users', '100'])).toThrow();
    expect(() => parseArgs('prepare', ['--environment', 'local', '--run-id', 'run'])).toThrow();
    expect(() => parseArgs('run', baseline.map(value => value === '180' ? '2' : value))).toThrow(/baseline/i);
    expect(parseArgs('run', [...baseline.map(value => value === '180' ? '2' : value), '--kind','smoke']).kind).toBe('smoke');
    expect(parseArgs('run',baseline)['measurement-version']).toBe(2);
    expect(() => parseArgs('run',[...baseline,'--measurement-version','1'])).toThrow(/measurement-version/);
    expect(() => parseArgs('run',[...baseline,'--drain-seconds','10'])).toThrow();
    expect(() => parseArgs('cleanup', ['--run-id', '../../storage'])).toThrow();
  });
  test('preserves Python values as distinct arguments', () => {
    const args = runnerArguments(parseArgs('run', baseline), '/private/runtime.json', '/artifact root');
    expect(args).toContain('/artifact root'); expect(args).toContain('--timeout-seconds'); expect(args).not.toContain('--smoke');
  });
  test('per-run project and roots are isolated without a public password-derived verifier', () => {
    const a = validateConfig(env, 'run-a'); const b = validateConfig(env, 'run-b');
    expect(a.projectName).not.toBe(b.projectName); expect(a.uploadRoot).not.toBe(b.uploadRoot);
    expect(a.targetHash).toBe(validateConfig({...env, LOAD_DATABASE_URL: env.LOAD_DATABASE_URL.replace('secret', 'new-password')}, 'run-a').targetHash);
  });
  test('Compose application role cannot be the internal administrator or a PostgreSQL system role', () => {
    for (const username of ['messenger_load_admin', 'pg_monitor']) {
      const config = validateConfig({...env, LOAD_DATABASE_URL: env.LOAD_DATABASE_URL.replace('load:secret', `${username}:secret`)}, 'run');
      expect(() => composeEnv(config)).toThrow(/administration roles/);
    }
    const internal = new URL(composeEnv(validateConfig(env, 'run')).LOAD_COMPOSE_DATABASE_URL);
    expect(internal.username).toBe('load'); expect(internal.hostname).toBe('db'); expect(internal.port).toBe('5432');
  });
  test('cleanup manifest guard rejects mismatched run/database/root and symlink components', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'messenger-load-guard-'));
    try {
      const config = validateConfig({...env, LOAD_UPLOAD_ROOT: path.join(tmp, 'uploads'), LOAD_ARTIFACT_ROOT: path.join(tmp, 'artifacts')}, 'guard');
      await fs.mkdir(config.artifactRoot, {recursive: true});
      const manifest = {runId: config.runId, targetHash: config.targetHash, uploadRoot: config.uploadRoot, artifactRoot: config.artifactRoot, projectName: config.projectName, environment: 'local', seed: 1};
      await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
      expect((await loadManifest(config)).runId).toBe('guard');
      await expect(loadManifest({...config, targetHash: 'different'})).rejects.toThrow(/match/);
      await expect(loadManifest(config, {environment: 'kaggle'})).rejects.toThrow(/environment/);
      await expect(loadManifest(config, {seed: 2})).rejects.toThrow(/seed/);
      await fs.symlink(config.artifactBase, path.join(tmp, 'link'));
      await expect(noSymlinkPath(path.join(tmp, 'link', 'child'))).rejects.toThrow(/symbolic/);
      await writeJson(path.join(tmp, 'runtime.json'), {sessionId: 'private'}, true);
      expect((await fs.stat(path.join(tmp, 'runtime.json'))).mode & 0o777).toBe(0o600);
    } finally { await fs.rm(tmp, {recursive: true, force: true}); }
  });
});

test('source checksum follows workload bytes and paths while excluding documentation and caches', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'messenger-load-source-'));
  try {
    await fs.mkdir(path.join(tmp, 'load', '__pycache__'), {recursive: true});
    await fs.writeFile(path.join(tmp, 'load', 'v2_runner.py'), 'run=1');
    const before = sourceChecksum(tmp);
    await fs.writeFile(path.join(tmp, 'load', 'README.md'), 'updated instructions');
    await fs.writeFile(path.join(tmp, 'load', '__pycache__', 'v2_runner.py'), 'cached bytes');
    expect(sourceChecksum(tmp)).toBe(before);
    await fs.writeFile(path.join(tmp, 'load', 'v2_runner.py'), 'run=2');
    const changed = sourceChecksum(tmp); expect(changed).not.toBe(before);
    await fs.rename(path.join(tmp, 'load', 'v2_runner.py'), path.join(tmp, 'load', 'different.py'));
    expect(sourceChecksum(tmp)).not.toBe(changed);
  } finally { await fs.rm(tmp, {recursive: true, force: true}); }
});

describe('load fixture and database evidence', () => {
  const fixture = fixtureForSeed(20261206);
  test('seed is reproducible, complete and changes only when the seed changes', () => {
    expect(fixtureForSeed(20261206).checksum).toBe(fixture.checksum);
    expect(fixtureForSeed(1).checksum).not.toBe(fixture.checksum);
    expect(fixture.users).toHaveLength(100); expect(fixture.rooms).toHaveLength(11); expect(fixture.messages).toHaveLength(11000); expect(fixture.memberships).toHaveLength(200);
    expect(new Set(fixture.messages.map(row => row.id)).size).toBe(11000);
    expect(fixture.messages.every(row => [...row.content].length === 128)).toBe(true);
    const memberships = new Set(fixture.memberships.map(row => `${row.userId}:${row.roomId}`));
    expect(fixture.messages.every(row => memberships.has(`${row.senderId}:${row.roomId}`))).toBe(true);
  });
  const message = {id: '11111111-1111-4111-8111-111111111111', roomId: fixture.rooms[0].id, senderId: fixture.users[0].id, content: 'test send', sentAt: 1800000000000n};
  const evidence = (changes = {}) => snapshotEvidence(fixture, {messages:[...fixture.messages,message], users:fixture.users, rooms:fixture.rooms, memberships:fixture.memberships, sessions:100, credentials:100, ...changes}, 'a'.repeat(32), 42);
  test('snapshots only added rows with exact DTO values for offline evidence matching', () => {
    const result=evidence();expect(result.fixtureValid).toBe(true);expect(result.fixtureMessages).toBe(11000);
    expect(result.messages).toEqual([{...message,sentAt:String(message.sentAt)}]);
    expect(result.runNonce).toBe('a'.repeat(32));expect(result.snapshotAt).toBe(42);
    expect(JSON.stringify(result)).not.toMatch(/sessionId|passwordHash|databaseUrl/);
  });
  test('snapshot collection does not infer outcomes from persisted row counts', () => {
    const added=evidence();expect(added.fixtureValid).toBe(true);expect(added.messages).toHaveLength(1);
    const empty=evidence({messages:fixture.messages});expect(empty.fixtureValid).toBe(true);expect(empty.messages).toEqual([]);
    expect(added).not.toHaveProperty('successfulAttempts');expect(added).not.toHaveProperty('indeterminateAttempts');
  });
  test.each(['content','senderId','roomId','sentAt'])('detects modified seeded history field %s', field => {
    const messages=[{...fixture.messages[0],[field]:field === 'sentAt' ? 0n : 'changed'},...fixture.messages.slice(1),message];
    expect(evidence({messages}).fixtureValid).toBe(false);
  });
  test.each([
    ['users',fixture.users.slice(1)], ['rooms',fixture.rooms.slice(1)],
    ['memberships',fixture.memberships.slice(1)], ['sessions',99], ['credentials',99],
  ])('detects changed fixture %s', (key,value) => {
    const result=evidence({[key]:value});expect(result.fixtureValid).toBe(false);expect(result.errors.length).toBeGreaterThan(0);
  });
});
