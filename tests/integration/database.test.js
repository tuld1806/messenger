const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createDatabase } = require('../../src/config/prisma');
const { seedDevelopment } = require('../../prisma/seed');
const { createTestDatabase, resetDatabase } = require('../helpers/database');

jest.setTimeout(30000);

describe('PostgreSQL base migration and database lifecycle', () => {
  let database;
  let prisma;

  beforeAll(async () => {
    database = await createTestDatabase();
    prisma = database.prisma;
  });
  beforeEach(async () => { await database.reset(); });
  afterAll(async () => { if (database) await database.close(); });

  async function fixture() {
    const user = await prisma.user.create({
      data: { id: randomUUID(), username: `fixture_${randomUUID()}`, displayName: 'Fixture User' },
    });
    const room = await prisma.chatRoom.create({
      data: { id: randomUUID(), ownerId: user.id, name: 'Fixture Room', createdAt: 1n, isPublic: true },
    });
    const message = await prisma.chatMessage.create({
      data: { id: randomUUID(), roomId: room.id, senderId: user.id, sentAt: 1n, content: 'Fixture' },
    });
    const membership = await prisma.roomMembership.create({
      data: { roomId: room.id, userId: user.id, joinedAt: 1n, permissionBits: 255, statusBits: 0 },
    });
    return { user, room, message, membership };
  }

  test('deploy creates exactly eight domain tables and deploying again preserves the migration', async () => {
    const tables = await prisma.$queryRaw`
      SELECT tablename FROM pg_tables
      WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'
      ORDER BY tablename`;
    expect(tables.map((row) => row.tablename)).toEqual([
      'attachment_assets', 'chat_message_attachments', 'chat_messages', 'chat_rooms',
      'room_memberships', 'sessions', 'user_credentials', 'users',
    ]);
    const before = await prisma.$queryRaw`
      SELECT migration_name, checksum FROM public._prisma_migrations ORDER BY migration_name`;
    const another = await createTestDatabase();
    await another.close();
    const after = await prisma.$queryRaw`
      SELECT migration_name, checksum FROM public._prisma_migrations ORDER BY migration_name`;
    expect(before).toHaveLength(1);
    expect(after).toEqual(before);
  });

  test('UUID and epoch fields preserve SQL types without database-generated IDs', async () => {
    const columns = await prisma.$queryRaw`
      SELECT table_name, column_name, data_type, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND (table_name, column_name) IN (
        ('users','uuid'), ('sessions','session_id'), ('sessions','created_at'),
        ('chat_messages','chat_message_uuid'), ('chat_messages','sent_timestamp'),
        ('attachment_assets','size'))`;
    const byName = Object.fromEntries(columns.map((column) => [`${column.table_name}.${column.column_name}`, column]));
    expect(byName['users.uuid']).toMatchObject({ data_type: 'uuid', column_default: null });
    expect(byName['chat_messages.chat_message_uuid']).toMatchObject({ data_type: 'uuid', column_default: null });
    expect(byName['sessions.session_id']).toMatchObject({ data_type: 'character varying', column_default: null });
    for (const name of ['sessions.created_at', 'chat_messages.sent_timestamp', 'attachment_assets.size']) {
      expect(byName[name].data_type).toBe('bigint');
    }
    const { message } = await fixture();
    expect(typeof message.sentAt).toBe('bigint');
  });

  test('workload indexes are present with the required column order', async () => {
    const indexes = await prisma.$queryRaw`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`;
    const byName = Object.fromEntries(indexes.map((index) => [index.indexname, index.indexdef]));
    const expected = {
      chat_messages_room_history_idx: '(chat_room_uuid, sent_timestamp, chat_message_uuid)',
      room_memberships_user_rooms_idx: '(user_uuid, is_in_room, room_uuid)',
      room_memberships_room_members_idx: '(room_uuid, is_in_room, joined_at, user_uuid)',
      chat_rooms_public_listing_idx: '(is_public, created_at, uuid)',
      sessions_user_expiry_idx: '(user_uuid, expires_at)',
      sessions_expiry_idx: '(expires_at)',
    };
    for (const [name, columns] of Object.entries(expected)) expect(byName[name]).toContain(columns);
  });

  test('username and non-null invite codes are unique, while public rooms may share null invite codes', async () => {
    const { user } = await fixture();
    await expect(prisma.user.create({
      data: { id: randomUUID(), username: user.username, displayName: 'Duplicate' },
    })).rejects.toMatchObject({ code: 'P2002' });
    const roomData = { ownerId: user.id, name: 'Private', createdAt: 1n, isPublic: false, inviteCode: 'same-code' };
    await prisma.chatRoom.create({ data: { id: randomUUID(), ...roomData } });
    await expect(prisma.chatRoom.create({ data: { id: randomUUID(), ...roomData } })).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.chatRoom.create({
      data: { id: randomUUID(), ownerId: user.id, name: 'Another public', createdAt: 1n, isPublic: true },
    })).resolves.toMatchObject({ inviteCode: null });
  });

  test('foreign keys reject missing users, rooms and messages', async () => {
    const { user, room } = await fixture();
    const absent = randomUUID();
    const invalidWrites = [
      () => prisma.userCredential.create({ data: { userId: absent, passwordHash: 'hash' } }),
      () => prisma.session.create({ data: { id: randomUUID(), userId: absent, createdAt: 1n, expiresAt: 2n } }),
      () => prisma.chatRoom.create({ data: { id: randomUUID(), ownerId: absent, name: 'Orphan', createdAt: 1n, isPublic: true } }),
      () => prisma.roomMembership.create({ data: { roomId: absent, userId: user.id, joinedAt: 1n, permissionBits: 3, statusBits: 0 } }),
      () => prisma.roomMembership.create({ data: { roomId: room.id, userId: absent, joinedAt: 1n, permissionBits: 3, statusBits: 0 } }),
      () => prisma.chatMessage.create({ data: { id: randomUUID(), roomId: absent, senderId: user.id, sentAt: 1n } }),
      () => prisma.chatMessage.create({ data: { id: randomUUID(), roomId: room.id, senderId: absent, sentAt: 1n } }),
      () => prisma.chatMessageAttachment.create({ data: { messageId: absent, attachmentOrder: 0, attachmentUrl: '/api/assets/missing' } }),
    ];
    for (const write of invalidWrites) await expect(write()).rejects.toMatchObject({ code: 'P2003' });
  });

  test('deleting membership preserves sender history; deleting room cascades messages, attachments and memberships', async () => {
    const { user, room, message } = await fixture();
    const assetId = randomUUID();
    await prisma.chatMessageAttachment.create({
      data: { messageId: message.id, attachmentOrder: 0, attachmentUrl: `/api/assets/${assetId}` },
    });
    await prisma.roomMembership.delete({ where: { roomId_userId: { roomId: room.id, userId: user.id } } });
    expect(await prisma.chatMessage.findUnique({ where: { id: message.id } })).not.toBeNull();
    await prisma.roomMembership.create({
      data: { roomId: room.id, userId: user.id, joinedAt: 2n, permissionBits: 255, statusBits: 0 },
    });
    await prisma.chatRoom.delete({ where: { id: room.id } });
    expect(await prisma.chatMessage.count()).toBe(0);
    expect(await prisma.chatMessageAttachment.count()).toBe(0);
    expect(await prisma.roomMembership.count()).toBe(0);
    expect(await prisma.user.count()).toBe(1);
  });

  test('user deletion cascades credentials, sessions and memberships, but restricts owners and message senders', async () => {
    const { user, room, message } = await fixture();
    await expect(prisma.user.delete({ where: { id: user.id } })).rejects.toMatchObject({ code: 'P2003' });
    const member = await prisma.user.create({
      data: { id: randomUUID(), username: 'member', displayName: 'Member' },
    });
    await prisma.chatMessage.update({ where: { id: message.id }, data: { senderId: member.id } });
    await expect(prisma.user.delete({ where: { id: member.id } })).rejects.toMatchObject({ code: 'P2003' });
    await prisma.chatMessage.delete({ where: { id: message.id } });
    await prisma.userCredential.create({ data: { userId: member.id, passwordHash: 'hash' } });
    await prisma.session.create({ data: { id: randomUUID(), userId: member.id, createdAt: 1n, expiresAt: 2n } });
    await prisma.roomMembership.create({
      data: { roomId: room.id, userId: member.id, joinedAt: 1n, permissionBits: 3, statusBits: 0 },
    });
    await prisma.user.delete({ where: { id: member.id } });
    expect(await prisma.userCredential.count()).toBe(0);
    expect(await prisma.session.count()).toBe(0);
    expect(await prisma.roomMembership.count()).toBe(1);
  });

  test.each([
    ['presence', ({ user }) => prisma.$executeRaw`UPDATE users SET presence = 'INVISIBLE' WHERE uuid = ${user.id}::uuid`],
    ['session chronology', ({ user }) => prisma.session.create({ data: { id: randomUUID(), userId: user.id, createdAt: 2n, expiresAt: 2n } })],
    ['negative session time', ({ user }) => prisma.session.create({ data: { id: randomUUID(), userId: user.id, createdAt: -1n, expiresAt: 1n } })],
    ['negative room time', ({ room }) => prisma.$executeRaw`UPDATE chat_rooms SET created_at = -1 WHERE uuid = ${room.id}::uuid`],
    ['negative joined time', ({ room }) => prisma.$executeRaw`UPDATE room_memberships SET joined_at = -1 WHERE room_uuid = ${room.id}::uuid`],
    ['permission mask', ({ room }) => prisma.$executeRaw`UPDATE room_memberships SET permission_bits = 256 WHERE room_uuid = ${room.id}::uuid`],
    ['negative permission mask', ({ room }) => prisma.$executeRaw`UPDATE room_memberships SET permission_bits = -1 WHERE room_uuid = ${room.id}::uuid`],
    ['status mask', ({ room }) => prisma.$executeRaw`UPDATE room_memberships SET status_bits = 4 WHERE room_uuid = ${room.id}::uuid`],
    ['banned active membership', ({ room }) => prisma.$executeRaw`UPDATE room_memberships SET status_bits = 2, is_in_room = true WHERE room_uuid = ${room.id}::uuid`],
    ['negative message time', ({ message }) => prisma.$executeRaw`UPDATE chat_messages SET sent_timestamp = -1 WHERE chat_message_uuid = ${message.id}::uuid`],
    ['negative attachment order', ({ message }) => prisma.chatMessageAttachment.create({ data: { messageId: message.id, attachmentOrder: -1, attachmentUrl: '/api/assets/file' } })],
    ['zero asset size', () => prisma.attachmentAsset.create({ data: { id: randomUUID(), filePath: 'test.bin', originalName: 'test.bin', size: 0n } })],
  ])('database rejects invalid %s independently of service validation', async (_name, invalidWrite) => {
    const data = await fixture();
    await expect(invalidWrite(data)).rejects.toThrow();
  });

  test('attachment order is unique per message and permits asset URI without an asset FK', async () => {
    const { message } = await fixture();
    const attachment = { messageId: message.id, attachmentOrder: 0, attachmentUrl: `/api/assets/${randomUUID()}` };
    await prisma.chatMessageAttachment.create({ data: attachment });
    await expect(prisma.chatMessageAttachment.create({ data: attachment })).rejects.toMatchObject({ code: 'P2002' });
    expect(await prisma.attachmentAsset.count()).toBe(0);
  });

  test('check failures roll back all writes in an interactive transaction', async () => {
    const id = randomUUID();
    await expect(prisma.$transaction(async (tx) => {
      await tx.user.create({ data: { id, username: 'rollback_user', displayName: 'Rollback' } });
      await tx.session.create({ data: { id: randomUUID(), userId: id, createdAt: 2n, expiresAt: 1n } });
    })).rejects.toThrow();
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.session.count()).toBe(0);
  });

  test('seed rejects production, missing explicit URL and non-development targets before writing', async () => {
    await expect(seedDevelopment({ env: { NODE_ENV: 'production', SEED_DATABASE_URL: process.env.TEST_DATABASE_URL } })).rejects.toThrow();
    await expect(seedDevelopment({ env: { DATABASE_URL: process.env.TEST_DATABASE_URL } })).rejects.toThrow();
    await expect(seedDevelopment({ env: { SEED_DATABASE_URL: process.env.TEST_DATABASE_URL } })).rejects.toThrow();
    expect(await prisma.user.count()).toBe(0);
  });

  test('reset refuses an unregistered Prisma client', async () => {
    const other = createDatabase({ databaseUrl: process.env.TEST_DATABASE_URL });
    try {
      await expect(resetDatabase(other.prisma)).rejects.toThrow('Refusing to reset');
    } finally {
      await other.close();
    }
  });

  test('test setup rejects a non-public connection schema before deploying or resetting', async () => {
    const original = process.env.TEST_DATABASE_URL;
    const changed = new URL(original);
    changed.searchParams.set('options', '-c search_path=pg_catalog');
    process.env.TEST_DATABASE_URL = changed.toString();
    try {
      await expect(createTestDatabase()).rejects.toThrow('does not match the explicit test target');
    } finally {
      process.env.TEST_DATABASE_URL = original;
    }
    expect(await prisma.user.count()).toBe(0);
  });

  test('closing the database twice closes the external pg pool and lets a child process exit', async () => {
    const script = `
      const { createDatabase } = require('./src/config/prisma');
      (async () => {
        const db = createDatabase({ databaseUrl: process.env.TEST_DATABASE_URL });
        await db.prisma.$queryRaw\`SELECT 1\`;
        const first = db.close();
        if (first !== db.close()) throw new Error('close must be idempotent');
        await first;
      })().catch(() => { process.exitCode = 1; });
    `;
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['-e', script], { cwd: process.cwd(), env: process.env, stdio: 'ignore' });
      const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Pool remained open after close.')); }, 8000);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code) => { clearTimeout(timer); if (code === 0) resolve(); else reject(new Error(`Lifecycle child exited with ${code}`)); });
    });
  });
});
