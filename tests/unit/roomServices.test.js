const RoomService = require('../../src/core/services/RoomService');
const { createTransactionRunner } = require('../../src/core/transactions');

const ACTOR = 'a1111111-1111-4111-8111-111111111111';
const OWNER = 'a2222222-2222-4222-8222-222222222222';
const ROOM = 'a3333333-3333-4333-8333-333333333333';
const SESSION = 'a4444444-4444-4444-8444-444444444444';
const CREATED = 'a5555555-5555-4555-8555-555555555555';

// This transaction double injects failures *after* the callback has completed.
// It verifies the service's boundary: rolled-back records must never escape
// through publishers, and retried commands retain the same identity/time.
function fixture({ owner = false, commitFailures = [] } = {}) {
  const actorId = owner ? OWNER : ACTOR;
  const state = {
    now: 1000,
    user: { id: actorId, username: 'alice', displayName: 'Alice', avatarPath: null, presence: 'AWAY', statusText: null },
    session: { id: SESSION, userId: actorId, createdAt: 0n, expiresAt: 2000n },
    room: { id: ROOM, ownerId: OWNER, name: 'Room', motd: '', isPublic: true, inviteCode: null,
      avatarPath: null, createdAt: 100n, _count: { memberships: 1 } },
    membership: owner ? { roomId: ROOM, userId: OWNER, joinedAt: 100n,
      permissionBits: 255, statusBits: 0, isInRoom: true } : null,
  };
  const trace = [];
  const client = {};
  let activeTransaction = false;
  let committed = 0;
  const pendingFailures = [...commitFailures];
  const prisma = { $transaction: jest.fn(async callback => {
    const snapshot = structuredClone(state);
    trace.push('begin');
    activeTransaction = true;
    try {
      const result = await callback(client);
      const failure = pendingFailures.shift();
      if (failure) throw failure;
      trace.push('commit');
      committed += 1;
      return result;
    } catch (error) {
      Object.assign(state, snapshot);
      trace.push('rollback');
      throw error;
    } finally { activeTransaction = false; }
  }) };
  const userRepository = {
    lock: jest.fn(async () => { trace.push('user-lock'); return state.user; }),
    findById: jest.fn(async () => state.user),
    update: jest.fn(async (id, data) => { state.user = { ...state.user, ...data }; return state.user; }),
  };
  const sessionRepository = {
    findById: jest.fn(async () => state.session),
    delete: jest.fn(async () => { state.session = null; }),
    countActiveForUser: jest.fn(async (id, now) => state.session && Number(state.session.expiresAt) > now ? 1 : 0),
  };
  const roomRepository = {
    lock: jest.fn(async () => { trace.push('room-lock'); return state.room; }),
    findById: jest.fn(async () => state.room),
    findByInviteCode: jest.fn(async code => state.room?.inviteCode === code ? state.room : null),
    create: jest.fn(async data => { state.room = { ...data, _count: { memberships: 0 } }; return state.room; }),
    update: jest.fn(async (id, data) => { state.room = { ...state.room, ...data }; return state.room; }),
    delete: jest.fn(async () => { state.room = null; state.membership = null; }),
    snapshotCleanup: jest.fn(async room => ({ roomId: room.id, avatarPath: room.avatarPath, attachmentUrls: [], assets: [] })),
  };
  const membershipRepository = {
    find: jest.fn(async () => state.membership),
    create: jest.fn(async data => {
      state.membership = data;
      state.room._count.memberships += 1;
      return data;
    }),
    update: jest.fn(async (roomId, userId, data) => { state.membership = { ...state.membership, ...data }; return state.membership; }),
    delete: jest.fn(async () => { state.membership = null; }),
    activeUserIds: jest.fn(async () => [OWNER, ACTOR]),
  };
  const publisher = { publish: jest.fn(async () => {
    expect(activeTransaction).toBe(false);
    expect(committed).toBeGreaterThan(0);
    trace.push('publish');
  }) };
  const cleanup = { deleteRoom: jest.fn(async () => {
    expect(activeTransaction).toBe(false);
    expect(committed).toBeGreaterThan(0);
    trace.push('cleanup');
  }) };
  const disconnectSession = jest.fn(async () => {
    expect(activeTransaction).toBe(false);
    expect(committed).toBeGreaterThan(0);
    expect(state.session).toBeNull();
    trace.push('disconnect');
  });
  const createId = jest.fn(() => CREATED);
  const createInviteCode = jest.fn(() => 'generated_code');
  const logger = { error: jest.fn() };
  const options = { userRepository, sessionRepository, roomRepository, membershipRepository,
    transactions: createTransactionRunner(prisma), clock: () => state.now,
    createId, createInviteCode, publisher, cleanup, disconnectSession, logger };
  return { state, trace, client, prisma, options, userRepository, sessionRepository,
    roomRepository, membershipRepository, publisher, cleanup, disconnectSession, createId, createInviteCode,
    service: new RoomService(options) };
}

test('a failed commit publishes nothing and restores room membership', async () => {
  const error = new Error('injected commit failure');
  const f = fixture({ commitFailures: [error] });
  await expect(f.service.join(SESSION, ROOM)).rejects.toBe(error);
  expect(f.state.membership).toBeNull();
  expect(f.trace.at(-1)).toBe('rollback');
  expect(f.publisher.publish).not.toHaveBeenCalled();
  expect(f.cleanup.deleteRoom).not.toHaveBeenCalled();
  expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
});

test('serialization retry publishes the committed join only once and preserves joinedAt', async () => {
  const f = fixture({ commitFailures: [{ code: '40001' }] });
  f.roomRepository.lock.mockImplementation(async () => {
    f.state.now += 100;
    f.trace.push('room-lock');
    return f.state.room;
  });
  await expect(f.service.join(SESSION, ROOM)).resolves.toMatchObject({ joinedAt: 1000, permissionBits: 3 });
  expect(f.prisma.$transaction).toHaveBeenCalledTimes(2);
  expect(f.membershipRepository.create.mock.calls.map(([data]) => data.joinedAt)).toEqual([1000n, 1000n]);
  expect(f.publisher.publish).toHaveBeenCalledTimes(1);
  expect(f.publisher.publish.mock.calls[0][0]).toMatchObject({ type: 'MEMBER_JOINED', payload: { roomId: ROOM } });
  expect(f.trace.filter(item => ['rollback', 'commit', 'publish'].includes(item))).toEqual(['rollback', 'commit', 'publish']);
});

test('creation retries retain one command UUID and timestamp and rollback owner membership', async () => {
  const f = fixture({ commitFailures: [{ code: 'P2034' }] });
  await expect(f.service.create(SESSION, { name: 'New room' })).resolves.toMatchObject({
    id: CREATED, ownerId: ACTOR, createdAt: 1000, memberCount: 1,
  });
  expect(f.createId).toHaveBeenCalledTimes(1);
  expect(f.roomRepository.create.mock.calls.map(([data]) => [data.id, data.createdAt])).toEqual([
    [CREATED, 1000n], [CREATED, 1000n],
  ]);
  expect(f.membershipRepository.create.mock.calls.map(([data]) => data.joinedAt)).toEqual([1000n, 1000n]);
  expect(f.state.membership).toMatchObject({ userId: ACTOR, permissionBits: 255, isInRoom: true });
  expect(f.publisher.publish).not.toHaveBeenCalled();
});

test('retry exhaustion never publishes an uncommitted event', async () => {
  const f = fixture({ commitFailures: [{ code: '40P01' }, { code: '40P01' }, { code: '40P01' }] });
  await expect(f.service.join(SESSION, ROOM)).rejects.toMatchObject({ code: 'TRANSACTION_RETRY_EXHAUSTED', status: 503 });
  expect(f.prisma.$transaction).toHaveBeenCalledTimes(3);
  expect(f.state.membership).toBeNull();
  expect(f.publisher.publish).not.toHaveBeenCalled();
});

test('generated invite collisions stop after three candidates without changing command identity', async () => {
  const f = fixture();
  f.createInviteCode.mockReturnValueOnce('taken_one').mockReturnValueOnce('taken_two').mockReturnValueOnce('taken_three');
  f.roomRepository.findByInviteCode.mockResolvedValue({ id: ROOM });
  await expect(f.service.create(SESSION, { name: 'Private', isPublic: false })).rejects.toMatchObject({ code: 'INVITE_CODE_TAKEN', status: 409 });
  expect(f.createInviteCode).toHaveBeenCalledTimes(3);
  expect(f.createId).toHaveBeenCalledTimes(1);
  expect(f.prisma.$transaction).toHaveBeenCalledTimes(3);
  expect(f.roomRepository.create).not.toHaveBeenCalled();
  expect(f.publisher.publish).not.toHaveBeenCalled();
});

test('unique conflict after a concurrent generated invite insert tries a new candidate', async () => {
  const f = fixture();
  f.createInviteCode.mockReturnValueOnce('taken_code').mockReturnValueOnce('free_code');
  let takenChecks = 0;
  f.roomRepository.findByInviteCode.mockImplementation(async code => {
    if (code === 'taken_code') return ++takenChecks === 1 ? null : { id: ROOM };
    return null;
  });
  const create = f.roomRepository.create.getMockImplementation();
  f.roomRepository.create.mockImplementationOnce(async () => { throw { code: 'P2002' }; }).mockImplementation(create);
  await expect(f.service.create(SESSION, { name: 'Private', isPublic: false })).resolves.toMatchObject({
    id: CREATED, inviteCode: 'free_code', inviteLink: '/?invite=free_code', createdAt: 1000,
  });
  expect(f.createInviteCode).toHaveBeenCalledTimes(2);
  expect(f.createId).toHaveBeenCalledTimes(1);
  expect(f.roomRepository.create.mock.calls.map(([data]) => [data.id, data.createdAt])).toEqual([
    [CREATED, 1000n], [CREATED, 1000n],
  ]);
});

test('a custom invite conflict never falls back to a generated code', async () => {
  const f = fixture();
  f.roomRepository.findByInviteCode.mockResolvedValue({ id: ROOM });
  await expect(f.service.create(SESSION, { name: 'Private', isPublic: false, inviteCode: 'Custom_code' }))
    .rejects.toMatchObject({ code: 'INVITE_CODE_TAKEN', status: 409 });
  expect(f.createInviteCode).not.toHaveBeenCalled();
  expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
});

test.each([
  { modelName: 'ChatRoom', target: ['invite_code'] },
  { modelName: 'ChatRoom', target: 'chat_rooms_invite_code_key' },
  { modelName: 'ChatRoom', driverAdapterError: { cause: { constraint: { fields: ['invite_code'] } } } },
  { driverAdapterError: { cause: { constraint: { index: 'chat_rooms_invite_code_key' } } } },
])('maps invite constraint conflict even when the winning row has already disappeared %#', async meta => {
  const f = fixture();
  f.roomRepository.findByInviteCode.mockResolvedValue(null);
  f.roomRepository.create.mockRejectedValue({ code: 'P2002', meta });
  await expect(f.service.create(SESSION, { name: 'Private', isPublic: false, inviteCode: 'Custom_code' }))
    .rejects.toMatchObject({ code: 'INVITE_CODE_TAKEN', status: 409 });
  expect(f.createInviteCode).not.toHaveBeenCalled();
  expect(f.roomRepository.findByInviteCode).toHaveBeenCalledTimes(1);
});

test.each([
  { modelName: 'ChatRoom', target: ['uuid'] },
  { modelName: 'RoomMembership', target: ['room_uuid', 'user_uuid'] },
  { modelName: 'RoomMembership', target: ['invite_code'] },
  { modelName: 'ChatRoom', driverAdapterError: { cause: { constraint: { fields: ['uuid'] } } } },
])('does not remap or retry an unrelated unique constraint %#', async meta => {
  const f = fixture();
  f.roomRepository.findByInviteCode.mockResolvedValue(null);
  const error = { code: 'P2002', meta };
  f.roomRepository.create.mockRejectedValue(error);
  await expect(f.service.create(SESSION, { name: 'Private', isPublic: false, inviteCode: 'Custom_code' })).rejects.toBe(error);
  expect(f.createInviteCode).not.toHaveBeenCalled();
  expect(f.roomRepository.findByInviteCode).toHaveBeenCalledTimes(1);
  expect(f.prisma.$transaction).toHaveBeenCalledTimes(1);
});

test('logout while waiting on the room lock prevents a previously authenticated mutation', async () => {
  const f = fixture();
  f.roomRepository.lock.mockImplementation(async () => {
    f.trace.push('room-lock');
    f.state.session = null;
    return f.state.room;
  });
  await expect(f.service.join(SESSION, ROOM)).rejects.toMatchObject({ code: 'SESSION_INVALID', status: 401 });
  expect(f.trace).toEqual(['begin', 'room-lock', 'user-lock', 'commit']);
  expect(f.membershipRepository.create).not.toHaveBeenCalled();
  expect(f.publisher.publish).not.toHaveBeenCalled();
  expect(f.disconnectSession).not.toHaveBeenCalled();
});

test('expiry while waiting on the room lock commits cleanup before disconnecting and reporting 401', async () => {
  const f = fixture();
  f.roomRepository.lock.mockImplementation(async () => {
    f.trace.push('room-lock');
    f.state.now = 2000;
    return f.state.room;
  });
  await expect(f.service.join(SESSION, ROOM)).rejects.toMatchObject({ code: 'SESSION_EXPIRED', status: 401 });
  expect(f.trace).toEqual(['begin', 'room-lock', 'user-lock', 'commit', 'disconnect', 'publish']);
  expect(f.state.session).toBeNull();
  expect(f.state.user.presence).toBe('OFFLINE');
  expect(f.disconnectSession).toHaveBeenCalledWith(SESSION, 'expired');
  expect(f.membershipRepository.create).not.toHaveBeenCalled();
  expect(f.publisher.publish).toHaveBeenCalledWith(expect.objectContaining({type: 'USER_UPDATED'}));
});

test('room deletion publishes a captured audience and cleans up only after its commit', async () => {
  const f = fixture({ owner: true, commitFailures: [{ code: 'P2034' }] });
  await expect(f.service.delete(SESSION, ROOM)).resolves.toEqual({});
  expect(f.state.room).toBeNull();
  expect(f.roomRepository.snapshotCleanup).toHaveBeenCalledTimes(2);
  expect(f.publisher.publish).toHaveBeenCalledTimes(1);
  expect(f.publisher.publish).toHaveBeenCalledWith({
    type: 'ROOM_DELETED', payload: { roomId: ROOM }, audience: { kind: 'users', userIds: [OWNER, ACTOR] },
  });
  expect(f.cleanup.deleteRoom).toHaveBeenCalledTimes(1);
  expect(f.cleanup.deleteRoom).toHaveBeenCalledWith({ roomId: ROOM, avatarPath: null, attachmentUrls: [], assets: [] });
  expect(f.trace.filter(item => ['rollback', 'commit', 'publish', 'cleanup'].includes(item)))
    .toEqual(['rollback', 'commit', 'publish', 'cleanup']);
});
