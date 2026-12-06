const { createTestDatabase } = require('../helpers/database');
const { createRoomHarness, expectError } = require('../helpers/rooms');

describe('phase 2 independent PostgreSQL transactions and room lock invariants', () => {
  let database;
  let h;
  let owner;
  let member;

  beforeAll(async () => { database = await createTestDatabase(); }, 60_000);
  beforeEach(async () => {
    await database.reset();
    h = createRoomHarness(database);
    owner = await h.user();
    member = await h.user();
  });
  afterAll(async () => { if (database) await database.close(); });

  const membership = (room, user) => database.prisma.roomMembership.findUnique({ where: { roomId_userId: { roomId: room.id, userId: user.id } } });
  const eager = pending => pending.then(response => response);

  async function waitForLocks(expected, queryPattern = '%FROM chat_rooms%FOR UPDATE%') {
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      const [row] = await database.prisma.$queryRaw`
        SELECT COUNT(*)::integer AS count FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock' AND query LIKE ${queryPattern}
      `;
      if (row.count >= expected) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Expected ${expected} independent PostgreSQL lock waiters.`);
  }

  // A separate real transaction owns the lock until both HTTP requests are observed
  // waiting in PostgreSQL. Promise.all alone would not prove actual overlap.
  async function overlap(room, startRequests, changeBeforeRelease = async () => {}) {
    let signalLocked;
    let signalFailed;
    let releaseLock;
    let heldClient;
    const locked = new Promise((resolve, reject) => { signalLocked = resolve; signalFailed = reject; });
    const release = new Promise(resolve => { releaseLock = resolve; });
    const holder = database.prisma.$transaction(async client => {
      await client.$queryRaw`SELECT uuid FROM chat_rooms WHERE uuid = ${room.id}::uuid FOR UPDATE`;
      heldClient = client;
      signalLocked();
      await release;
    }, { timeout: 15_000 });
    holder.catch(signalFailed);
    await locked;
    const pending = startRequests().map(eager);
    try {
      await waitForLocks(pending.length);
      await changeBeforeRelease(heldClient);
    } finally {
      releaseLock();
      await holder;
    }
    return Promise.all(pending);
  }

  async function expectOwnerInvariant(roomId) {
    const room = await database.prisma.chatRoom.findUnique({ where: { id: roomId } });
    const activeOwner = await database.prisma.roomMembership.findUnique({ where: { roomId_userId: { roomId, userId: room.ownerId } } });
    expect(activeOwner).toMatchObject({ isInRoom: true, permissionBits: 255, statusBits: 0 });
    const bannedActive = await database.prisma.$queryRaw`
      SELECT COUNT(*)::integer AS count FROM room_memberships
      WHERE room_uuid = ${roomId}::uuid AND is_in_room AND (status_bits & 2) <> 0
    `;
    expect(bannedActive[0].count).toBe(0);
    return room;
  }

  test('join/join serializes to one success, one conflict, one membership and one event', async () => {
    const room = await h.room(owner);
    const responses = await overlap(room, () => [
      h.call('post', `/api/chatrooms/${room.id}/join`, member, {}),
      h.call('post', `/api/chatrooms/${room.id}/join`, member, {}),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    expectError(responses.find(response => response.status === 409), 409, 'ALREADY_JOINED');
    expect(await database.prisma.roomMembership.count({ where: { roomId: room.id, userId: member.id } })).toBe(1);
    expect(h.publisher.publish.mock.calls.map(([event]) => event.type)).toEqual(['MEMBER_JOINED']);
    await expectOwnerInvariant(room.id);
  });

  test('join/ban always finishes banned and inactive, regardless of the first lock winner', async () => {
    const room = await h.room(owner);
    const [join, ban] = await overlap(room, () => [
      h.call('post', `/api/chatrooms/${room.id}/join`, member, {}),
      h.call('post', `/api/chatrooms/${room.id}/members/${member.id}/ban`, owner, {}),
    ]);
    expect(ban.status).toBe(200);
    expect([200, 403]).toContain(join.status);
    if (join.status === 403) expectError(join, 403, 'ROOM_BANNED');
    expect(await membership(room, member)).toMatchObject({ statusBits: 2, isInRoom: false });
    expect(h.publisher.publish.mock.calls.filter(([event]) => event.type === 'MEMBER_BANNED')).toHaveLength(1);
    await expectOwnerInvariant(room.id);
  });

  test('stale invite lookup cannot join after another transaction changes the locked room code', async () => {
    const room = await h.room(owner, { isPublic: false, inviteCode: 'BeforeRace' });
    const [join] = await overlap(room,
      () => [h.call('post', '/api/chatrooms/invite/BeforeRace/join', member)],
      client => client.chatRoom.update({ where: { id: room.id }, data: { inviteCode: 'AfterRace' } }));
    expectError(join, 404, 'INVITE_NOT_FOUND');
    expect(await membership(room, member)).toBeNull();
    expect(h.publisher.publish).not.toHaveBeenCalled();
    expect((await h.call('post', '/api/chatrooms/invite/AfterRace/join', member)).status).toBe(200);
  });

  test('transfer/leave cannot leave the resulting owner absent or demoted', async () => {
    const room = await h.room(owner);
    await h.join(room, member);
    h.publisher.publish.mockClear();
    const [transfer, leave] = await overlap(room, () => [
      h.call('post', `/api/chatrooms/${room.id}/transfer-ownership`, owner, { newOwnerId: member.id }),
      h.call('post', `/api/chatrooms/${room.id}/leave`, member, {}),
    ]);
    const final = await expectOwnerInvariant(room.id);
    if (transfer.status === 200) {
      expectError(leave, 403, 'OWNER_CANNOT_LEAVE');
      expect(final.ownerId).toBe(member.id);
    } else {
      expectError(transfer, 404, 'MEMBER_NOT_FOUND');
      expect(leave.status).toBe(200);
      expect(final.ownerId).toBe(owner.id);
    }
  });

  test('transfer/kick rechecks current owner and permission under the room lock', async () => {
    const room = await h.room(owner);
    await h.join(room, member);
    const [transfer, kick] = await overlap(room, () => [
      h.call('post', `/api/chatrooms/${room.id}/transfer-ownership`, owner, { newOwnerId: member.id }),
      h.call('post', `/api/chatrooms/${room.id}/members/${member.id}/kick`, owner, {}),
    ]);
    const final = await expectOwnerInvariant(room.id);
    if (transfer.status === 200) {
      expect(kick.status).toBe(403);
      expect(final.ownerId).toBe(member.id);
    } else {
      expectError(transfer, 404, 'MEMBER_NOT_FOUND');
      expect(kick.status).toBe(200);
      expect(final.ownerId).toBe(owner.id);
    }
  });

  test('delete/join cannot leave orphan memberships and deletion snapshots the committed active set', async () => {
    const room = await h.room(owner);
    const [remove, join] = await overlap(room, () => [
      h.call('delete', `/api/chatrooms/${room.id}`, owner),
      h.call('post', `/api/chatrooms/${room.id}/join`, member, {}),
    ]);
    expect(remove.status).toBe(200);
    expect([200, 404]).toContain(join.status);
    if (join.status === 404) expectError(join, 404, 'ROOM_NOT_FOUND');
    expect(await database.prisma.chatRoom.findUnique({ where: { id: room.id } })).toBeNull();
    expect(await database.prisma.roomMembership.count({ where: { roomId: room.id } })).toBe(0);
    const deleted = h.publisher.publish.mock.calls.find(([event]) => event.type === 'ROOM_DELETED')[0];
    const expected = join.status === 200 ? [owner.id, member.id] : [owner.id];
    expect(deleted.audience).toEqual({ kind: 'users', userIds: expect.arrayContaining(expected) });
    expect(deleted.audience.userIds).toHaveLength(expected.length);
  });

  test('logout while room command waits revokes authorization before any membership write', async () => {
    const room = await h.room(owner);
    const [join] = await overlap(room,
      () => [h.call('post', `/api/chatrooms/${room.id}/join`, member, {})],
      async () => {
        expect((await h.call('post', '/api/auth/logout', member)).status).toBe(200);
      });
    expectError(join, 401, 'SESSION_INVALID');
    expect(await membership(room, member)).toBeNull();
    expect(h.publisher.publish.mock.calls.map(([event]) => event.type)).toEqual(['USER_UPDATED']);
    expect(h.publisher.publish.mock.calls[0][0].payload).toMatchObject({id: member.id, presence: 'OFFLINE'});
  });

  test('session expiring while room command waits is rechecked after the lock', async () => {
    const room = await h.room(owner);
    const [join] = await overlap(room,
      () => [h.call('post', `/api/chatrooms/${room.id}/join`, member, {})],
      async () => { h.setTime(h.now() + 86_400_000); });
    expectError(join, 401, 'SESSION_EXPIRED');
    expect(await membership(room, member)).toBeNull();
    expect(await database.prisma.session.findUnique({ where: { id: member.sessionId } })).toBeNull();
    expect(h.publisher.publish.mock.calls.map(([event]) => event.type)).toEqual(['USER_UPDATED']);
    expect(h.publisher.publish.mock.calls[0][0].payload).toMatchObject({id: member.id, presence: 'OFFLINE'});
  });

  test('two private creates passing prechecks still resolve custom-invite uniqueness at the database', async () => {
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase2_hold_create() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock_shared(741203, 2); RETURN NEW; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase2_hold_create BEFORE INSERT ON chat_rooms FOR EACH ROW EXECUTE FUNCTION phase2_hold_create()');
    let signalLocked;
    let signalFailed;
    let releaseLock;
    const locked = new Promise((resolve, reject) => { signalLocked = resolve; signalFailed = reject; });
    const release = new Promise(resolve => { releaseLock = resolve; });
    const holder = database.prisma.$transaction(async client => {
      await client.$queryRaw`SELECT pg_advisory_xact_lock(741203, 2)::text`;
      signalLocked();
      await release;
    }, { timeout: 15_000 });
    holder.catch(signalFailed);
    let pending = [];
    try {
      await locked;
      pending = [owner, member].map(actor => eager(h.call('post', '/api/chatrooms', actor, { name: 'Unique race', isPublic: false, inviteCode: 'SharedCustom' })));
      try {
        await waitForLocks(2, '%INSERT INTO %chat_rooms%');
      } finally {
        releaseLock();
        await holder;
      }
      const responses = await Promise.all(pending);
      expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
      expectError(responses.find(response => response.status === 409), 409, 'INVITE_CODE_TAKEN');
      expect(await database.prisma.chatRoom.count()).toBe(1);
      expect(await database.prisma.roomMembership.count()).toBe(1);
      expect(h.publisher.publish).not.toHaveBeenCalled();
    } finally {
      releaseLock();
      await holder;
      await Promise.allSettled(pending);
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase2_hold_create ON chat_rooms');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase2_hold_create()');
    }
  });

  test('a PostgreSQL serialization rollback retries the command and publishes exactly once after commit', async () => {
    const room = await h.room(owner);
    await database.prisma.$executeRawUnsafe('CREATE SEQUENCE phase2_retry_sequence');
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase2_retry_join() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF nextval('phase2_retry_sequence') = 1 THEN RAISE EXCEPTION 'fixture serialization failure' USING ERRCODE = '40001'; END IF; RETURN NEW; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase2_retry_join BEFORE INSERT ON room_memberships FOR EACH ROW EXECUTE FUNCTION phase2_retry_join()');
    const observed = [];
    h.publisher.publish.mockImplementation(async event => {
      observed.push({ event, membership: await membership(room, member) });
    });
    try {
      const response = await h.call('post', `/api/chatrooms/${room.id}/join`, member, {});
      expect(response.status).toBe(200);
      expect(await database.prisma.roomMembership.count({ where: { roomId: room.id, userId: member.id } })).toBe(1);
      const [counter] = await database.prisma.$queryRaw`SELECT last_value::integer AS attempts FROM phase2_retry_sequence`;
      expect(counter.attempts).toBe(2);
      expect(observed).toHaveLength(1);
      expect(observed[0].membership).toMatchObject({ isInRoom: true });
      expect(observed[0].event.type).toBe('MEMBER_JOINED');
    } finally {
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase2_retry_join ON room_memberships');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase2_retry_join()');
      await database.prisma.$executeRawUnsafe('DROP SEQUENCE phase2_retry_sequence');
    }
  });
});
