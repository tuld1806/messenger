const request = require('supertest');
const bcrypt = require('bcryptjs');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { inspect } = require('node:util');
const { createTestDatabase } = require('../helpers/database');
const { createDependencies } = require('../../src/dependencies');
const createApp = require('../../src/app');

const PASSWORD = '  phase1-password-123  ';
const INITIAL_TIME = Date.UTC(2026, 11, 6, 8, 0, 0);
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const USER_FIELDS = ['id', 'username', 'displayName', 'avatarUrl', 'presence', 'statusText'];

jest.setTimeout(30_000);

describe('phase 1 authentication and profile API with PostgreSQL', () => {
  let database;
  let dependencies;
  let config;
  let app;
  let now;
  let disconnectSession;
  let publisher;
  let logger;
  let secrets;

  beforeAll(async () => {
    const databaseUrl = process.env.TEST_DATABASE_URL;
    const uploadRoot = process.env.TEST_UPLOAD_ROOT;
    if (!databaseUrl || !uploadRoot) {
      throw new Error('Auth integration tests require TEST_DATABASE_URL and TEST_UPLOAD_ROOT.');
    }

    const parsedUrl = new URL(databaseUrl);
    if (!['postgresql:', 'postgres:'].includes(parsedUrl.protocol)
      || !decodeURIComponent(parsedUrl.pathname.slice(1)).endsWith('_test')) {
      throw new Error('Auth integration tests require a PostgreSQL database ending in _test.');
    }
    if (resolve(uploadRoot) === resolve(process.env.UPLOAD_ROOT || './storage')) {
      throw new Error('TEST_UPLOAD_ROOT must be separate from the application upload root.');
    }

    config = {
      nodeEnv: 'test',
      port: 0,
      databaseUrl,
      sessionTtlSeconds: 86_400,
      uploadRoot: resolve(uploadRoot),
      corsOrigins: [],
    };
    database = await createTestDatabase();
  }, 60_000);

  beforeEach(async () => {
    await database.reset();
    now = INITIAL_TIME;
    disconnectSession = jest.fn().mockResolvedValue(undefined);
    publisher = { publish: jest.fn().mockResolvedValue(undefined) };
    logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
    secrets = new Set([PASSWORD, config.databaseUrl]);
    const databasePassword = decodeURIComponent(new URL(config.databaseUrl).password);
    if (databasePassword) secrets.add(databasePassword);
    dependencies = await createDependencies({
      config,
      database,
      clock: () => now,
      disconnectSession,
      publisher,
      logger,
    });
    app = createApp({ config, ...dependencies, logger });
  });

  afterEach(() => {
    if (!logger || !secrets) return;
    const logs = inspect([...logger.error.mock.calls, ...logger.warn.mock.calls], { depth: 8 });
    for (const secret of secrets) {
      expect(logs).not.toContain(secret);
    }
    // Phase 3 publishes only sanitized UserDTOs after auth/profile commits.
    for (const [event] of publisher.publish.mock.calls) {
      expect(event.type).toBe('USER_UPDATED');
      expect(Object.keys(event.payload).sort()).toEqual(['avatarUrl', 'displayName', 'id', 'presence', 'statusText', 'username']);
    }
  });

  afterAll(async () => {
    if (dependencies) await dependencies.close();
    else if (database) await database.close();
  });

  function expectUserDTO(user, expected = {}) {
    expect(Object.keys(user).sort()).toEqual([...USER_FIELDS].sort());
    expect(user.id).toMatch(UUID_V4);
    expect(user).toMatchObject(expected);
    expect(user.avatarUrl === null || typeof user.avatarUrl === 'string').toBe(true);
    expect(user.statusText === null || typeof user.statusText === 'string').toBe(true);
  }

  function expectError(response, status, code) {
    expect(response.status).toBe(status);
    expect(Object.keys(response.body)).toEqual(['error']);
    expect(Object.keys(response.body.error).sort()).toEqual(['code', 'message']);
    expect(response.body.error.code).toBe(code);
    expect(typeof response.body.error.message).toBe('string');
    expect(response.body.error.message.length).toBeGreaterThan(0);
    expect(response.text).not.toMatch(/PrismaClient|password_hash|postgresql:\/\/|node_modules|\bat .*\.js:\d/);
  }

  async function register(input = {}) {
    const response = await request(app).post('/api/auth/register').send({
      username: 'alice_user',
      password: PASSWORD,
      ...input,
    });
    expect(response.status).toBe(201);
    return response.body.data;
  }

  async function login(username = 'alice_user', password = PASSWORD) {
    const response = await request(app).post('/api/auth/login').send({ username, password });
    expect(response.status).toBe(200);
    secrets.add(response.body.data.sessionId);
    return response.body.data;
  }

  function withSession(method, url, sessionId) {
    return request(app)[method](url).set('Authorization', `Bearer ${sessionId}`);
  }

  async function waitForBlockedUserLocks(expectedCount) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const [result] = await database.prisma.$queryRaw`
        SELECT COUNT(*)::integer AS count FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND query LIKE '%FROM users%FOR UPDATE%'
      `;
      if (result.count >= expectedCount) return;
      await new Promise((complete) => setTimeout(complete, 10));
    }
    throw new Error('Concurrent auth mutations did not both wait for the held user row lock.');
  }

  test('health remains a public text endpoint', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.text).toBe('OK');
  });

  test('registration normalizes identity, hashes the unchanged password and creates no session', async () => {
    const user = await register({ username: '  Alice_01  ', displayName: '  Alice 😀  ' });
    expectUserDTO(user, {
      username: 'alice_01',
      displayName: 'Alice 😀',
      avatarUrl: null,
      presence: 'OFFLINE',
      statusText: null,
    });

    const storedUser = await database.prisma.user.findUnique({ where: { id: user.id } });
    const credential = await database.prisma.userCredential.findUnique({ where: { userId: user.id } });
    expect(storedUser.username).toBe('alice_01');
    expect(credential.passwordHash).not.toBe(PASSWORD);
    expect(bcrypt.getRounds(credential.passwordHash)).toBe(10);
    expect(await bcrypt.compare(PASSWORD, credential.passwordHash)).toBe(true);
    expect(await bcrypt.compare(PASSWORD.trim(), credential.passwordHash)).toBe(false);
    expect(await database.prisma.session.count()).toBe(0);

    const publicProfile = await request(app).get(`/api/user/${user.id}`);
    expect(publicProfile.status).toBe(200);
    expect(publicProfile.body).toEqual({ data: user });
    const me = await request(app).get('/api/auth/me');
    expectError(me, 401, 'SESSION_REQUIRED');
  });

  test('omitted displayName defaults to the normalized username', async () => {
    const user = await register({ username: ' Fallback.User ' });
    expectUserDTO(user, { username: 'fallback.user', displayName: 'fallback.user' });
  });

  test('Unicode limits count code points while bcrypt limits password bytes', async () => {
    const password = '😀'.repeat(18);
    const displayName = '😀'.repeat(64);
    const user = await register({ displayName, password });
    expect(user.displayName).toBe(displayName);
    const session = await login('alice_user', password);
    expectUserDTO(session.user, { displayName });
    expect(Buffer.byteLength(password, 'utf8')).toBe(72);
  });

  test('passwords retain a valid NUL byte rather than sharing the database text restriction', async () => {
    const password = 'valid-password\u0000after';
    const user = await register({ password });
    const session = await login('alice_user', password);
    expectUserDTO(session.user, { id: user.id });
    const truncatedPassword = await request(app).post('/api/auth/login').send({
      username: 'alice_user', password: 'valid-password',
    });
    expectError(truncatedPassword, 401, 'INVALID_CREDENTIALS');
  });

  test.each([
    ['missing username', { username: undefined }],
    ['non-string username', { username: 123 }],
    ['short username', { username: 'ab' }],
    ['invalid username characters', { username: 'invalid user' }],
    ['username raw length before trimming', { username: `${'a'.repeat(32)} ` }],
    ['missing password', { password: undefined }],
    ['non-string password', { password: 123456 }],
    ['fewer than six password code points', { password: '😀'.repeat(5) }],
    ['more than 72 password bytes', { password: '😀'.repeat(19) }],
    ['ill-formed password UTF-16', { password: 'valid-password\ud800' }],
    ['non-string displayName', { displayName: 123 }],
    ['null displayName', { displayName: null }],
    ['blank displayName', { displayName: '   ' }],
    ['NUL in displayName', { displayName: 'Alice\u0000Name' }],
    ['unpaired high surrogate in displayName', { displayName: 'Alice\ud800' }],
    ['unpaired low surrogate in displayName', { displayName: 'Alice\udc00' }],
    ['displayName above 64 code points', { displayName: '😀'.repeat(65) }],
    ['displayName raw length before trimming', { displayName: `${'a'.repeat(64)} ` }],
    ['unsupported fields', { role: 'admin' }],
  ])('registration rejects %s without partial persistence', async (_label, input) => {
    const response = await request(app).post('/api/auth/register').send({
      username: 'validation_user',
      password: PASSWORD,
      ...input,
    });
    expectError(response, 400, 'VALIDATION_ERROR');
    expect(await database.prisma.user.count()).toBe(0);
    expect(await database.prisma.userCredential.count()).toBe(0);
    expect(await database.prisma.session.count()).toBe(0);
  });

  test('concurrent registrations for the same normalized username produce one complete account', async () => {
    const responses = await Promise.all([
      request(app).post('/api/auth/register').send({ username: 'Race.User', password: PASSWORD }),
      request(app).post('/api/auth/register').send({ username: ' race.user ', password: PASSWORD }),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expectError(responses.find((response) => response.status === 409), 409, 'USERNAME_TAKEN');
    const user = await database.prisma.user.findUnique({ where: { username: 'race.user' } });
    expect(await database.prisma.user.count()).toBe(1);
    expect(await database.prisma.userCredential.count({ where: { userId: user.id } })).toBe(1);
    expect(await database.prisma.session.count()).toBe(0);
  });

  test('a real credential insert failure rolls back the user and returns a sanitized error', async () => {
    const failureMarker = 'private-credential-write-failure';
    secrets.add(failureMarker);
    await database.prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION test_auth_reject_credential() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'private-credential-write-failure';
      END;
      $$
    `);
    await database.prisma.$executeRawUnsafe(`
      CREATE TRIGGER test_auth_reject_credential
      BEFORE INSERT ON user_credentials
      FOR EACH ROW EXECUTE FUNCTION test_auth_reject_credential()
    `);
    try {
      const response = await request(app).post('/api/auth/register').send({
        username: 'rollback_user',
        password: PASSWORD,
      });
      expectError(response, 500, 'INTERNAL_ERROR');
      expect(response.text).not.toContain(failureMarker);
      expect(await database.prisma.user.count()).toBe(0);
      expect(await database.prisma.userCredential.count()).toBe(0);
      expect(await database.prisma.session.count()).toBe(0);
      expect(disconnectSession).not.toHaveBeenCalled();
    } finally {
      await database.prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS test_auth_reject_credential ON user_credentials');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_auth_reject_credential()');
    }
  });

  test('login returns an opaque 24-hour database session and a public user DTO', async () => {
    const user = await register();
    const session = await login(' ALICE_USER ');
    expect(Object.keys(session).sort()).toEqual(['expiresAt', 'sessionId', 'user']);
    expect(session.sessionId).toMatch(UUID_V4);
    expect(Number.isSafeInteger(session.expiresAt)).toBe(true);
    expect(session.expiresAt).toBe(now + 86_400_000);
    expectUserDTO(session.user, { id: user.id, presence: 'ONLINE' });
    const storedSession = await database.prisma.session.findUnique({ where: { id: session.sessionId } });
    expect(storedSession).toMatchObject({
      userId: user.id,
      createdAt: BigInt(now),
      expiresAt: BigInt(session.expiresAt),
    });
    const response = await withSession('get', '/api/auth/me', session.sessionId);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ data: session.user });
  });

  test('wrong-password and unknown-user logins return the same error without a session or presence change', async () => {
    const user = await register();
    const wrongPassword = await request(app).post('/api/auth/login').send({
      username: 'alice_user', password: 'wrong-password',
    });
    const missingUser = await request(app).post('/api/auth/login').send({
      username: 'missing_user', password: 'wrong-password',
    });
    expectError(wrongPassword, 401, 'INVALID_CREDENTIALS');
    expectError(missingUser, 401, 'INVALID_CREDENTIALS');
    expect(wrongPassword.body).toEqual(missingUser.body);
    expect(await database.prisma.session.count()).toBe(0);
    expect((await database.prisma.user.findUnique({ where: { id: user.id } })).presence).toBe('OFFLINE');
    expect(disconnectSession).not.toHaveBeenCalled();
  });

  test('logout revokes one session, preserves another and sets OFFLINE only after the last session ends', async () => {
    const user = await register();
    const first = await login();
    const second = await login();
    expect(first.sessionId).not.toBe(second.sessionId);
    const patch = await withSession('patch', '/api/user/me', first.sessionId).send({ presence: 'AWAY' });
    expect(patch.status).toBe(200);

    const logout = await withSession('post', '/api/auth/logout', first.sessionId);
    expect(logout.status).toBe(200);
    expect(logout.body).toEqual({ data: {} });
    expect(disconnectSession).toHaveBeenCalledTimes(1);
    expect(disconnectSession).toHaveBeenCalledWith(first.sessionId, 'logged_out');
    expect(await database.prisma.session.findUnique({ where: { id: first.sessionId } })).toBeNull();
    expect(await database.prisma.session.findUnique({ where: { id: second.sessionId } })).not.toBeNull();

    const stillAuthenticated = await withSession('get', '/api/auth/me', second.sessionId);
    expect(stillAuthenticated.status).toBe(200);
    expect(stillAuthenticated.body.data.presence).toBe('AWAY');
    expectError(await withSession('get', '/api/auth/me', first.sessionId), 401, 'SESSION_INVALID');
    expectError(await withSession('post', '/api/auth/logout', first.sessionId), 401, 'SESSION_INVALID');
    expect(disconnectSession).toHaveBeenCalledTimes(1);

    expect((await withSession('post', '/api/auth/logout', second.sessionId)).status).toBe(200);
    const publicProfile = await request(app).get(`/api/user/${user.id}`);
    expect(publicProfile.body.data.presence).toBe('OFFLINE');
    expect((await database.prisma.user.findUnique({ where: { id: user.id } })).presence).toBe('OFFLINE');
    expect(disconnectSession).toHaveBeenCalledWith(second.sessionId, 'logged_out');
  });

  test('expiry at the exact deadline cleans up that session and preserves a later session', async () => {
    await register();
    const first = await login();
    now += 1000;
    const second = await login();
    now = first.expiresAt;

    expectError(await withSession('get', '/api/auth/me', first.sessionId), 401, 'SESSION_EXPIRED');
    expect(await database.prisma.session.findUnique({ where: { id: first.sessionId } })).toBeNull();
    expect(disconnectSession).toHaveBeenCalledWith(first.sessionId, 'expired');
    const active = await withSession('get', '/api/auth/me', second.sessionId);
    expect(active.status).toBe(200);
    expect(active.body.data.presence).toBe('ONLINE');
  });

  test('public profiles report effective OFFLINE after the last session expires before lazy cleanup', async () => {
    const user = await register();
    const session = await login();
    now = session.expiresAt;
    const response = await request(app).get(`/api/user/${user.id}`);
    expect(response.status).toBe(200);
    expect(response.body.data.presence).toBe('OFFLINE');

    expectError(await withSession('get', '/api/auth/me', session.sessionId), 401, 'SESSION_EXPIRED');
    expect(await database.prisma.session.count({ where: { userId: user.id } })).toBe(0);
    expect((await database.prisma.user.findUnique({ where: { id: user.id } })).presence).toBe('OFFLINE');
    expect(disconnectSession).toHaveBeenCalledWith(session.sessionId, 'expired');
  });

  test('concurrent login and logout leave the new session active and presence ONLINE', async () => {
    const user = await register();
    const first = await login();
    let signalLocked;
    let signalFailed;
    let releaseLock;
    const locked = new Promise((complete, reject) => { signalLocked = complete; signalFailed = reject; });
    const release = new Promise((complete) => { releaseLock = complete; });
    const lockHolder = database.prisma.$transaction(async (client) => {
      await client.$queryRaw`SELECT uuid FROM users WHERE uuid = ${user.id}::uuid FOR UPDATE`;
      signalLocked();
      await release;
    }, { timeout: 15_000 });
    lockHolder.catch(signalFailed);
    await locked;

    const requests = [
      withSession('post', '/api/auth/logout', first.sessionId).then((response) => response),
      request(app).post('/api/auth/login').send({ username: 'alice_user', password: PASSWORD }).then((response) => response),
    ];
    let responses;
    try {
      await waitForBlockedUserLocks(2);
    } finally {
      releaseLock();
      await lockHolder;
      responses = await Promise.all(requests);
    }
    const [logout, nextLogin] = responses;
    expect(logout.status).toBe(200);
    expect(nextLogin.status).toBe(200);
    const next = nextLogin.body.data;
    secrets.add(next.sessionId);
    expect(await database.prisma.session.count({ where: { userId: user.id } })).toBe(1);
    expect(await database.prisma.session.findUnique({ where: { id: next.sessionId } })).not.toBeNull();
    expect((await database.prisma.user.findUnique({ where: { id: user.id } })).presence).toBe('ONLINE');
    const profile = await withSession('get', '/api/auth/me', next.sessionId);
    expect(profile.status).toBe(200);
    expect(profile.body.data.presence).toBe('ONLINE');
    expect(disconnectSession).toHaveBeenCalledTimes(1);
    expect(disconnectSession).toHaveBeenCalledWith(first.sessionId, 'logged_out');
  });

  test('a failed post-commit disconnect hook does not undo logout or expose its error', async () => {
    await register();
    const session = await login();
    disconnectSession.mockRejectedValueOnce(new Error(`private hook failure ${session.sessionId} ${PASSWORD}`));
    const logout = await withSession('post', '/api/auth/logout', session.sessionId);
    expect(logout.status).toBe(200);
    expect(logout.body).toEqual({ data: {} });
    expect(await database.prisma.session.findUnique({ where: { id: session.sessionId } })).toBeNull();
    expectError(await withSession('get', '/api/auth/me', session.sessionId), 401, 'SESSION_INVALID');
    expect(logger.error).toHaveBeenCalled();
  });

  test('profile updates preserve omitted fields and normalize an empty status to null', async () => {
    const user = await register();
    const session = await login();
    const displayName = '😀'.repeat(64);
    const statusText = '😀'.repeat(128);
    const update = await withSession('patch', '/api/user/me', session.sessionId).send({
      displayName, presence: 'BUSY', statusText,
    });
    expect(update.status).toBe(200);
    expectUserDTO(update.body.data, { id: user.id, displayName, presence: 'BUSY', statusText });

    const clearStatus = await withSession('patch', '/api/user/me', session.sessionId).send({ statusText: '   ' });
    expect(clearStatus.status).toBe(200);
    expectUserDTO(clearStatus.body.data, { displayName, presence: 'BUSY', statusText: null });
    const setStatus = await withSession('patch', '/api/user/me', session.sessionId).send({ statusText: 'back soon' });
    expect(setStatus.status).toBe(200);
    const clearWithNull = await withSession('patch', '/api/user/me', session.sessionId).send({ statusText: null });
    expect(clearWithNull.status).toBe(200);
    expectUserDTO(clearWithNull.body.data, { displayName, presence: 'BUSY', statusText: null });
    const publicProfile = await request(app).get(`/api/user/${user.id}`);
    expect(publicProfile.body).toEqual(clearWithNull.body);
  });

  test.each([
    ['blank displayName', { displayName: '  ' }],
    ['non-string displayName', { displayName: 10 }],
    ['null displayName', { displayName: null }],
    ['displayName above 64 code points', { displayName: '😀'.repeat(65) }],
    ['displayName raw length before trimming', { displayName: `${'a'.repeat(64)} ` }],
    ['NUL in displayName', { displayName: 'Alice\u0000Name' }],
    ['statusText above 128 code points', { statusText: '😀'.repeat(129) }],
    ['statusText raw length before trimming', { statusText: `${'a'.repeat(128)} ` }],
    ['non-string statusText', { statusText: false }],
    ['NUL in statusText', { statusText: 'status\u0000text' }],
    ['ill-formed statusText UTF-16', { statusText: 'status\ud800' }],
    ['unknown presence', { presence: 'INVISIBLE' }],
    ['non-string presence', { presence: true }],
    ['unsupported avatar URL', { avatarUrl: 'https://invalid.example/avatar.png' }],
    ['unsupported identity', { id: randomUUID() }],
  ])('profile rejects %s without changing the user', async (_label, input) => {
    const user = await register();
    const session = await login();
    const before = await database.prisma.user.findUnique({ where: { id: user.id } });
    const response = await withSession('patch', '/api/user/me', session.sessionId).send(input);
    expectError(response, 400, 'VALIDATION_ERROR');
    expect(await database.prisma.user.findUnique({ where: { id: user.id } })).toEqual(before);
  });

  test('public user lookup rejects invalid optional tokens and does not expose stored private paths', async () => {
    const user = await register();
    const privatePath = '/private-phase1-storage/internal-avatar.png';
    await database.prisma.user.update({ where: { id: user.id }, data: { avatarPath: privatePath } });
    const response = await request(app).get(`/api/user/${user.id}`);
    expect(response.status).toBe(200);
    expectUserDTO(response.body.data, { id: user.id });
    expect(response.text).not.toContain(privatePath);

    const invalidSessionId = randomUUID();
    expectError(await withSession('get', `/api/user/${user.id}`, invalidSessionId), 401, 'SESSION_INVALID');
    expectError(await request(app).get('/api/user/not-a-uuid'), 400, 'VALIDATION_ERROR');
    expectError(await request(app).get(`/api/user/${randomUUID()}`), 404, 'USER_NOT_FOUND');

    const session = await login();
    now = session.expiresAt;
    expectError(await withSession('get', `/api/user/${user.id}`, session.sessionId), 401, 'SESSION_EXPIRED');
  });

  test.each(['Basic abc123', 'Bearer', 'Bearer not-a-session', 'Bearer a b'])('protected API rejects malformed Authorization %s', async (header) => {
    const response = await request(app).get('/api/auth/me').set('Authorization', header);
    expect(response.status).toBe(401);
    expect(['SESSION_REQUIRED', 'SESSION_INVALID']).toContain(response.body.error.code);
    expect(Object.keys(response.body)).toEqual(['error']);
  });

  test('malformed JSON and unsupported routes use the same sanitized error envelope', async () => {
    const malformed = await request(app).post('/api/auth/register')
      .set('Content-Type', 'application/json').send('{"username":');
    expectError(malformed, 400, 'VALIDATION_ERROR');
    const unknown = await request(app).get('/api/does-not-exist');
    expectError(unknown, 404, 'NOT_FOUND');
  });
});
