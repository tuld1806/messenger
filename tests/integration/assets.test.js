const request = require('supertest');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createTestDatabase } = require('../helpers/database');
const { createRoomHarness, expectError } = require('../helpers/rooms');
const { createDependencies } = require('../../src/dependencies');
const createApp = require('../../src/app');

const PNG = Buffer.from([137,80,78,71,13,10,26,10,0]);
const GIF = Buffer.from('GIF89a123456');
const MAX = 5 * 1024 * 1024;

describe('phase 3 assets and avatars with PostgreSQL and real filesystem', () => {
  let database;
  let h;
  let dependencies;
  let app;
  let owner;
  let member;
  let root;

  beforeAll(async () => { database = await createTestDatabase(); }, 60_000);
  beforeEach(async () => {
    await database.reset();
    h = createRoomHarness(database);
    root = path.join(h.config.uploadRoot, 'assets-suite');
    await fs.rm(root, { recursive: true, force: true });
    await fs.mkdir(root, { recursive: true });
    const config = { ...h.config, uploadRoot: root };
    dependencies = createDependencies({ config, database, clock: h.now, publisher: h.publisher, logger: h.logger });
    app = createApp({ config, ...dependencies, logger: h.logger });
    owner = await h.user();
    member = await h.user();
  });
  afterEach(async () => { if (root) await fs.rm(root, { recursive: true, force: true }); });
  afterAll(async () => { if (database) await database.close(); });

  const call = (method, url, actor) => {
    const result = request(app)[method](url);
    return actor ? result.set('Authorization', `Bearer ${actor.sessionId}`) : result;
  };
  const raw = (url, actor, bytes = PNG, name = 'avatar.png') => call('put', url, actor).set('Content-Type', 'application/octet-stream').set('X-File-Name', name).send(bytes);
  const files = () => fs.readdir(root);

  test('raw and multipart avatar updates return DTO, preserve stable GET route and remove old metadata/bytes', async () => {
    const first = await raw('/api/user/me/avatar', owner);
    expect(first.status).toBe(200);
    const oldUrl = first.body.data.avatarUrl;
    expect(oldUrl).toMatch(/^\/api\/assets\/[a-f0-9-]{36}$/);
    const download = await call('get', `/api/user/${owner.id}/avatar`);
    expect(download.status).toBe(200);
    expect(download.headers['content-type']).toBe('image/png');
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(download.body).toEqual(PNG);
    const second = await call('put', '/api/user/me/avatar', owner).attach('file', GIF, 'my-avatar.gif');
    expect(second.status).toBe(200);
    expect(second.body.data.avatarUrl).not.toBe(oldUrl);
    expect(await files()).toHaveLength(1);
    expect(await database.prisma.attachmentAsset.count()).toBe(1);
    expectError(await call('get', oldUrl), 404, 'ASSET_NOT_FOUND');
    const current = await call('get', `/api/user/${owner.id}/avatar`);
    expect(current.body).toEqual(GIF);
    expect(current.headers['content-type']).toBe('image/gif');
    expect(h.publisher.publish.mock.calls.at(-1)[0]).toMatchObject({ type: 'USER_UPDATED', payload: { id: owner.id, avatarUrl: second.body.data.avatarUrl }, audience: { kind: 'userPeers', userId: owner.id } });
    const removed = await call('delete', '/api/user/me/avatar', owner);
    expect(removed.status).toBe(200);
    expect(removed.body.data.avatarUrl).toBeNull();
    expect(await files()).toHaveLength(0);
    expect(await database.prisma.attachmentAsset.count()).toBe(0);
    expectError(await call('get', `/api/user/${owner.id}/avatar`), 404, 'ASSET_NOT_FOUND');
  });

  test('room avatar requires MANAGE_ROOM, private GET requires membership, public asset URL remains downloadable', async () => {
    const room = await h.room(owner, { isPublic: false });
    const update = await raw(`/api/chatrooms/${room.id}/avatar`, owner);
    expect(update.status).toBe(200);
    expect(update.body.data.avatarUrl).toMatch(/^\/api\/assets\//);
    expect(update.body.data.inviteCode).toBe(room.inviteCode);
    expect(h.publisher.publish.mock.calls.at(-1)[0]).toMatchObject({ type: 'ROOM_UPDATED', payload: { avatarUrl: update.body.data.avatarUrl, inviteCode: null } });
    expectError(await call('get', `/api/chatrooms/${room.id}/avatar`), 403, 'ROOM_ACCESS_DENIED');
    expect((await call('get', update.body.data.avatarUrl)).status).toBe(200);
    await h.join(room, member);
    expect((await call('get', `/api/chatrooms/${room.id}/avatar`, member)).body).toEqual(PNG);
    expectError(await raw(`/api/chatrooms/${room.id}/avatar`, member), 403, 'PERMISSION_DENIED');
    expect(await files()).toHaveLength(1);
    await h.permissions(room, owner, member, 32);
    expect((await call('delete', `/api/chatrooms/${room.id}/avatar`, member)).status).toBe(200);
    expect(await files()).toEqual([]);
  });

  test('oversize raw and multipart avatars return 413 without resetting connection or writing a file', async () => {
    const bytes = Buffer.alloc(MAX + 1);
    PNG.copy(bytes);
    expectError(await raw('/api/user/me/avatar', owner, bytes), 413, 'PAYLOAD_TOO_LARGE');
    expectError(await call('put', '/api/user/me/avatar', owner).attach('file', bytes, 'avatar.png'), 413, 'PAYLOAD_TOO_LARGE');
    expect(await files()).toEqual([]);
  });

  test('exactly 5 MiB raw and multipart avatars are accepted', async () => {
    const bytes = Buffer.alloc(MAX);
    PNG.copy(bytes);
    expect((await raw('/api/user/me/avatar', owner, bytes)).status).toBe(200);
    expect((await call('put', '/api/user/me/avatar', owner).attach('file', bytes, 'avatar.png')).status).toBe(200);
    expect(await files()).toHaveLength(1);
  });

  test('multipart rejects extra fields, multiple files, wrong field and path-bearing filenames', async () => {
    for (const pending of [
      call('put', '/api/user/me/avatar', owner).field('extra', 'x').attach('file', PNG, 'a.png'),
      call('put', '/api/user/me/avatar', owner).attach('file', PNG, 'a.png').attach('file', PNG, 'b.png'),
      call('put', '/api/user/me/avatar', owner).attach('wrong', PNG, 'a.png'),
    ]) expectError(await pending, 400, 'INVALID_ATTACHMENT');
    expectError(await raw('/api/user/me/avatar', owner, PNG, '../evil.png'), 400, 'INVALID_ATTACHMENT');
    expect(await files()).toEqual([]);
  });

  test('JSON, missing raw filename, forged extension and invalid session cannot create avatars', async () => {
    expectError(await call('put', '/api/user/me/avatar', owner).send({ file: 'x' }), 400, 'INVALID_ATTACHMENT');
    expectError(await call('put', '/api/user/me/avatar', owner).set('Content-Type', 'application/octet-stream').send(PNG), 400, 'INVALID_ATTACHMENT');
    expectError(await raw('/api/user/me/avatar', owner, Buffer.from('<html>'), 'a.png'), 400, 'INVALID_ATTACHMENT');
    expectError(await raw('/api/user/me/avatar', null), 401, 'SESSION_REQUIRED');
    expect(await files()).toEqual([]);
  });

  test('avatar transaction rollback keeps old reference and file, removes prepared replacement', async () => {
    const original = await raw('/api/user/me/avatar', owner);
    const oldUrl = original.body.data.avatarUrl;
    const oldFiles = await files();
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase3_fail_avatar() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected avatar rollback'; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase3_fail_avatar BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION phase3_fail_avatar()');
    try {
      expectError(await raw('/api/user/me/avatar', owner, GIF, 'new.gif'), 500, 'INTERNAL_ERROR');
      expect((await database.prisma.user.findUnique({ where: { id: owner.id } })).avatarPath).toBe(oldUrl);
      expect(await files()).toEqual(oldFiles);
      expect(await database.prisma.attachmentAsset.count()).toBe(1);
      expect((await call('get', oldUrl)).body).toEqual(PNG);
    } finally {
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase3_fail_avatar ON users');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase3_fail_avatar()');
    }
  });

  test('serialization retry prepares avatar once and publishes only the committed result', async () => {
    await database.prisma.$executeRawUnsafe('CREATE SEQUENCE phase3_avatar_retry_sequence');
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase3_avatar_retry() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF nextval('phase3_avatar_retry_sequence') = 1 THEN RAISE EXCEPTION 'injected retry' USING ERRCODE = '40001'; END IF; RETURN NEW; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase3_avatar_retry BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION phase3_avatar_retry()');
    const prepare = jest.spyOn(dependencies.assetService, 'prepareAvatar');
    h.publisher.publish.mockClear();
    try {
      const result = await raw('/api/user/me/avatar', owner);
      expect(result.status).toBe(200);
      expect(prepare).toHaveBeenCalledTimes(1);
      expect(await files()).toHaveLength(1);
      expect(await database.prisma.attachmentAsset.count()).toBe(1);
      const [counter] = await database.prisma.$queryRaw`SELECT last_value::integer AS attempts FROM phase3_avatar_retry_sequence`;
      expect(counter.attempts).toBe(2);
      expect(h.publisher.publish).toHaveBeenCalledTimes(1);
      expect(h.publisher.publish.mock.calls[0][0].payload.avatarUrl).toBe(result.body.data.avatarUrl);
    } finally {
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase3_avatar_retry ON users');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase3_avatar_retry()');
      await database.prisma.$executeRawUnsafe('DROP SEQUENCE phase3_avatar_retry_sequence');
    }
  });

  test('postcommit physical cleanup failure returns success, hides deleted metadata and logs identity', async () => {
    const original = await raw('/api/user/me/avatar', owner);
    const unlink = dependencies.assetService.fs.unlink;
    const fake = Object.create(dependencies.assetService.fs);
    fake.unlink = jest.fn().mockRejectedValue(new Error('injected disk error'));
    dependencies.assetService.fs = fake;
    try {
      expect((await call('delete', '/api/user/me/avatar', owner)).status).toBe(200);
      expectError(await call('get', original.body.data.avatarUrl), 404, 'ASSET_NOT_FOUND');
      expect(await database.prisma.attachmentAsset.count()).toBe(0);
      expect(await files()).toHaveLength(1);
      expect(h.logger.error).toHaveBeenCalledWith(expect.objectContaining({ code: 'ASSET_CLEANUP_FAILED' }));
    } finally { fake.unlink = unlink; }
  });

  test('deleted room removes its avatar/message assets and bytes after cascade while keeping user avatar', async () => {
    const userAvatar = await raw('/api/user/me/avatar', owner);
    const room = await h.room(owner);
    const roomAvatar = await raw(`/api/chatrooms/${room.id}/avatar`, owner);
    const sent = await call('post', `/api/chatrooms/${room.id}/messages`, owner).send({ uploadedFiles: [{ attachment: 'cHJpdmF0ZSBmaWxl', fileName: 'file.txt' }] });
    expect(sent.status).toBe(201);
    expect(await files()).toHaveLength(3);
    expect((await call('delete', `/api/chatrooms/${room.id}`, owner)).status).toBe(200);
    expect(await files()).toHaveLength(1);
    expect(await database.prisma.attachmentAsset.count()).toBe(1);
    expectError(await call('get', roomAvatar.body.data.avatarUrl), 404, 'ASSET_NOT_FOUND');
    expectError(await call('get', sent.body.data.attachments[0]), 404, 'ASSET_NOT_FOUND');
    expect((await call('get', userAvatar.body.data.avatarUrl)).body).toEqual(PNG);
  });

  test('shared legacy asset is removed only after its final reference is removed', async () => {
    const first = await raw('/api/user/me/avatar', owner);
    await database.prisma.user.update({ where: { id: member.id }, data: { avatarPath: first.body.data.avatarUrl } });
    expect((await call('delete', '/api/user/me/avatar', owner)).status).toBe(200);
    expect(await files()).toHaveLength(1);
    expect((await call('get', first.body.data.avatarUrl)).status).toBe(200);
    expect((await call('delete', '/api/user/me/avatar', member)).status).toBe(200);
    expect(await files()).toHaveLength(0);
    expectError(await call('get', first.body.data.avatarUrl), 404, 'ASSET_NOT_FOUND');
  });

  test('public download downgrades mismatched media and HTML to octet-stream attachment; HEAD does not send bytes', async () => {
    const room = await h.room(owner, { isPublic: false });
    const sent = await call('post', `/api/chatrooms/${room.id}/messages`, owner).send({ uploadedFiles: [{ attachment: Buffer.from('<html>safe download</html>').toString('base64'), fileName: 'fake.png' }] });
    expect(sent.status).toBe(201);
    const url = sent.body.data.attachments[0];
    const get = await call('get', url);
    expect(get.status).toBe(200);
    expect(get.headers['content-type']).toBe('application/octet-stream');
    expect(get.headers['content-disposition']).toContain('attachment;');
    expect(get.headers['x-content-type-options']).toBe('nosniff');
    const head = await call('head', url);
    expect(head.status).toBe(200);
    expect(head.headers['content-type']).toBe('application/octet-stream');
    expect(head.text).toBeUndefined();
  });

  test('missing filesystem bytes and malicious stored paths return typed 404', async () => {
    const original = await raw('/api/user/me/avatar', owner);
    const [file] = await files();
    await fs.unlink(path.join(root, file));
    expectError(await call('get', original.body.data.avatarUrl), 404, 'ASSET_NOT_FOUND');
    const id = randomUUID();
    await database.prisma.attachmentAsset.create({ data: { id, filePath: '../secret', originalName: 'x', size: 1n } });
    expectError(await call('get', `/api/assets/${id}`), 404, 'ASSET_NOT_FOUND');
    expectError(await call('get', `/api/assets/${randomUUID()}`), 404, 'ASSET_NOT_FOUND');
  });
});
