const http = require('node:http');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const request = require('supertest');
const {io} = require('socket.io-client');
const {createTestDatabase} = require('../helpers/database');
const {createDependencies} = require('../../src/dependencies');
const createApp = require('../../src/app');
const {createRealtime} = require('../../src/realtime');

function until(socket, channel, predicate = () => true, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(channel, listener); reject(new Error(`Timed out waiting for ${channel}`)); }, timeout);
    function listener(value) {
      if (!predicate(value)) return;
      clearTimeout(timer); socket.off(channel, listener); resolve(value);
    }
    socket.on(channel, listener);
  });
}
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

describe('Socket.IO real clients, PostgreSQL sessions and committed audiences', () => {
  let database, dependencies, app, server, realtime, baseURL, sockets, logger;
  beforeAll(async () => { database = await createTestDatabase(); });
  beforeEach(async () => {
    await database.reset();
    const config = {nodeEnv: 'test', port: 0, databaseUrl: process.env.TEST_DATABASE_URL,
      sessionTtlSeconds: 86400, uploadRoot: path.resolve(process.env.TEST_UPLOAD_ROOT), corsOrigins: []};
    logger = {error: jest.fn(), info: jest.fn()};
    dependencies = createDependencies({config, database, logger});
    app = createApp({config, ...dependencies, logger});
    server = http.createServer(app);
    realtime = createRealtime({server, config, ...dependencies, logger});
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    baseURL = `http://127.0.0.1:${server.address().port}`;
    sockets = [];
  });
  afterEach(async () => { for (const socket of sockets) socket.disconnect(); await realtime.close(); });
  afterAll(async () => { await database.close(); });

  async function actor({userId, expiresAt = Date.now() + 86400000} = {}) {
    const id = userId || randomUUID();
    if (!userId) await database.prisma.user.create({data: {id, username: `u_${id.slice(0, 12)}`, displayName: id, presence: 'ONLINE'}});
    const sessionId = randomUUID();
    await database.prisma.session.create({data: {id: sessionId, userId: id, createdAt: BigInt(Math.min(Date.now(), expiresAt - 1000)), expiresAt: BigInt(expiresAt)}});
    return {id, sessionId};
  }
  function call(method, url, user, body) {
    let pending = request(app)[method](url);
    if (user) pending = pending.set('Authorization', `Bearer ${user.sessionId}`);
    return body === undefined ? pending : pending.send(body);
  }
  async function connect(user) {
    const socket = io(baseURL, {auth: {sessionId: user.sessionId}, transports: ['websocket'], autoConnect: false, reconnection: false});
    sockets.push(socket);
    socket.events = [];
    socket.on('realtime:event', event => socket.events.push(event));
    const connected = until(socket, 'realtime:event', event => event.type === 'CONNECTED');
    socket.connect();
    const event = await connected;
    expect(event.payload).toEqual({userId: user.id, sessionExpiresAt: expect.any(Number)});
    return socket;
  }
  async function room(owner, member, extra = {}) {
    const response = await call('post', '/api/chatrooms', owner, {name: 'Socket room', ...extra});
    expect(response.status).toBe(201);
    if (member) expect((await call('post', `/api/chatrooms/${response.body.data.id}/join`, member, response.body.data.inviteCode ? {inviteCode: response.body.data.inviteCode} : {})).status).toBe(200);
    return response.body.data;
  }
  function send(socket, input) { return socket.timeout(5000).emitWithAck('message:send', input); }

  test('HTTP and socket sends persist once and deliver once to all member tabs, without outsiders', async () => {
    const owner = await actor(), member = await actor(), outsider = await actor();
    const r = await room(owner, member);
    const tabs = await Promise.all([connect(owner), connect(owner), connect(member), connect(outsider)]);
    let delivered = until(tabs[2], 'realtime:event', event => event.type === 'MESSAGE_CREATED');
    const response = await call('post', `/api/chatrooms/${r.id}/messages`, owner, {content: 'HTTP message'});
    expect(response.status).toBe(201);
    expect((await delivered).payload).toEqual(response.body.data);
    delivered = until(tabs[2], 'realtime:event', event => event.type === 'MESSAGE_CREATED' && event.payload.content === 'socket message');
    const ack = await send(tabs[0], {roomId: r.id, content: 'socket message'});
    expect(ack.ok).toBe(true);
    expect((await delivered).payload).toEqual(ack.data);
    await pause(60);
    expect(await database.prisma.chatMessage.count()).toBe(2);
    for (const socket of tabs.slice(0, 3)) {
      expect(socket.events.filter(event => event.type === 'MESSAGE_CREATED').map(event => event.payload.id)).toEqual([response.body.data.id, ack.data.id]);
    }
    expect(tabs[3].events.filter(event => event.type === 'MESSAGE_CREATED')).toEqual([]);
  });

  test('handshake rejects unknown/expired sessions and client-supplied identity', async () => {
    for (const auth of [{sessionId: randomUUID()}, {sessionId: (await actor({expiresAt: Date.now() - 1})).sessionId}, {sessionId: (await actor()).sessionId, userId: randomUUID()}]) {
      const socket = io(baseURL, {auth, autoConnect: false, transports: ['websocket'], reconnection: false});
      sockets.push(socket);
      const failure = until(socket, 'connect_error'); socket.connect();
      expect((await failure).data).toMatchObject({code: expect.any(String), status: expect.any(Number)});
      expect(socket.connected).toBe(false);
    }
  });

  test('socket payload cannot spoof sender, attach files or join arbitrary chat rooms', async () => {
    const owner = await actor(), outsider = await actor();
    const r = await room(owner, null, {isPublic: false});
    const socket = await connect(outsider);
    expect((await send(socket, {roomId: r.id, content: 'guess'})).error.code).toBe('ROOM_ACCESS_DENIED');
    expect((await send(socket, {roomId: r.id, content: 'spoof', senderId: owner.id})).error.code).toBe('VALIDATION_ERROR');
    expect((await send(socket, {roomId: r.id, content: 'file', uploadedFiles: []})).error.code).toBe('USE_HTTP_FOR_ATTACHMENTS');
    socket.emit('join', r.id);
    await pause(30);
    const rooms = [...realtime.io.sockets.sockets.values()][0].rooms;
    expect(rooms.has(r.id)).toBe(false);
    expect(await database.prisma.chatMessage.count()).toBe(0);
  });

  test('SEND permission and mute are checked again after connect, own deletion remains allowed', async () => {
    const owner = await actor(), member = await actor();
    const r = await room(owner, member);
    const socket = await connect(member);
    const first = await send(socket, {roomId: r.id, content: 'before mute'});
    expect(first.ok).toBe(true);
    await call('post', `/api/chatrooms/${r.id}/members/${member.id}/mute`, owner, {});
    expect((await send(socket, {roomId: r.id, content: 'muted'})).error.code).toBe('MEMBER_MUTED');
    expect((await call('delete', `/api/chatrooms/${r.id}/messages/${first.data.id}`, member)).status).toBe(200);
    await call('post', `/api/chatrooms/${r.id}/members/${member.id}/unmute`, owner, {});
    await call('put', `/api/chatrooms/${r.id}/members/${member.id}/permissions`, owner, {permissionBits: 0});
    expect((await send(socket, {roomId: r.id, content: 'lost permission'})).error.code).toBe('PERMISSION_DENIED');
  });

  test.each(['kick', 'ban'])('%s reaches target once and excludes it from subsequent messages', async action => {
    const owner = await actor(), member = await actor();
    const r = await room(owner, member);
    const [a, b] = await Promise.all([connect(owner), connect(member)]);
    const removed = until(b, 'realtime:event', event => event.type === (action === 'kick' ? 'MEMBER_KICKED' : 'MEMBER_BANNED'));
    expect((await call('post', `/api/chatrooms/${r.id}/members/${member.id}/${action}`, owner, {reason: 'rule'})).status).toBe(200);
    expect((await removed).payload).toMatchObject({roomId: r.id, userId: member.id, reason: 'rule'});
    expect((await send(a, {roomId: r.id, content: 'after removal'})).ok).toBe(true);
    await pause(60);
    expect(b.events.filter(event => event.type === 'MESSAGE_CREATED')).toHaveLength(0);
    expect((await send(b, {roomId: r.id, content: 'denied'})).ok).toBe(false);
  });

  test('logout closes every tab of its session and preserves a separate session of the same user', async () => {
    const owner = await actor();
    const independent = await actor({userId: owner.id});
    const r = await room(owner);
    const [a, b, c] = await Promise.all([connect(owner), connect(owner), connect(independent)]);
    const ended = [until(a, 'session:ended'), until(b, 'session:ended')];
    const closed = [until(a, 'disconnect'), until(b, 'disconnect')];
    expect((await call('post', '/api/auth/logout', owner, {})).status).toBe(200);
    expect(await Promise.all(ended)).toEqual([{reason: 'logged_out'}, {reason: 'logged_out'}]);
    await Promise.all(closed);
    expect(c.connected).toBe(true);
    expect((await send(c, {roomId: r.id, content: 'another session'})).ok).toBe(true);
    expect((await database.prisma.user.findUnique({where: {id: owner.id}})).presence).toBe('ONLINE');
  });

  test('expiry timer persists cleanup, disconnects all same-session tabs and keeps another session', async () => {
    const user = await actor({expiresAt: Date.now() + 1500});
    const independent = await actor({userId: user.id});
    const [a, b, c] = await Promise.all([connect(user), connect(user), connect(independent)]);
    const closed = [until(a, 'disconnect'), until(b, 'disconnect')];
    expect(await Promise.all([until(a, 'session:ended'), until(b, 'session:ended')])).toEqual([{reason: 'expired'}, {reason: 'expired'}]);
    await Promise.all(closed);
    expect(c.connected).toBe(true);
    expect(await database.prisma.session.findUnique({where: {id: user.sessionId}})).toBeNull();
  });

  test('recipient session check blocks revoked sessions even if timer has not fired', async () => {
    const owner = await actor(), member = await actor();
    const r = await room(owner, member);
    const socket = await connect(member);
    const ended = until(socket, 'session:ended');
    await database.prisma.session.delete({where: {id: member.sessionId}});
    expect((await call('post', `/api/chatrooms/${r.id}/messages`, owner, {content: 'secret'})).status).toBe(201);
    await ended;
    expect(socket.events.filter(event => event.type === 'MESSAGE_CREATED')).toHaveLength(0);
  });

  test('profile events reach self/shared members, mask invite code, and room delete reaches snapshot', async () => {
    const owner = await actor(), member = await actor(), outsider = await actor();
    const r = await room(owner, member, {isPublic: false});
    const [a, b, c] = await Promise.all([connect(owner), connect(member), connect(outsider)]);
    const updated = until(b, 'realtime:event', event => event.type === 'USER_UPDATED');
    expect((await call('patch', '/api/user/me', owner, {displayName: 'Changed profile'})).status).toBe(200);
    expect((await updated).payload.displayName).toBe('Changed profile');
    const roomUpdated = until(b, 'realtime:event', event => event.type === 'ROOM_UPDATED');
    await call('patch', `/api/chatrooms/${r.id}`, owner, {motd: 'Shared'});
    expect((await roomUpdated).payload.inviteCode).toBeNull();
    const deleted = [until(a, 'realtime:event', event => event.type === 'ROOM_DELETED'), until(b, 'realtime:event', event => event.type === 'ROOM_DELETED')];
    expect((await call('delete', `/api/chatrooms/${r.id}`, owner)).status).toBe(200);
    expect((await Promise.all(deleted)).map(event => event.payload)).toEqual([{roomId: r.id}, {roomId: r.id}]);
    await pause(40);
    expect(c.events.map(event => event.type)).toEqual(['CONNECTED']);
  });

  test('silent leave reaches only departing user; unban explicitly reaches inactive target', async () => {
    const owner = await actor(), member = await actor();
    const r = await room(owner, member);
    const [a, b] = await Promise.all([connect(owner), connect(member)]);
    const left = until(b, 'realtime:event', event => event.type === 'MEMBER_LEFT');
    await call('post', `/api/chatrooms/${r.id}/leave`, member, {silentLeave: true, reason: 'private'});
    expect((await left).payload.reason).toBeNull();
    await call('post', `/api/chatrooms/${r.id}/members/${member.id}/ban`, owner, {});
    const unbanned = until(b, 'realtime:event', event => event.type === 'MEMBER_UNBANNED');
    await call('post', `/api/chatrooms/${r.id}/members/${member.id}/unban`, owner, {});
    await unbanned; await pause(40);
    expect(a.events.filter(event => event.type === 'MEMBER_LEFT')).toHaveLength(0);
  });

  test('all sixteen registered business event types use object payloads on real clients', async () => {
    const owner = await actor(), member = await actor();
    const r = await room(owner);
    const [a, b] = await Promise.all([connect(owner), connect(member)]);
    await call('post', `/api/chatrooms/${r.id}/join`, member, {});
    await call('patch', '/api/user/me', owner, {statusText: 'event contract'});
    await call('patch', `/api/chatrooms/${r.id}`, owner, {motd: 'event contract'});
    await call('post', `/api/chatrooms/${r.id}/members/${member.id}/mute`, owner, {});
    await call('post', `/api/chatrooms/${r.id}/members/${member.id}/unmute`, owner, {});
    await call('put', `/api/chatrooms/${r.id}/members/${member.id}/permissions`, owner, {permissionBits: 1});
    await call('put', `/api/chatrooms/${r.id}/members/${member.id}/permissions`, owner, {permissionBits: 3});
    const sent = await send(b, {roomId: r.id, content: 'all types'});
    expect(sent.ok).toBe(true);
    expect((await call('patch', `/api/chatrooms/${r.id}/messages/${sent.data.id}`, member, {content: 'edited'})).status).toBe(200);
    expect((await call('delete', `/api/chatrooms/${r.id}/messages/${sent.data.id}`, member)).status).toBe(200);
    expect((await call('post', `/api/chatrooms/${r.id}/transfer-ownership`, owner, {newOwnerId: member.id})).status).toBe(200);
    await call('post', `/api/chatrooms/${r.id}/members/${owner.id}/kick`, member, {});
    await call('post', `/api/chatrooms/${r.id}/members/${owner.id}/ban`, member, {});
    await call('post', `/api/chatrooms/${r.id}/members/${owner.id}/unban`, member, {});
    await call('post', `/api/chatrooms/${r.id}/join`, owner, {});
    await call('post', `/api/chatrooms/${r.id}/leave`, owner, {});
    const deleted = until(b, 'realtime:event', event => event.type === 'ROOM_DELETED');
    await call('delete', `/api/chatrooms/${r.id}`, member);
    await deleted;
    const events = [...a.events, ...b.events];
    expect([...new Set(events.map(event => event.type))].sort()).toEqual(Object.keys(require('../../src/core/constants').REALTIME_EVENTS).sort());
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(['payload', 'type']);
      expect(typeof event.payload).toBe('object');
      expect(JSON.stringify(event)).not.toContain(owner.sessionId);
      expect(JSON.stringify(event)).not.toContain(member.sessionId);
    }
  });

  test('dispatcher query failure is logged without turning a committed send into failure', async () => {
    const owner = await actor(); const r = await room(owner); await connect(owner);
    const original = dependencies.realtimeDispatcher.recipients;
    dependencies.realtimeDispatcher.recipients = async () => { throw new Error('sensitive database failure'); };
    try {
      const response = await call('post', `/api/chatrooms/${r.id}/messages`, owner, {content: 'committed'});
      expect(response.status).toBe(201);
      expect(await database.prisma.chatMessage.count()).toBe(1);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({code: 'ROOM_PUBLISH_FAILED', type: 'MESSAGE_CREATED'}));
      expect(JSON.stringify(logger.error.mock.calls)).not.toContain('sensitive');
    } finally { dependencies.realtimeDispatcher.recipients = original; }
  });

  test('reconnect reauthenticates and exposes changes missed during disconnection via REST', async () => {
    const owner = await actor(), member = await actor(); const r = await room(owner, member);
    const socket = await connect(member); socket.disconnect();
    const response = await call('post', `/api/chatrooms/${r.id}/messages`, owner, {content: 'while disconnected'});
    const reconnected = await connect(member);
    const history = await call('get', `/api/chatrooms/${r.id}/history`, member);
    expect(history.body.data.map(message => message.id)).toContain(response.body.data.id);
    expect(reconnected.events.map(event => event.type)).toEqual(['CONNECTED']);
  });
});
