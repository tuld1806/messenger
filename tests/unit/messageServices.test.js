const MessageService = require('../../src/core/services/MessageService');
const { createTransactionRunner } = require('../../src/core/transactions');

const USER = '11111111-1111-4111-8111-111111111111';
const ROOM = '22222222-2222-4222-8222-222222222222';
const SESSION = '33333333-3333-4333-8333-333333333333';
const MESSAGE = '44444444-4444-4444-8444-444444444444';
const ASSET = '55555555-5555-4555-8555-555555555555';

function fixture(failures = []) {
  const user = { id: USER, username: 'alice', displayName: 'Alice', presence: 'ONLINE', avatarPath: null, statusText: null, sessions: [{}] };
  const state = { message: null, session: { id: SESSION, userId: USER, expiresAt: 2000n }, membership: { roomId: ROOM, userId: USER, permissionBits: 3, statusBits: 0, isInRoom: true } };
  let inTransaction = false;
  const trace = [];
  const pending = [...failures];
  const client = {};
  const prisma = { $transaction: jest.fn(async callback => {
    const snapshot = structuredClone(state);
    inTransaction = true;
    try {
      const result = await callback(client);
      if (pending.length) throw pending.shift();
      trace.push('commit');
      return result;
    } catch (error) { Object.assign(state, snapshot); trace.push('rollback'); throw error; }
    finally { inTransaction = false; }
  }) };
  const prepared = [{ id: ASSET, url: `/api/assets/${ASSET}`, filePath: `${ASSET}.txt`, originalName: 'note.txt', size: 1n }];
  const assetService = {
    prepareFiles: jest.fn(async files => { expect(inTransaction).toBe(false); trace.push('prepare'); return files.length ? prepared : []; }),
    persist: jest.fn(async () => { expect(inTransaction).toBe(true); trace.push('persist'); }),
    discard: jest.fn(async () => { expect(inTransaction).toBe(false); trace.push('discard'); }),
    removeUrls: jest.fn(async () => { expect(inTransaction).toBe(true); trace.push('remove-metadata'); return prepared; }),
    cleanupFiles: jest.fn(async () => { expect(inTransaction).toBe(false); trace.push('cleanup-files'); }),
  };
  const messageRepository = {
    create: jest.fn(async (data, urls) => { state.message = { ...data, sender: user, attachments: urls.map(attachmentUrl => ({ attachmentUrl })) }; return state.message; }),
    find: jest.fn(async () => state.message),
    update: jest.fn(async (roomId, id, content, { keepAttachments }) => { state.message.content = content; if (!keepAttachments) state.message.attachments = []; return state.message; }),
    delete: jest.fn(async () => { state.message = null; }),
  };
  const publisher = { publish: jest.fn(async () => { expect(inTransaction).toBe(false); trace.push('publish'); }) };
  const logger = { error: jest.fn() };
  const options = {
    transactions: createTransactionRunner(prisma), clock: () => 1000, createId: jest.fn(() => MESSAGE),
    userRepository: { lock: jest.fn(async () => { trace.push('user-lock'); return user; }), update: jest.fn() },
    sessionRepository: { findById: jest.fn(async () => state.session), delete: jest.fn(async () => { state.session = null; }), countActiveForUser: jest.fn(async () => 1) },
    roomRepository: { lock: jest.fn(async () => { trace.push('room-lock'); return { id: ROOM, isPublic: true, ownerId: USER }; }) },
    membershipRepository: { find: jest.fn(async () => state.membership) },
    assetService, messageRepository, publisher, logger,
  };
  return { service: new MessageService(options), options, state, trace, prisma, publisher, assetService, messageRepository, logger, prepared };
}

const fileInput = { content: ' hello ', uploadedFiles: [{ attachment: 'YQ==', fileName: 'note.txt' }] };

test('send retries DB only: one upload, stable UUID/time, one post-commit event', async () => {
  const f = fixture([{ code: '40001' }]);
  await expect(f.service.send(SESSION, ROOM, fileInput)).resolves.toMatchObject({ id: MESSAGE, sentAt: 1000, content: 'hello', attachments: [`/api/assets/${ASSET}`] });
  expect(f.assetService.prepareFiles).toHaveBeenCalledTimes(1);
  expect(f.assetService.persist).toHaveBeenCalledTimes(2);
  expect(f.messageRepository.create.mock.calls.map(([data]) => [data.id, data.sentAt])).toEqual([[MESSAGE, 1000n], [MESSAGE, 1000n]]);
  expect(f.options.createId).toHaveBeenCalledTimes(1);
  expect(f.publisher.publish).toHaveBeenCalledTimes(1);
  expect(f.assetService.discard).not.toHaveBeenCalled();
  expect(f.trace).toEqual(['prepare', 'room-lock', 'user-lock', 'persist', 'rollback', 'room-lock', 'user-lock', 'persist', 'commit', 'publish']);
});

test('final transaction failure compensates new files and emits nothing', async () => {
  const failure = new Error('commit failed');
  const f = fixture([failure]);
  await expect(f.service.send(SESSION, ROOM, fileInput)).rejects.toBe(failure);
  expect(f.state.message).toBeNull();
  expect(f.assetService.discard).toHaveBeenCalledWith(f.prepared);
  expect(f.publisher.publish).not.toHaveBeenCalled();
});

test('retry exhaustion still discards once and never publishes an uncommitted message', async () => {
  const f = fixture([{ code: 'P2034' }, { code: 'P2034' }, { code: 'P2034' }]);
  await expect(f.service.send(SESSION, ROOM, fileInput)).rejects.toMatchObject({ code: 'TRANSACTION_RETRY_EXHAUSTED', status: 503 });
  expect(f.assetService.prepareFiles).toHaveBeenCalledTimes(1);
  expect(f.assetService.persist).toHaveBeenCalledTimes(3);
  expect(f.assetService.discard).toHaveBeenCalledTimes(1);
  expect(f.publisher.publish).not.toHaveBeenCalled();
});

test('compensation failure preserves original transaction error and logs IDs only', async () => {
  const failure = new Error('commit failed');
  const f = fixture([failure]);
  f.assetService.discard.mockRejectedValue(new Error('filesystem failure'));
  await expect(f.service.send(SESSION, ROOM, fileInput)).rejects.toBe(failure);
  expect(f.logger.error).toHaveBeenCalledWith({ code: 'ASSET_COMPENSATION_FAILED', assetIds: [ASSET] });
});

test('publisher failure leaves a committed send successful without compensating its files', async () => {
  const f = fixture();
  f.publisher.publish.mockRejectedValue(new Error('delivery failure'));
  await expect(f.service.send(SESSION, ROOM, fileInput)).resolves.toMatchObject({ id: MESSAGE });
  expect(f.state.message).not.toBeNull();
  expect(f.assetService.discard).not.toHaveBeenCalled();
  expect(f.logger.error).toHaveBeenCalledWith(expect.objectContaining({ code: 'ROOM_PUBLISH_FAILED' }));
});

test('session revoked while preparing files prevents insert and compensates once', async () => {
  const f = fixture();
  f.assetService.prepareFiles.mockImplementation(async () => { f.state.session = null; return f.prepared; });
  await expect(f.service.send(SESSION, ROOM, fileInput)).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  expect(f.assetService.discard).toHaveBeenCalledTimes(1);
  expect(f.messageRepository.create).not.toHaveBeenCalled();
});

test.each([
  [{ isInRoom: false }, 'ROOM_ACCESS_DENIED'], [{ statusBits: 2 }, 'ROOM_BANNED'],
  [{ statusBits: 1 }, 'MEMBER_MUTED'], [{ permissionBits: 2 }, 'PERMISSION_DENIED'],
])('current membership is checked inside room lock %#', async (data, code) => {
  const f = fixture();
  Object.assign(f.state.membership, data);
  await expect(f.service.send(SESSION, ROOM, fileInput)).rejects.toMatchObject({ code, status: 403 });
  expect(f.trace.indexOf('room-lock')).toBeLessThan(f.trace.indexOf('user-lock'));
  expect(f.messageRepository.create).not.toHaveBeenCalled();
  expect(f.assetService.discard).toHaveBeenCalledTimes(1);
});

test('edit metadata rollback preserves old attachment; post-commit cleanup failure keeps success', async () => {
  const f = fixture();
  await f.service.send(SESSION, ROOM, fileInput);
  const original = structuredClone(f.state.message);
  f.messageRepository.update.mockImplementationOnce(async () => { throw new Error('DB failed'); });
  await expect(f.service.edit(SESSION, ROOM, MESSAGE, { content: 'updated' })).rejects.toThrow('DB failed');
  expect(f.state.message).toEqual(original);
  expect(f.assetService.cleanupFiles).not.toHaveBeenCalled();
  f.assetService.cleanupFiles.mockRejectedValue(new Error('disk failed'));
  await expect(f.service.edit(SESSION, ROOM, MESSAGE, { content: 'updated' })).resolves.toMatchObject({ content: 'updated', attachments: [], sentAt: 1000 });
  expect(f.logger.error).toHaveBeenCalledWith({ code: 'ASSET_CLEANUP_FAILED', assetIds: [ASSET] });
});

test('muted author without DELETE may delete own message and cleanup after commit', async () => {
  const f = fixture();
  await f.service.send(SESSION, ROOM, fileInput);
  Object.assign(f.state.membership, { statusBits: 1, permissionBits: 0 });
  f.trace.length = 0;
  await expect(f.service.delete(SESSION, ROOM, MESSAGE)).resolves.toEqual({});
  expect(f.state.message).toBeNull();
  expect(f.trace).toEqual(['room-lock', 'user-lock', 'remove-metadata', 'commit', 'publish', 'cleanup-files']);
});
