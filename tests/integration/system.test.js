const fs = require('node:fs/promises');
const path = require('node:path');
const request = require('supertest');
const {io} = require('socket.io-client');
const {createTestDatabase} = require('../helpers/database');
const {startServer} = require('../../src/server');

function event(socket, type, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('realtime:event', listener);
      reject(new Error(`Timed out waiting for ${type}`));
    }, 5000);
    function listener(value) {
      if (value.type !== type || !predicate(value.payload)) return;
      clearTimeout(timer);
      socket.off('realtime:event', listener);
      resolve(value.payload);
    }
    socket.on('realtime:event', listener);
  });
}

describe('phase 4 complete system lifecycle over real HTTP, Socket.IO, PostgreSQL and disk', () => {
  let database, running, root, config, baseURL, sockets;
  const logger = {info: jest.fn(), error: jest.fn()};

  beforeAll(async () => {
    database = await createTestDatabase();
    if (!process.env.TEST_UPLOAD_ROOT
      || path.resolve(process.env.TEST_UPLOAD_ROOT) === path.resolve(process.env.UPLOAD_ROOT || './storage')) {
      throw new Error('System tests require a separate TEST_UPLOAD_ROOT.');
    }
    root = path.join(path.resolve(process.env.TEST_UPLOAD_ROOT), 'system-suite');
    config = {nodeEnv: 'test', port: 0, databaseUrl: process.env.TEST_DATABASE_URL,
      uploadRoot: root, sessionTtlSeconds: 86400, corsOrigins: []};
  }, 60000);

  async function start() {
    // The running server owns its own pool; the fixture/control connection survives restarts.
    running = await startServer({config, logger, host: '127.0.0.1'});
    expect(running.server.address().address).toBe('127.0.0.1');
    baseURL = `http://127.0.0.1:${running.server.address().port}`;
  }
  beforeEach(async () => {
    await database.reset();
    await fs.rm(root, {recursive: true, force: true});
    await fs.mkdir(root, {recursive: true});
    sockets = [];
    await start();
  });
  afterEach(async () => {
    for (const socket of sockets) socket.disconnect();
    if (running) await running.shutdown();
    await fs.rm(root, {recursive: true, force: true});
    jest.restoreAllMocks();
  });
  afterAll(async () => { if (database) await database.close(); });

  function call(method, url, actor, body) {
    let pending = request(baseURL)[method](url);
    if (actor) pending = pending.set('Authorization', `Bearer ${actor.sessionId}`);
    return body === undefined ? pending : pending.send(body);
  }
  async function actor(username) {
    const registered = await call('post', '/api/auth/register', null, {username, password: 'System 🔑 password'});
    expect(registered.status).toBe(201);
    const loggedIn = await call('post', '/api/auth/login', null, {username, password: 'System 🔑 password'});
    expect(loggedIn.status).toBe(200);
    return {id: registered.body.data.id, sessionId: loggedIn.body.data.sessionId};
  }
  async function room(owner, members = [], extra = {}) {
    const created = await call('post', '/api/chatrooms', owner, {name: 'System room', ...extra});
    expect(created.status).toBe(201);
    const value = created.body.data;
    for (const member of members) {
      expect((await call('post', `/api/chatrooms/${value.id}/join`, member,
        value.inviteCode ? {inviteCode: value.inviteCode} : {})).status).toBe(200);
    }
    return value;
  }
  async function connect(actor, transport = 'websocket') {
    const socket = io(baseURL, {auth: {sessionId: actor.sessionId}, autoConnect: false,
      transports: [transport], upgrade: false, reconnection: false});
    sockets.push(socket);
    socket.events = [];
    socket.on('realtime:event', value => socket.events.push(value));
    const connected = event(socket, 'CONNECTED');
    socket.connect();
    expect(await connected).toMatchObject({userId: actor.id});
    expect(socket.io.engine.transport.name).toBe(transport);
    return socket;
  }
  const send = (socket, roomId, content) => socket.timeout(5000).emitWithAck('message:send', {roomId, content});

  test('restart keeps sessions, history, attachment/avatar bytes and reconnect recovery', async () => {
    const owner = await actor('system_owner'), member = await actor('system_member');
    const r = await room(owner, [member], {isPublic: false});
    const bytes = Buffer.from('Persistent attachment — UTF-8');
    const oldSocket = await connect(member);
    const delivered = event(oldSocket, 'MESSAGE_CREATED');
    const sent = await call('post', `/api/chatrooms/${r.id}/messages`, owner, {
      content: 'survives restart', uploadedFiles: [{attachment: bytes.toString('base64'), fileName: 'note.txt'}],
    });
    expect(sent.status).toBe(201);
    expect((await delivered).id).toBe(sent.body.data.id);
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const avatar = await call('put', '/api/user/me/avatar', owner)
      .set('Content-Type', 'application/octet-stream').set('X-File-Name', 'avatar.png').send(png);
    expect(avatar.status).toBe(200);
    const disconnected = new Promise(resolve => oldSocket.once('disconnect', resolve));
    await running.shutdown();
    await disconnected;
    expect(oldSocket.connected).toBe(false);
    await start();
    expect((await call('get', '/api/auth/me', owner)).body.data.avatarUrl).toBe(avatar.body.data.avatarUrl);
    const history = await call('get', `/api/chatrooms/${r.id}/history`, member);
    expect(history.status).toBe(200);
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0]).toMatchObject({id: sent.body.data.id, content: 'survives restart',
      senderId: owner.id, roomId: r.id, attachments: sent.body.data.attachments});
    const file = await call('get', sent.body.data.attachments[0]);
    expect(file.status).toBe(200);
    expect(file.body).toEqual(bytes);
    expect((await call('get', avatar.body.data.avatarUrl)).body).toEqual(png);
    const newSocket = await connect(member, 'polling');
    const resumed = event(newSocket, 'MESSAGE_CREATED', value => value.content === 'after restart');
    expect((await call('post', `/api/chatrooms/${r.id}/messages`, owner, {content: 'after restart'})).status).toBe(201);
    expect((await resumed).roomId).toBe(r.id);
    expect(await database.prisma.chatMessage.count()).toBe(2);
    expect(await database.prisma.session.count()).toBe(2);
    expect(logger.error).not.toHaveBeenCalled();
  });

  test('polling and websocket peers observe moderation and ownership across real layers', async () => {
    const owner = await actor('system_a'), admin = await actor('system_b');
    const member = await actor('system_c'), outsider = await actor('system_d');
    const r = await room(owner, [admin, member], {isPublic: false});
    const [a, b, c, d] = await Promise.all([
      connect(owner, 'polling'), connect(admin), connect(member), connect(outsider),
    ]);
    expect((await call('get', `/api/chatrooms/${r.id}/history`, outsider)).status).toBe(403);
    const granted = event(b, 'MEMBER_PERMISSIONS_CHANGED');
    expect((await call('put', `/api/chatrooms/${r.id}/members/${admin.id}/permissions`, owner, {permissionBits: 255})).status).toBe(200);
    expect((await granted).permissionBits).toBe(255);
    expect((await call('post', `/api/chatrooms/${r.id}/members/${owner.id}/ban`, admin, {})).body.error.code).toBe('OWNER_PROTECTED');
    const muted = event(c, 'MEMBER_MUTED');
    expect((await call('post', `/api/chatrooms/${r.id}/members/${member.id}/mute`, admin, {})).status).toBe(200);
    await muted;
    expect((await send(c, r.id, 'denied while muted')).error.code).toBe('MEMBER_MUTED');
    const banned = event(c, 'MEMBER_BANNED');
    expect((await call('post', `/api/chatrooms/${r.id}/members/${member.id}/ban`, admin, {})).status).toBe(200);
    await banned;
    expect((await send(c, r.id, 'denied while banned')).error.code).toBe('ROOM_BANNED');
    expect((await call('post', `/api/chatrooms/${r.id}/join`, member, {inviteCode: r.inviteCode})).body.error.code).toBe('ROOM_BANNED');
    const transfer = event(a, 'OWNER_TRANSFERRED');
    expect((await call('post', `/api/chatrooms/${r.id}/transfer-ownership`, owner, {newOwnerId: admin.id})).status).toBe(200);
    expect(await transfer).toEqual({roomId: r.id, oldOwnerId: owner.id, newOwnerId: admin.id});
    const stored = await database.prisma.chatRoom.findUnique({where: {id: r.id}});
    expect(stored.ownerId).toBe(admin.id);
    expect((await database.prisma.roomMembership.findUnique({where: {roomId_userId: {roomId: r.id, userId: owner.id}}})).permissionBits).toBe(3);
    expect((await call('delete', `/api/chatrooms/${r.id}`, owner)).body.error.code).toBe('PERMISSION_DENIED');
    const received = event(a, 'MESSAGE_CREATED');
    const ack = await send(b, r.id, 'new owner text');
    expect(ack.ok).toBe(true);
    expect((await received).id).toBe(ack.data.id);
    expect((await database.prisma.chatMessage.findUnique({where: {id: ack.data.id}})).senderId).toBe(admin.id);
    expect(c.events.filter(value => value.type === 'MESSAGE_CREATED')).toEqual([]);
    expect(d.events.map(value => value.type)).toEqual(['CONNECTED']);
    const deleted = event(a, 'ROOM_DELETED');
    expect((await call('delete', `/api/chatrooms/${r.id}`, admin)).status).toBe(200);
    await deleted;
    expect(await database.prisma.chatRoom.count()).toBe(0);
    expect(await database.prisma.roomMembership.count()).toBe(0);
    expect(await database.prisma.chatMessage.count()).toBe(0);
  });

  test('send holding the room lock commits before a queued ban, then subsequent sends fail', async () => {
    const owner = await actor('system_lock_owner'), member = await actor('system_lock_member');
    const r = await room(owner, [member]);
    const socket = await connect(member);
    const repository = running.dependencies.messageRepository;
    const original = repository.create.bind(repository);
    let signalHeld, release;
    const held = new Promise(resolve => { signalHeld = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    jest.spyOn(repository, 'create').mockImplementationOnce(async (...args) => {
      signalHeld();
      await gate;
      return original(...args);
    });
    const sending = send(socket, r.id, 'authorized before ban');
    await held;
    const banning = call('post', `/api/chatrooms/${r.id}/members/${member.id}/ban`, owner, {}).then(value => value);
    try {
      const deadline = Date.now() + 5000;
      let blocked = false;
      while (Date.now() < deadline) {
        const [row] = await database.prisma.$queryRaw`
          SELECT count(*)::integer AS count FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock' AND query LIKE '%FROM chat_rooms%FOR UPDATE%'
        `;
        if (row.count > 0) { blocked = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
    } finally { release(); }
    const ack = await sending;
    expect(ack.ok).toBe(true);
    expect((await banning).status).toBe(200);
    expect((await database.prisma.chatMessage.findUnique({where: {id: ack.data.id}})).content).toBe('authorized before ban');
    expect((await send(socket, r.id, 'denied after ban')).error.code).toBe('ROOM_BANNED');
    expect(await database.prisma.chatMessage.count()).toBe(1);
  });
});
