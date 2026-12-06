const { randomUUID } = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createTestDatabase } = require('../helpers/database');
const { createRoomHarness, expectError } = require('../helpers/rooms');

const FIELDS = ['id', 'roomId', 'senderId', 'sender', 'content', 'attachments', 'sentAt'];

describe('phase 3 message HTTP API, PostgreSQL pagination and filesystem consistency', () => {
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
    if (h?.dependencies.assetService) {
      const rows = await database.prisma.attachmentAsset.findMany();
      await h.dependencies.assetService.cleanupFiles(rows);
    }
  });
  afterAll(async () => { if (database) await database.close(); });

  const send = (actor, body = { content: 'Hello' }, targetRoom = room) => h.call('post', `/api/chatrooms/${targetRoom.id}/messages`, actor, body);
  const edit = (actor, message, body) => h.call('patch', `/api/chatrooms/${room.id}/messages/${message.id}`, actor, body);
  const remove = (actor, message) => h.call('delete', `/api/chatrooms/${room.id}/messages/${message.id}`, actor);
  const moderate = (action, actor = member) => h.call('post', `/api/chatrooms/${room.id}/members/${actor.id}/${action}`, owner, {});
  const history = (actor = null, query = '', targetRoom = room) => h.call('get', `/api/chatrooms/${targetRoom.id}/history${query}`, actor);
  const fixtureFile = () => ({ attachment: Buffer.from('file contents 😀').toString('base64'), fileName: 'note.txt' });

  async function sent(actor = member, input = { content: 'Hello' }, targetRoom = room) {
    const response = await send(actor, input, targetRoom);
    expect(response.status).toBe(201);
    expect(Object.keys(response.body.data).sort()).toEqual([...FIELDS].sort());
    return response.body.data;
  }

  async function assetRow(url) {
    return database.prisma.attachmentAsset.findUnique({ where: { id: url.split('/').pop() } });
  }

  test('HTTP send ignores no identity fields, serializes one DTO and publishes only committed content', async () => {
    const message = await sent(member, { content: '  <b>hi 😀</b>  ' });
    expect(message).toMatchObject({ roomId: room.id, senderId: member.id, content: '<b>hi 😀</b>', attachments: [], sentAt: h.now(), sender: { id: member.id, presence: 'ONLINE' } });
    expect(Object.keys(message.sender).sort()).toEqual(['id', 'username', 'displayName', 'avatarUrl', 'presence', 'statusText'].sort());
    expect(h.publisher.publish).toHaveBeenCalledTimes(1);
    expect(h.publisher.publish).toHaveBeenCalledWith({ type: 'MESSAGE_CREATED', payload: message, audience: { kind: 'room', roomId: room.id, extraUserIds: [] } });
    expect(await database.prisma.chatMessage.count()).toBe(1);
    const response = await history();
    expect(response.body).toEqual({ data: [message], page: { nextBeforeMessageId: null, hasMore: false } });
  });

  test('history follows PostgreSQL UUID order at shared timestamp with chronological pages and no missing IDs', async () => {
    const ids = [
      'ffffffff-ffff-4fff-8fff-ffffffffffff', '00000000-0000-4000-8000-000000000001',
      '80000000-0000-4000-8000-000000000000', '7fffffff-ffff-4fff-8fff-ffffffffffff',
      '00000000-0000-4000-8000-000000000002',
    ];
    await database.prisma.chatMessage.createMany({ data: ids.map(id => ({ id, roomId: room.id, senderId: member.id, sentAt: BigInt(h.now()), content: id })) });
    const ordered = await database.prisma.chatMessage.findMany({ where: { roomId: room.id }, orderBy: { id: 'desc' }, select: { id: true } });
    const descending = ordered.map(row => row.id);
    let cursor = '';
    const all = [];
    const pages = [];
    do {
      const response = await history(null, `?limit=2${cursor ? `&beforeMessageId=${cursor}` : ''}`);
      expect(response.status).toBe(200);
      pages.push(response.body);
      all.push(...response.body.data.map(row => row.id).reverse());
      cursor = response.body.page.nextBeforeMessageId;
      expect(response.body.page.hasMore).toBe(cursor !== null);
    } while (cursor);
    expect(all).toEqual(descending);
    expect(new Set(all).size).toBe(ids.length);
    expect(pages[0].data.map(row => row.id)).toEqual(descending.slice(0, 2).reverse());
    expect(pages[2].page).toEqual({ nextBeforeMessageId: null, hasMore: false });
  });

  test('cursor ordering spans timestamps and cursor must still exist in the requested room', async () => {
    const first = await sent();
    h.setTime(h.now() + 1);
    const second = await sent();
    const other = await h.room(owner);
    const foreign = await sent(owner, { content: 'other room' }, other);
    expectError(await history(null, `?beforeMessageId=${foreign.id}`), 400, 'INVALID_CURSOR');
    expectError(await history(null, `?beforeMessageId=${randomUUID()}`), 400, 'INVALID_CURSOR');
    expect((await history(null, `?beforeMessageId=${second.id}`)).body.data.map(row => row.id)).toEqual([first.id]);
    await remove(member, first);
    expectError(await history(null, `?beforeMessageId=${first.id}`), 400, 'INVALID_CURSOR');
  });

  test('case insensitive substring search treats percent, underscore and backslash as literal text', async () => {
    for (const content of ['hello %_\\ 😀 WORLD', 'HELLO 100% done', 'HELLO ___ other', 'unrelated']) await sent(member, { content });
    for (const [q, expected] of [['%_\\', ['hello %_\\ 😀 WORLD']], ['world', ['hello %_\\ 😀 WORLD']], ['😀', ['hello %_\\ 😀 WORLD']], ['%', ['hello %_\\ 😀 WORLD', 'HELLO 100% done']], ['none', []]]) {
      const response = await h.call('get', `/api/chatrooms/${room.id}/search?q=${encodeURIComponent(q)}`);
      expect(response.status).toBe(200);
      expect(response.body.data.map(row => row.content).sort()).toEqual([...expected].sort());
    }
  });

  test('search shares stable cursor paging while filtering the room and query', async () => {
    const other = await h.room(owner);
    await sent(owner, { content: 'needle foreign' }, other);
    const expected = [];
    for (let index = 0; index < 7; index += 1) {
      h.setTime(h.now() + 1);
      const row = await sent(member, { content: index % 2 === 0 ? `needle ${index}` : 'other' });
      if (index % 2 === 0) expected.push(row.id);
    }
    const first = await h.call('get', `/api/chatrooms/${room.id}/search?q=needle&limit=2`);
    const second = await h.call('get', `/api/chatrooms/${room.id}/search?q=needle&limit=2&beforeMessageId=${first.body.page.nextBeforeMessageId}`);
    expect(first.body.data.map(row => row.id)).toEqual(expected.slice(2));
    expect(second.body.data.map(row => row.id)).toEqual(expected.slice(0, 2));
    expect(second.body.page).toEqual({ nextBeforeMessageId: null, hasMore: false });
  });

  test('sender DTO uses current profile and effective presence instead of a stored snapshot', async () => {
    await sent();
    await database.prisma.user.update({ where: { id: member.id }, data: { displayName: 'New name', statusText: 'New status', presence: 'BUSY' } });
    await database.prisma.session.deleteMany({ where: { userId: member.id } });
    const response = await history();
    expect(response.body.data[0].sender).toMatchObject({ displayName: 'New name', statusText: 'New status', presence: 'OFFLINE' });
  });

  test('private reads require active membership and public guests cannot act as a sender', async () => {
    const privateRoom = await h.room(owner, { isPublic: false });
    await sent(owner, { content: 'private' }, privateRoom);
    expectError(await history(null, '', privateRoom), 403, 'ROOM_ACCESS_DENIED');
    expectError(await history(member, '', privateRoom), 403, 'ROOM_ACCESS_DENIED');
    expect((await history(owner, '', privateRoom)).body.data).toHaveLength(1);
    const outsider = await h.user();
    expect((await history(outsider)).status).toBe(200);
    expectError(await send(outsider), 403, 'ROOM_ACCESS_DENIED');
    expectError(await send(null), 401, 'SESSION_REQUIRED');
    expectError(await history({ sessionId: randomUUID() }), 401, 'SESSION_INVALID');
    await moderate('ban');
    expectError(await history(member), 403, 'ROOM_BANNED');
    expect((await history()).status).toBe(200);
  });

  test('mute blocks send/edit but permits author delete even with permissionBits zero', async () => {
    const message = await sent();
    await moderate('mute');
    expectError(await send(member), 403, 'MEMBER_MUTED');
    expectError(await edit(member, message, { content: 'edited' }), 403, 'MEMBER_MUTED');
    await h.permissions(room, owner, member, 0);
    expect((await remove(member, message)).status).toBe(200);
  });

  test('each permission is checked now and room owner cannot edit another user message', async () => {
    const message = await sent();
    expectError(await edit(owner, message, { content: 'owner edit' }), 403, 'PERMISSION_DENIED');
    await h.permissions(room, owner, member, 1);
    expectError(await edit(member, message, { content: 'no edit permission' }), 403, 'PERMISSION_DENIED');
    await h.permissions(room, owner, member, 2);
    expectError(await send(member), 403, 'PERMISSION_DENIED');
    expect((await edit(member, message, { content: 'allowed edit' })).status).toBe(200);
    const ownersMessage = await sent(owner);
    expectError(await remove(member, ownersMessage), 403, 'PERMISSION_DENIED');
    await h.permissions(room, owner, member, 4);
    expect((await remove(member, ownersMessage)).status).toBe(200);
  });

  test('edit/delete scope message to room and kicked sender loses author privileges', async () => {
    const message = await sent();
    const other = await h.room(owner);
    expectError(await h.call('patch', `/api/chatrooms/${other.id}/messages/${message.id}`, owner, { content: 'wrong room' }), 404, 'MESSAGE_NOT_FOUND');
    expectError(await h.call('delete', `/api/chatrooms/${other.id}/messages/${message.id}`, owner), 404, 'MESSAGE_NOT_FOUND');
    await moderate('kick');
    expectError(await edit(member, message, { content: 'after kick' }), 403, 'ROOM_ACCESS_DENIED');
    expectError(await remove(member, message), 403, 'ROOM_ACCESS_DENIED');
    expect((await remove(owner, message)).status).toBe(200);
    expectError(await remove(owner, message), 404, 'MESSAGE_NOT_FOUND');
  });

  test.each([
    {}, { content: ' ' }, { content: null }, { content: 3 }, { content: '\0' }, { content: '\ud800' },
    { content: '😀'.repeat(4001) }, { content: 'x'.repeat(4000) + ' ' },
    { content: 'x', senderId: randomUUID() }, { content: 'x', sentAt: 5 },
    { content: 'x', uploadedFiles: null }, { uploadedFiles: [{}] },
    { uploadedFiles: [{ attachment: 'not base64!!' }] }, { uploadedFiles: [{ attachment: 'YQ==' , fileName: '../a' }] },
    { uploadedFiles: Array.from({ length: 6 }, () => ({ attachment: 'YQ==' })) },
  ])('malformed message input returns an application validation error %#', async input => {
    const response = await send(member, input);
    expect(response.status).toBe(400);
    expect(['VALIDATION_ERROR', 'INVALID_ATTACHMENT']).toContain(response.body.error.code);
    expect(await database.prisma.chatMessage.count()).toBe(0);
    expect(await database.prisma.attachmentAsset.count()).toBe(0);
    expect(h.publisher.publish).not.toHaveBeenCalled();
  });

  test.each(['limit=0', 'limit=101', 'limit=1.5', 'limit=2&limit=3', 'beforeMessageId=no', 'extra=true'])('invalid history query %s returns 400', async query => {
    expectError(await history(null, `?${query}`), 400, 'VALIDATION_ERROR');
  });

  test.each(['', '?q=', '?q=%20', '?q=ok&q=bad'])('search requires a nonblank single query %s', async query => {
    expectError(await h.call('get', `/api/chatrooms/${room.id}/search${query}`), 400, 'VALIDATION_ERROR');
  });

  test('4000 Unicode characters accepted and file-only message downloads publicly in attachment order', async () => {
    await sent(member, { content: '😀'.repeat(4000) });
    const privateRoom = await h.room(owner, { isPublic: false });
    const message = await sent(owner, { uploadedFiles: [fixtureFile(), { attachment: 'Yg==', fileName: 'second.bin' }] }, privateRoom);
    expect(message.content).toBe('');
    expect(message.attachments).toHaveLength(2);
    const rows = await database.prisma.chatMessageAttachment.findMany({ where: { messageId: message.id }, orderBy: { attachmentOrder: 'asc' } });
    expect(rows.map(row => row.attachmentUrl)).toEqual(message.attachments);
    const first = await h.call('get', message.attachments[0]);
    expect(first.status).toBe(200);
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect(first.headers['content-type']).toContain('application/octet-stream');
    expect(first.headers['content-disposition']).toContain('attachment');
    expect(first.body.toString('utf8')).toBe('file contents 😀');
  });

  test('edit defaults to dropping files, keepAttachments is explicit, sentAt is stable and deletion clears metadata/files', async () => {
    const message = await sent(member, { uploadedFiles: [fixtureFile()] });
    const original = await assetRow(message.attachments[0]);
    const filePath = path.join(h.config.uploadRoot, original.filePath);
    expect((await fs.stat(filePath)).isFile()).toBe(true);
    expectError(await edit(member, message, { keepAttachments: false }), 400, 'VALIDATION_ERROR');
    expectError(await edit(member, message, { content: 'new', keepAttachments: 'true' }), 400, 'VALIDATION_ERROR');
    expectError(await edit(member, message, { content: 'new', uploadedFiles: [] }), 400, 'VALIDATION_ERROR');
    h.setTime(h.now() + 5);
    const kept = await edit(member, message, { keepAttachments: true });
    expect(kept.body.data).toMatchObject({ content: '', attachments: message.attachments, sentAt: message.sentAt });
    const changed = await edit(member, message, { content: 'new text' });
    expect(changed.body.data).toMatchObject({ content: 'new text', attachments: [], sentAt: message.sentAt });
    expect(await assetRow(message.attachments[0])).toBeNull();
    await expect(fs.stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
    const second = await sent(member, { uploadedFiles: [fixtureFile()] });
    const asset = await assetRow(second.attachments[0]);
    expect((await remove(member, second)).status).toBe(200);
    expect(await assetRow(second.attachments[0])).toBeNull();
    expectError(await h.call('get', second.attachments[0]), 404, 'ASSET_NOT_FOUND');
    await expect(fs.stat(path.join(h.config.uploadRoot, asset.filePath))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(h.publisher.publish.mock.calls.filter(([record]) => record.type === 'MESSAGE_DELETED')[0][0].payload)
      .toEqual({ roomId: room.id, messageId: second.id, deletedBy: member.id });
  });

  test('accepts the full 5 × 5 MiB base64 request and rejects one excess decoded byte before creating files', async () => {
    const bytes = Buffer.alloc(5 * 1024 * 1024, 97);
    const encoded = bytes.toString('base64');
    const message = await sent(member, { uploadedFiles: Array.from({ length: 5 }, (_, index) => ({ attachment: encoded, fileName: `limit-${index}.bin` })) });
    expect(message.attachments).toHaveLength(5);
    expect(await database.prisma.attachmentAsset.count()).toBe(5);
    const rows = await database.prisma.attachmentAsset.findMany();
    expect(rows.every(row => row.size === BigInt(bytes.length))).toBe(true);
    const response = await send(member, { uploadedFiles: [{ attachment: Buffer.alloc(bytes.length + 1).toString('base64'), fileName: 'excess.bin' }] });
    expectError(response, 413, 'PAYLOAD_TOO_LARGE');
    expect(await database.prisma.attachmentAsset.count()).toBe(5);
    expect(await database.prisma.chatMessage.count()).toBe(1);
  }, 60_000);

  test('streaming JSON parser enforces 40 MiB with chunked encoding and no Content-Length', async () => {
    const server = h.app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    try {
      const result = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: server.address().port, path: `/api/chatrooms/${room.id}/messages`, method: 'POST', headers: {
          'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked', Authorization: `Bearer ${member.sessionId}`,
        } }, res => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', part => { text += part; });
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }));
          res.on('error', reject);
        });
        req.on('error', reject);
        req.setTimeout(20_000, () => req.destroy(new Error('Oversized body response timed out.')));
        req.write('{"content":"');
        const chunk = Buffer.alloc(128 * 1024, 97);
        for (let index = 0; index < 320; index += 1) req.write(chunk);
        req.end('"}');
      });
      expect(result).toMatchObject({ status: 413, body: { error: { code: 'PAYLOAD_TOO_LARGE' } } });
      expect(await database.prisma.chatMessage.count()).toBe(0);
      expect(await database.prisma.attachmentAsset.count()).toBe(0);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }, 30_000);

  test('failed DB insert compensates prepared disk files and rolls back asset metadata', async () => {
    const prepare = jest.spyOn(h.dependencies.assetService, 'prepareFiles');
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase3_fail_message() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture message failure'; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase3_fail_message BEFORE INSERT ON chat_messages FOR EACH ROW EXECUTE FUNCTION phase3_fail_message()');
    try {
      expectError(await send(member, { uploadedFiles: [fixtureFile()] }), 500, 'INTERNAL_ERROR');
      const prepared = await prepare.mock.results[0].value;
      expect(prepared).toHaveLength(1);
      await expect(fs.stat(path.join(h.config.uploadRoot, prepared[0].filePath))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await database.prisma.chatMessage.count()).toBe(0);
      expect(await database.prisma.attachmentAsset.count()).toBe(0);
      expect(h.publisher.publish).not.toHaveBeenCalled();
    } finally {
      prepare.mockRestore();
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase3_fail_message ON chat_messages');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase3_fail_message()');
    }
  });

  test('failed edit/delete transaction retains files and metadata; no event escapes rollback', async () => {
    const message = await sent(member, { uploadedFiles: [fixtureFile()] });
    const original = await assetRow(message.attachments[0]);
    h.publisher.publish.mockClear();
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase3_fail_asset_delete() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture asset failure'; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase3_fail_asset_delete BEFORE DELETE ON attachment_assets FOR EACH ROW EXECUTE FUNCTION phase3_fail_asset_delete()');
    try {
      expectError(await edit(member, message, { content: 'new' }), 500, 'INTERNAL_ERROR');
      expectError(await remove(member, message), 500, 'INTERNAL_ERROR');
      expect(await database.prisma.chatMessage.count({ where: { id: message.id } })).toBe(1);
      expect(await database.prisma.chatMessageAttachment.count({ where: { messageId: message.id } })).toBe(1);
      expect(await assetRow(message.attachments[0])).not.toBeNull();
      expect((await fs.stat(path.join(h.config.uploadRoot, original.filePath))).isFile()).toBe(true);
      expect(h.publisher.publish).not.toHaveBeenCalled();
    } finally {
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase3_fail_asset_delete ON attachment_assets');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase3_fail_asset_delete()');
    }
  });
});
