const fs = require('node:fs/promises');
const path = require('node:path');
const { createTestDatabase } = require('../helpers/database');
const { createRoomHarness, expectError } = require('../helpers/rooms');

describe('phase 3 message authorization serializes with PostgreSQL room mutations', () => {
  let database;
  let h;
  let owner;
  let member;
  let room;
  beforeAll(async () => { database = await createTestDatabase(); }, 60_000);
  beforeEach(async () => {
    await database.reset();
    h = createRoomHarness(database);
    owner = await h.user();
    member = await h.user();
    room = await h.room(owner);
    await h.join(room, member);
    h.publisher.publish.mockClear();
  });
  afterEach(async () => {
    const rows = await database.prisma.attachmentAsset.findMany();
    await h.dependencies.assetService.cleanupFiles(rows);
  });
  afterAll(async () => { if (database) await database.close(); });

  async function heldRoom(request, beforeRelease) {
    let markHeld;
    let failHeld;
    let release;
    let client;
    const held = new Promise((resolve, reject) => { markHeld = resolve; failHeld = reject; });
    const released = new Promise(resolve => { release = resolve; });
    const holder = database.prisma.$transaction(async transaction => {
      await transaction.$queryRaw`SELECT uuid FROM chat_rooms WHERE uuid = ${room.id}::uuid FOR UPDATE`;
      client = transaction;
      markHeld();
      await released;
    }, { timeout: 15_000 });
    holder.catch(failHeld);
    await held;
    const pending = request().then(response => response);
    try {
      const deadline = Date.now() + 5000;
      let waiting = false;
      while (Date.now() < deadline) {
        const [row] = await database.prisma.$queryRaw`
          SELECT count(*)::integer AS count FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock' AND query LIKE '%FROM chat_rooms%FOR UPDATE%'
        `;
        if (row.count > 0) { waiting = true; break; }
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (!waiting) throw new Error('Message command never waited on independent PostgreSQL room lock.');
      await beforeRelease(client);
    } finally {
      release();
      await holder;
    }
    return pending;
  }

  test.each([
    ['mute', { statusBits: 1 }, 'MEMBER_MUTED'],
    ['ban', { statusBits: 2, isInRoom: false }, 'ROOM_BANNED'],
    ['kick', null, 'ROOM_ACCESS_DENIED'],
    ['permission revocation', { permissionBits: 0 }, 'PERMISSION_DENIED'],
  ])('%s while send waits is checked after lock, with no insert or event', async (label, change, code) => {
    const response = await heldRoom(
      () => h.call('post', `/api/chatrooms/${room.id}/messages`, member, { content: 'stale authorization' }),
      client => change
        ? client.roomMembership.update({ where: { roomId_userId: { roomId: room.id, userId: member.id } }, data: change })
        : client.roomMembership.delete({ where: { roomId_userId: { roomId: room.id, userId: member.id } } }));
    expectError(response, 403, code);
    expect(await database.prisma.chatMessage.count()).toBe(0);
    expect(h.publisher.publish).not.toHaveBeenCalled();
  });

  test('logout after file preparation while send waits rolls back and compensates its bytes', async () => {
    const spy = jest.spyOn(h.dependencies.assetService, 'prepareFiles');
    const response = await heldRoom(
      () => h.call('post', `/api/chatrooms/${room.id}/messages`, member, { uploadedFiles: [{ attachment: 'YQ==', fileName: 'note.txt' }] }),
      async () => { expect((await h.call('post', '/api/auth/logout', member)).status).toBe(200); });
    expectError(response, 401, 'SESSION_INVALID');
    const prepared = await spy.mock.results[0].value;
    expect(prepared).toHaveLength(1);
    await expect(fs.stat(path.join(h.config.uploadRoot, prepared[0].filePath))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await database.prisma.attachmentAsset.count()).toBe(0);
    expect(await database.prisma.chatMessage.count()).toBe(0);
    expect(h.publisher.publish.mock.calls.filter(([record]) => record.type === 'MESSAGE_CREATED')).toHaveLength(0);
    spy.mockRestore();
  });

  test('expiry while send waits commits session cleanup and prevents persistence', async () => {
    const response = await heldRoom(
      () => h.call('post', `/api/chatrooms/${room.id}/messages`, member, { content: 'expired command' }),
      async () => { h.setTime(h.now() + 86_400_000); });
    expectError(response, 401, 'SESSION_EXPIRED');
    expect(await database.prisma.session.findUnique({ where: { id: member.sessionId } })).toBeNull();
    expect(await database.prisma.chatMessage.count()).toBe(0);
    expect(h.publisher.publish.mock.calls.map(([event]) => event.type)).toEqual(['USER_UPDATED']);
    expect(h.publisher.publish.mock.calls[0][0]).toMatchObject({ payload: { id: member.id, presence: 'OFFLINE' } });
  });

  test('room deleted while send waits cannot leave orphan message/asset rows or files', async () => {
    const spy = jest.spyOn(h.dependencies.assetService, 'prepareFiles');
    const response = await heldRoom(
      () => h.call('post', `/api/chatrooms/${room.id}/messages`, member, { uploadedFiles: [{ attachment: 'YQ==', fileName: 'note.txt' }] }),
      client => client.chatRoom.delete({ where: { id: room.id } }));
    expectError(response, 404, 'ROOM_NOT_FOUND');
    const prepared = await spy.mock.results[0].value;
    await expect(fs.stat(path.join(h.config.uploadRoot, prepared[0].filePath))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await database.prisma.chatMessage.count()).toBe(0);
    expect(await database.prisma.attachmentAsset.count()).toBe(0);
    expect(h.publisher.publish).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test('real PostgreSQL serialization retry reuses files and identity, then publishes once', async () => {
    const spy = jest.spyOn(h.dependencies.assetService, 'prepareFiles');
    await database.prisma.$executeRawUnsafe('CREATE SEQUENCE phase3_message_retry_sequence START 1');
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase3_retry_message() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF nextval('phase3_message_retry_sequence') = 1 THEN
        RAISE EXCEPTION 'fixture serialization' USING ERRCODE = '40001';
      END IF; RETURN NEW; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase3_retry_message BEFORE INSERT ON chat_messages FOR EACH ROW EXECUTE FUNCTION phase3_retry_message()');
    try {
      const response = await h.call('post', `/api/chatrooms/${room.id}/messages`, member, { uploadedFiles: [{ attachment: 'YQ==', fileName: 'note.txt' }] });
      expect(response.status).toBe(201);
      expect(spy).toHaveBeenCalledTimes(1);
      const prepared = await spy.mock.results[0].value;
      expect(await database.prisma.chatMessage.count()).toBe(1);
      expect(await database.prisma.attachmentAsset.count()).toBe(1);
      expect(response.body.data.attachments).toEqual([prepared[0].url]);
      expect(response.body.data.sentAt).toBe(h.now());
      expect((await fs.stat(path.join(h.config.uploadRoot, prepared[0].filePath))).isFile()).toBe(true);
      expect(h.publisher.publish).toHaveBeenCalledTimes(1);
      expect(h.publisher.publish.mock.calls[0][0]).toMatchObject({ type: 'MESSAGE_CREATED', payload: { id: response.body.data.id } });
    } finally {
      spy.mockRestore();
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase3_retry_message ON chat_messages');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase3_retry_message()');
      await database.prisma.$executeRawUnsafe('DROP SEQUENCE phase3_message_retry_sequence');
    }
  });
});
