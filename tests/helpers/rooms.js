const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { resolve } = require('node:path');
const { createDependencies } = require('../../src/dependencies');
const createApp = require('../../src/app');

const INITIAL_TIME = Date.UTC(2026, 11, 6, 8);

function createRoomHarness(database) {
  const uploadRoot = process.env.TEST_UPLOAD_ROOT;
  if (!uploadRoot || resolve(uploadRoot) === resolve(process.env.UPLOAD_ROOT || './storage')) {
    throw new Error('Room tests require a separate TEST_UPLOAD_ROOT.');
  }
  let now = INITIAL_TIME;
  let sequence = 0;
  const config = {
    nodeEnv: 'test', port: 0, databaseUrl: process.env.TEST_DATABASE_URL,
    sessionTtlSeconds: 86_400, uploadRoot: resolve(uploadRoot), corsOrigins: [],
  };
  const publisher = { publish: jest.fn().mockResolvedValue(undefined) };
  const cleanup = { deleteRoom: jest.fn().mockResolvedValue(undefined) };
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn() };
  const dependencies = createDependencies({ config, database, clock: () => now, publisher, cleanup, logger });
  const app = createApp({ config, ...dependencies, logger });

  function call(method, url, actor, body) {
    let pending = request(app)[method](url);
    if (actor) pending = pending.set('Authorization', `Bearer ${actor.sessionId}`);
    return body === undefined ? pending : pending.send(body);
  }

  async function user() {
    sequence += 1;
    const data = {
      id: randomUUID(), username: `fixture_${sequence}`, displayName: `Fixture ${sequence}`,
      presence: 'ONLINE', statusText: null,
    };
    await database.prisma.user.create({ data });
    const sessionId = randomUUID();
    await database.prisma.session.create({ data: {
      id: sessionId, userId: data.id, createdAt: BigInt(now), expiresAt: BigInt(now + 86_400_000),
    } });
    return { ...data, sessionId };
  }

  async function room(owner, input = {}) {
    const response = await call('post', '/api/chatrooms', owner, { name: 'Fixture room', ...input });
    expect(response.status).toBe(201);
    return response.body.data;
  }

  async function join(room, actor) {
    const response = await call('post', `/api/chatrooms/${room.id}/join`, actor,
      room.inviteCode ? { inviteCode: room.inviteCode } : {});
    expect(response.status).toBe(200);
    return response.body.data;
  }

  async function permissions(room, owner, target, permissionBits) {
    const response = await call('put', `/api/chatrooms/${room.id}/members/${target.id}/permissions`, owner, { permissionBits });
    expect(response.status).toBe(200);
    return response.body.data;
  }

  return { app, config, dependencies, publisher, cleanup, logger, user, room, join, permissions, call,
    setTime(value) { now = value; }, now: () => now };
}

function expectError(response, status, code) {
  expect(response.status).toBe(status);
  expect(Object.keys(response.body)).toEqual(['error']);
  expect(Object.keys(response.body.error).sort()).toEqual(['code', 'message']);
  if (code) expect(response.body.error.code).toBe(code);
  expect(typeof response.body.error.message).toBe('string');
  expect(response.text).not.toMatch(/PrismaClient|password_hash|postgresql:\/\/|node_modules|\bat .*\.js:\d/);
}

module.exports = { createRoomHarness, expectError, INITIAL_TIME };
