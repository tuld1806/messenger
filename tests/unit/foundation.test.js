const request = require('supertest');
const createApp = require('../../src/app');
const {loadConfig} = require('../../src/config/env');
const {startServer} = require('../../src/server');

const base = {DATABASE_URL: 'postgresql://test:private@localhost/messenger_test'};
const logger = {info: jest.fn(), error: jest.fn(), warn: jest.fn()};

function appWith(overrides = {}) {
  const config = loadConfig(base);
  const authService = {register: jest.fn(), login: jest.fn(), authenticate: jest.fn(), getMe: jest.fn(), logout: jest.fn()};
  const userService = {getById: jest.fn(), updateMe: jest.fn()};
  return {app: createApp({config, authService, userService, logger, ...overrides}), authService, userService};
}

describe('explicit configuration', () => {
  test('requires PostgreSQL URL and never includes credentials in validation failures', () => {
    for (const DATABASE_URL of [undefined, '', 'mysql://user:secret@host/db', 'postgresql://user:secret@host/', 'postgresql://user:secret@host/db#fragment']) {
      expect(() => loadConfig({DATABASE_URL})).toThrow('Invalid or missing configuration: DATABASE_URL');
      try { loadConfig({DATABASE_URL}); } catch (error) { expect(error.message).not.toMatch(/secret|mysql|postgresql/); }
    }
  });
  test.each([
    ['PORT', '0'], ['PORT', '1.5'], ['PORT', '65536'], ['PORT', '12x'],
    ['SESSION_TTL_SECONDS', '-1'], ['SESSION_TTL_SECONDS', 'Infinity'],
    ['NODE_ENV', 'staging'], ['UPLOAD_ROOT', ''],
    ['CORS_ORIGINS', '*'], ['CORS_ORIGINS', 'https://example.com/'], ['CORS_ORIGINS', 'https://user:secret@example.com'],
  ])('rejects malformed %s=%s', (key, value) => expect(() => loadConfig({...base, [key]: value})).toThrow(key));
  test('applies documented defaults and exact CORS origin allowlist', () => {
    expect(loadConfig(base)).toMatchObject({nodeEnv: 'development', port: 3000, sessionTtlSeconds: 86400, corsOrigins: []});
    expect(loadConfig({...base, CORS_ORIGINS: 'https://example.com, http://localhost:5000'}).corsOrigins).toEqual(['https://example.com', 'http://localhost:5000']);
  });
});

describe('HTTP composition and error boundary', () => {
  test('health is text and does not contact auth/database services', async () => {
    const {app, authService} = appWith();
    const response = await request(app).get('/api/health').expect(200);
    expect(response.text).toBe('OK');
    expect(response.headers['content-type']).toMatch(/text\/plain/);
    expect(authService.authenticate).not.toHaveBeenCalled();
  });
  test('serves the current OpenAPI and removes old DM endpoints/client', async () => {
    const {app} = appWith();
    const spec = (await request(app).get('/api-docs.json').expect(200)).body;
    expect(spec.openapi).toBe('3.0.3');
    expect(Object.keys(spec.paths)).toHaveLength(29);
    expect(spec.paths['/api/user/me'].patch.security).toEqual([{bearerSession: []}]);
    expect(spec.components.schemas.User.properties).not.toHaveProperty('passwordHash');
    await request(app).get('/api-docs/').expect(200);
    await request(app).get('/').expect(200).expect('Content-Type', /html/);
    for (const path of ['/api/users', '/api/messages/1']) {
      expect((await request(app).get(path).expect(404)).body.error.code).toBe('NOT_FOUND');
    }
  });
  test('maps malformed and oversized JSON to stable errors', async () => {
    const {app} = appWith();
    const malformed = await request(app).post('/api/auth/register').set('Content-Type', 'application/json').send('{"password":').expect(400);
    expect(malformed.body.error.code).toBe('VALIDATION_ERROR');
    const oversized = await request(app).post('/api/auth/register').send({password: 'x'.repeat(65536)}).expect(413);
    expect(oversized.body.error.code).toBe('PAYLOAD_TOO_LARGE');
    const invalidUrl = await request(app).get('/api/user/%E0%A4%A').expect(400);
    expect(invalidUrl.body.error.code).toBe('VALIDATION_ERROR');
  });
  test('unknown service errors expose neither raw error nor sensitive log text', async () => {
    const {app, authService} = appWith();
    authService.login.mockRejectedValue(new Error('postgresql://user:private@host/db password=hidden session=secret'));
    const response = await request(app).post('/api/auth/login').send({username: 'alice', password: 'password'}).expect(500);
    expect(response.body).toEqual({error: {code: 'INTERNAL_ERROR', message: 'Internal server error.'}});
    expect(JSON.stringify(logger.error.mock.calls)).not.toMatch(/private|hidden|secret/);
  });
  test('allows same origin and explicit origins, denies arbitrary browser origins', async () => {
    const {app} = appWith({config: loadConfig({...base, CORS_ORIGINS: 'https://web.example'})});
    await request(app).get('/api/health').set('Host', 'localhost:3000').set('Origin', 'http://localhost:3000').expect(200);
    const allowed = await request(app).options('/api/auth/login').set('Origin', 'https://web.example').set('Access-Control-Request-Method', 'POST').expect(204);
    expect(allowed.headers['access-control-allow-origin']).toBe('https://web.example');
    for (const method of ['PUT', 'DELETE']) {
      const preflight = await request(app).options('/api/chatrooms/example').set('Origin', 'https://web.example').set('Access-Control-Request-Method', method).expect(204);
      expect(preflight.headers['access-control-allow-methods'].split(',')).toContain(method);
    }
    expect((await request(app).get('/api/health').set('Origin', 'https://evil.example').expect(403)).body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  });
});

describe('HTTP and database lifecycle', () => {
  test('importing/building an app does not open a port; start and repeated shutdown close dependencies once', async () => {
    const dependencies = {prisma: {$connect: jest.fn().mockResolvedValue()}, close: jest.fn().mockResolvedValue(), authService: {}, userService: {}, realtimeDispatcher: {attach: jest.fn()}};
    const runtime = await startServer({config: {...loadConfig(base), port: 0}, dependencies, logger});
    const port = runtime.server.address().port;
    await request(`http://127.0.0.1:${port}`).get('/api/health').expect(200);
    await Promise.all([runtime.shutdown(), runtime.shutdown()]);
    expect(runtime.server.listening).toBe(false);
    expect(dependencies.close).toHaveBeenCalledTimes(1);
  });
  test('connection failure still closes the database resource', async () => {
    const dependencies = {prisma: {$connect: jest.fn().mockRejectedValue(new Error('connection failed'))}, close: jest.fn().mockResolvedValue()};
    await expect(startServer({config: loadConfig(base), dependencies, logger})).rejects.toThrow('connection failed');
    expect(dependencies.close).toHaveBeenCalledTimes(1);
  });
  test('HTTP close failure still closes the database resource', async () => {
    const dependencies = {prisma: {$connect: jest.fn().mockResolvedValue()}, close: jest.fn().mockResolvedValue(), authService: {}, userService: {}, realtimeDispatcher: {attach: jest.fn()}};
    const runtime = await startServer({config: {...loadConfig(base), port: 0}, dependencies, logger});
    const originalClose = runtime.server.close.bind(runtime.server);
    jest.spyOn(runtime.server, 'close').mockImplementation((callback) => callback(new Error('close failed')));
    try {
      await expect(runtime.shutdown()).rejects.toThrow('close failed');
      expect(dependencies.close).toHaveBeenCalledTimes(1);
    } finally {
      await new Promise((resolve) => originalClose(resolve));
    }
  });
});
