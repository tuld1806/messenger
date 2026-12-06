const { randomUUID } = require('node:crypto');
const { inspect } = require('node:util');
const { createTestDatabase } = require('../helpers/database');
const { createRoomHarness, expectError, INITIAL_TIME } = require('../helpers/rooms');

const ROOM_FIELDS = ['id', 'ownerId', 'name', 'motd', 'avatarUrl', 'createdAt', 'isPublic', 'inviteCode', 'memberCount'];
const USER_FIELDS = ['id', 'username', 'displayName', 'avatarUrl', 'presence', 'statusText'];

describe('phase 2 room, membership and permission HTTP API with PostgreSQL', () => {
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
  afterEach(() => {
    if (!h) return;
    const output = inspect([h.publisher.publish.mock.calls, h.logger.error.mock.calls], { depth: 12 });
    expect(output).not.toContain(owner.sessionId);
    expect(output).not.toContain(member.sessionId);
    expect(output).not.toContain(process.env.TEST_DATABASE_URL);
    expect(output).not.toMatch(/passwordHash|password_hash/);
  });

  const membership = (room, user) => database.prisma.roomMembership.findUnique({ where: { roomId_userId: { roomId: room.id, userId: user.id } } });
  const moderate = (room, actor, target, action, reason) => h.call('post', `/api/chatrooms/${room.id}/members/${target.id}/${action}`, actor, reason === undefined ? {} : { reason });

  function expectRoomDTO(dto, expected = {}) {
    expect(Object.keys(dto).sort()).toEqual([...ROOM_FIELDS].sort());
    expect(dto).toMatchObject(expected);
    expect(Number.isSafeInteger(dto.createdAt)).toBe(true);
    expect(dto.avatarUrl).toBeNull();
  }

  function expectMembershipDTO(dto, room, user, expected = {}) {
    expect(Object.keys(dto).sort()).toEqual(['roomId', 'userId', 'joinedAt', 'permissionBits', 'statusBits', 'isInRoom', 'user'].sort());
    expect(dto).toMatchObject({ roomId: room.id, userId: user.id, ...expected });
    expect(Number.isSafeInteger(dto.joinedAt)).toBe(true);
    expect(Object.keys(dto.user).sort()).toEqual([...USER_FIELDS].sort());
    expect(dto.user.id).toBe(user.id);
  }

  test('create defaults to public and atomically creates the ALL owner membership', async () => {
    const room = await h.room(owner, { name: '  Public 😀  ', motd: '  Welcome  ' });
    expect(Object.keys(room).sort()).toEqual([...ROOM_FIELDS, 'inviteLink'].sort());
    expect(room).toMatchObject({ ownerId: owner.id, name: 'Public 😀', motd: 'Welcome', isPublic: true, inviteCode: null, inviteLink: null, memberCount: 1, createdAt: INITIAL_TIME });
    const row = await membership(room, owner);
    expect(row).toMatchObject({ permissionBits: 255, statusBits: 0, isInRoom: true, joinedAt: BigInt(room.createdAt) });
    expect(h.publisher.publish).not.toHaveBeenCalled();
  });

  test('private custom/generated invite codes are unique, case sensitive and linked to the UI', async () => {
    const room = await h.room(owner, { isPublic: false, inviteCode: '  Abc_-1  ' });
    expect(room).toMatchObject({ inviteCode: 'Abc_-1', inviteLink: '/?invite=Abc_-1' });
    const generated = await h.room(owner, { isPublic: false, inviteCode: '   ' });
    expect(generated.inviteCode).toMatch(/^[A-Za-z0-9_-]{4,32}$/);
    expectError(await h.call('post', '/api/chatrooms', owner, { name: 'Duplicate', isPublic: false, inviteCode: room.inviteCode }), 409, 'INVITE_CODE_TAKEN');
    expectError(await h.call('get', '/api/chatrooms/invite/abc_-1'), 404, 'INVITE_NOT_FOUND');
  });

  test('failed owner-membership insertion rolls back the room and emits nothing', async () => {
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase2_fail_membership() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture membership failure'; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase2_fail_membership BEFORE INSERT ON room_memberships FOR EACH ROW EXECUTE FUNCTION phase2_fail_membership()');
    try {
      expectError(await h.call('post', '/api/chatrooms', owner, { name: 'Rollback room' }), 500, 'INTERNAL_ERROR');
      expect(await database.prisma.chatRoom.count()).toBe(0);
      expect(await database.prisma.roomMembership.count()).toBe(0);
      expect(h.publisher.publish).not.toHaveBeenCalled();
    } finally {
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase2_fail_membership ON room_memberships');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase2_fail_membership()');
    }
  });

  test.each([
    ['missing name', {}], ['blank name', { name: '  ' }], ['wrong name type', { name: 2 }],
    ['null name', { name: null }], ['name >64 Unicode points', { name: '😀'.repeat(65) }],
    ['raw name >64', { name: `${'a'.repeat(64)} ` }], ['NUL name', { name: 'x\u0000y' }],
    ['ill-formed name', { name: '\ud800' }], ['MOTD >512', { name: 'x', motd: '😀'.repeat(513) }],
    ['raw MOTD >512', { name: 'x', motd: `${'a'.repeat(512)} ` }], ['null MOTD', { name: 'x', motd: null }],
    ['string boolean', { name: 'x', isPublic: 'false' }], ['public invite', { name: 'x', inviteCode: 'secret' }],
    ['short invite', { name: 'x', isPublic: false, inviteCode: 'abc' }],
    ['long invite', { name: 'x', isPublic: false, inviteCode: 'x'.repeat(33) }],
    ['invalid invite characters', { name: 'x', isPublic: false, inviteCode: 'bad code' }],
    ['null invite', { name: 'x', isPublic: false, inviteCode: null }],
    ['unknown property', { name: 'x', ownerId: randomUUID() }], ['array body', []],
  ])('rejects invalid create: %s', async (_label, input) => {
    expectError(await h.call('post', '/api/chatrooms', owner, input), 400, 'VALIDATION_ERROR');
    expect(await database.prisma.chatRoom.count()).toBe(0);
  });

  test('accepts maximum Unicode room fields and PATCH preserves omitted fields', async () => {
    const room = await h.room(owner, { name: '😀'.repeat(64), motd: '😀'.repeat(512) });
    const response = await h.call('patch', `/api/chatrooms/${room.id}`, owner, { name: '  New name  ' });
    expect(response.status).toBe(200);
    expectRoomDTO(response.body.data, { name: 'New name', motd: room.motd });
    const event = h.publisher.publish.mock.calls.at(-1)[0];
    expect(event).toMatchObject({ type: 'ROOM_UPDATED', payload: { id: room.id, inviteCode: null }, audience: { kind: 'room', roomId: room.id } });
  });

  test.each([{}, { ownerId: randomUUID() }, { permissionBits: 255 }, { isPublic: false }, { avatarUrl: '/x' }, { motd: null }])('PATCH rejects unsupported or empty input %j', async body => {
    const room = await h.room(owner);
    expectError(await h.call('patch', `/api/chatrooms/${room.id}`, owner, body), 400, 'VALIDATION_ERROR');
  });

  test('listing is public-only and stable, mine is active-only and masks invite by permission', async () => {
    const a = await h.room(owner);
    const b = await h.room(owner);
    const privateRoom = await h.room(owner, { isPublic: false, inviteCode: 'Secret_1' });
    await h.join(a, member);
    await h.join(privateRoom, member);
    const listing = await h.call('get', '/api/chatrooms/listing');
    expect(listing.status).toBe(200);
    expect(listing.body.data.map(item => item.id)).toEqual([a.id, b.id].sort());
    listing.body.data.forEach(dto => expectRoomDTO(dto, { isPublic: true, inviteCode: null }));
    const mine = await h.call('get', '/api/chatrooms/mine', member);
    expect(mine.body.data.map(item => item.id)).toEqual([a.id, privateRoom.id].sort());
    expect(mine.body.data.every(item => item.inviteCode === null)).toBe(true);
    await h.permissions(privateRoom, owner, member, 35);
    const managerMine = await h.call('get', '/api/chatrooms/mine', member);
    expect(managerMine.body.data.find(item => item.id === privateRoom.id).inviteCode).toBe('Secret_1');
    await moderate(a, owner, member, 'ban');
    expect((await h.call('get', '/api/chatrooms/mine', member)).body.data.map(item => item.id)).toEqual([privateRoom.id]);
  });

  test.each(['0', '-1', '101', '1.5', 'abc', '', '2&limit=3'])('rejects invalid listing/mine limit %s', async limit => {
    expectError(await h.call('get', `/api/chatrooms/listing?limit=${limit}`), 400, 'VALIDATION_ERROR');
    expectError(await h.call('get', `/api/chatrooms/mine?limit=${limit}`, owner), 400, 'VALIDATION_ERROR');
  });

  test('listing default 50, maximum 100 and explicit 1 use stable descending time then UUID', async () => {
    const ids = Array.from({ length: 103 }, () => randomUUID()).sort();
    await database.prisma.chatRoom.createMany({ data: ids.map((id, i) => ({ id, ownerId: owner.id, name: `Bulk ${i}`, motd: '', createdAt: BigInt(INITIAL_TIME + (i < 2 ? 1 : 0)), isPublic: true })) });
    const expected = [...ids.slice(0, 2), ...ids.slice(2)];
    const listing = await h.call('get', '/api/chatrooms/listing');
    expect(listing.body.data.map(item => item.id)).toEqual(expected.slice(0, 50));
    expect((await h.call('get', '/api/chatrooms/listing?limit=100')).body.data).toHaveLength(100);
    expect((await h.call('get', '/api/chatrooms/listing?limit=1')).body.data.map(item => item.id)).toEqual(expected.slice(0, 1));
  });

  test('overview access and invite preview preserve private metadata boundaries', async () => {
    const publicRoom = await h.room(owner);
    const privateRoom = await h.room(owner, { isPublic: false, inviteCode: 'Private_1' });
    const guest = await h.call('get', `/api/chatrooms/${publicRoom.id}/overview`);
    expect(guest.body.data).toMatchObject({ memberCount: 1, viewerMembership: null, inviteCode: null });
    expect(Object.keys(guest.body.data.members[0]).sort()).toEqual([...USER_FIELDS].sort());
    expectError(await h.call('get', `/api/chatrooms/${privateRoom.id}/overview`), 403, 'ROOM_ACCESS_DENIED');
    expectError(await h.call('get', `/api/chatrooms/${privateRoom.id}/overview`, member), 403, 'ROOM_ACCESS_DENIED');
    const preview = await h.call('get', '/api/chatrooms/invite/Private_1');
    expect(preview.body.data).toMatchObject({ id: privateRoom.id, ownerId: owner.id, memberCount: 1, members: [], viewerMembership: null, inviteCode: null });
    await h.join(privateRoom, member);
    const inside = await h.call('get', `/api/chatrooms/${privateRoom.id}/overview`, member);
    expect(inside.body.data.inviteCode).toBeNull();
    expectMembershipDTO(inside.body.data.viewerMembership, privateRoom, member, { permissionBits: 3 });
    expect((await h.call('get', `/api/chatrooms/${privateRoom.id}/overview`, owner)).body.data.inviteCode).toBe('Private_1');
    await moderate(publicRoom, owner, member, 'ban');
    expectError(await h.call('get', `/api/chatrooms/${publicRoom.id}/overview`, member), 403, 'ROOM_BANNED');
    expect((await h.call('get', `/api/chatrooms/${publicRoom.id}/overview`)).status).toBe(200);
  });

  test('overview caps members at 50 while full members API retains all active members and stable order', async () => {
    const room = await h.room(owner);
    const ids = Array.from({ length: 53 }, () => randomUUID()).sort();
    await database.prisma.user.createMany({ data: ids.map((id, i) => ({ id, username: `bulk_${i}`, displayName: 'Bulk', presence: 'ONLINE' })) });
    await database.prisma.roomMembership.createMany({ data: ids.map(id => ({ roomId: room.id, userId: id, joinedAt: BigInt(INITIAL_TIME + 1), permissionBits: 3, statusBits: 0, isInRoom: true })) });
    const overview = await h.call('get', `/api/chatrooms/${room.id}/overview`);
    expect(overview.body.data.memberCount).toBe(54);
    expect(overview.body.data.members.map(user => user.id)).toEqual([owner.id, ...ids].slice(0, 50));
    expect(overview.body.data.members[1].presence).toBe('OFFLINE');
    const members = await h.call('get', `/api/chatrooms/${room.id}/members`, owner);
    expect(members.body.data.map(item => item.userId)).toEqual([owner.id, ...ids]);
  });

  test('join validates current private invite, duplicate join conflicts and reset invalidates old invite', async () => {
    const room = await h.room(owner, { isPublic: false, inviteCode: 'OldCode' });
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, member, {}), 403, 'ROOM_ACCESS_DENIED');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, member, { inviteCode: 'WrongCode' }), 403, 'ROOM_ACCESS_DENIED');
    expect((await h.call('post', '/api/chatrooms/invite/OldCode/join', member)).status).toBe(200);
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, member, { inviteCode: 'OldCode' }), 409, 'ALREADY_JOINED');
    expect(h.publisher.publish.mock.calls.filter(([event]) => event.type === 'MEMBER_JOINED')).toHaveLength(1);
    expectError(await h.call('post', `/api/chatrooms/${room.id}/invite-code`, owner, { inviteCode: 'OldCode' }), 409, 'INVITE_CODE_TAKEN');
    h.publisher.publish.mockClear();
    const reset = await h.call('post', `/api/chatrooms/${room.id}/invite-code`, owner, { inviteCode: 'NewCode' });
    expect(reset.body).toEqual({ data: { inviteCode: 'NewCode', inviteLink: '/?invite=NewCode' } });
    expect(h.publisher.publish).not.toHaveBeenCalled();
    expectError(await h.call('get', '/api/chatrooms/invite/OldCode'), 404, 'INVITE_NOT_FOUND');
    const outsider = await h.user();
    expectError(await h.call('post', '/api/chatrooms/invite/OldCode/join', outsider), 404, 'INVITE_NOT_FOUND');
    expect((await h.call('post', '/api/chatrooms/invite/NewCode/join', outsider)).status).toBe(200);
  });

  test('reset invite is private-manager only and cannot collide with another room', async () => {
    const publicRoom = await h.room(owner);
    expectError(await h.call('post', `/api/chatrooms/${publicRoom.id}/invite-code`, owner, {}), 400, 'VALIDATION_ERROR');
    const a = await h.room(owner, { isPublic: false, inviteCode: 'Code_A' });
    const b = await h.room(owner, { isPublic: false, inviteCode: 'Code_B' });
    await h.join(a, member);
    expectError(await h.call('post', `/api/chatrooms/${a.id}/invite-code`, member, {}), 403, 'PERMISSION_DENIED');
    expectError(await h.call('post', `/api/chatrooms/${a.id}/invite-code`, owner, { inviteCode: b.inviteCode }), 409, 'INVITE_CODE_TAKEN');
    expect((await database.prisma.chatRoom.findUnique({ where: { id: a.id } })).inviteCode).toBe(a.inviteCode);
  });

  test('leave deletes membership, normal audience includes leaver and rejoin restores defaults', async () => {
    const room = await h.room(owner);
    await h.join(room, member);
    await h.permissions(room, owner, member, 127);
    expectError(await h.call('post', `/api/chatrooms/${room.id}/leave`, owner, {}), 403, 'OWNER_CANNOT_LEAVE');
    h.publisher.publish.mockClear();
    const response = await h.call('post', `/api/chatrooms/${room.id}/leave`, member, { reason: '  goodbye  ' });
    expect(response.body).toEqual({ data: {} });
    expect(await membership(room, member)).toBeNull();
    expect(h.publisher.publish).toHaveBeenCalledWith(expect.objectContaining({ type: 'MEMBER_LEFT', payload: expect.objectContaining({ roomId: room.id, user: expect.objectContaining({ id: member.id }), reason: 'goodbye' }), audience: { kind: 'room', roomId: room.id, extraUserIds: [member.id] } }));
    h.setTime(INITIAL_TIME + 1);
    expectMembershipDTO(await h.join(room, member), room, member, { permissionBits: 3, statusBits: 0, joinedAt: INITIAL_TIME + 1 });
  });

  test('silent leave sends a null reason exclusively to the leaving user', async () => {
    const room = await h.room(owner);
    await h.join(room, member);
    h.publisher.publish.mockClear();
    expect((await h.call('post', `/api/chatrooms/${room.id}/leave`, member, { silentLeave: true, reason: 'private reason' })).status).toBe(200);
    expect(h.publisher.publish).toHaveBeenCalledTimes(1);
    expect(h.publisher.publish.mock.calls[0][0]).toMatchObject({ type: 'MEMBER_LEFT', payload: { reason: null }, audience: { kind: 'users', userIds: [member.id] } });
    expect(JSON.stringify(h.publisher.publish.mock.calls)).not.toContain('private reason');
  });

  test('kick removes membership and allows a fresh join', async () => {
    const room = await h.room(owner);
    await h.join(room, member);
    expect((await moderate(room, owner, member, 'kick', 'reason')).status).toBe(200);
    expect(await membership(room, member)).toBeNull();
    expect(h.publisher.publish.mock.calls.at(-1)[0]).toMatchObject({ type: 'MEMBER_KICKED', payload: { userId: member.id, actorId: owner.id, reason: 'reason' }, audience: { kind: 'room', roomId: room.id, extraUserIds: [member.id] } });
    expectMembershipDTO(await h.join(room, member), room, member, { permissionBits: 3, statusBits: 0 });
  });

  test.each([false, true])('ban before/after join (%s) survives every join path and unban requires joining again', async wasMember => {
    const room = await h.room(owner, { isPublic: false, inviteCode: 'BanCode' });
    if (wasMember) {
      await h.join(room, member);
      await moderate(room, owner, member, 'mute');
    }
    expect((await moderate(room, owner, member, 'ban', 'abuse')).status).toBe(200);
    expect(await membership(room, member)).toMatchObject({ statusBits: wasMember ? 3 : 2, isInRoom: false });
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, member, { inviteCode: 'BanCode' }), 403, 'ROOM_BANNED');
    expectError(await h.call('post', '/api/chatrooms/invite/BanCode/join', member), 403, 'ROOM_BANNED');
    expectError(await moderate(room, owner, member, 'ban'), 409, 'ALREADY_BANNED');
    expect((await moderate(room, owner, member, 'unban')).status).toBe(200);
    expect(await membership(room, member)).toBeNull();
    expect((await h.call('get', `/api/chatrooms/${room.id}/overview`, owner)).body.data.memberCount).toBe(1);
    expectError(await moderate(room, owner, member, 'unban'), 409, 'NOT_BANNED');
    expectMembershipDTO(await h.join(room, member), room, member, { permissionBits: 3, statusBits: 0 });
  });

  test('members filters ban records by active actor permission and denies outsiders/guests', async () => {
    const room = await h.room(owner);
    await h.join(room, member);
    const banned = await h.user();
    await moderate(room, owner, banned, 'ban');
    expect((await h.call('get', `/api/chatrooms/${room.id}/members`, member)).body.data).toHaveLength(2);
    const adminMembers = await h.call('get', `/api/chatrooms/${room.id}/members`, owner);
    expect(adminMembers.body.data).toHaveLength(3);
    expectMembershipDTO(adminMembers.body.data.find(dto => dto.userId === banned.id), room, banned, { statusBits: 2, isInRoom: false });
    expectError(await h.call('get', `/api/chatrooms/${room.id}/members`), 401, 'SESSION_REQUIRED');
    expectError(await h.call('get', `/api/chatrooms/${room.id}/members`, banned), 403, 'ROOM_BANNED');
  });

  test('mute/unmute preserves permissions and only publishes actual state changes', async () => {
    const room = await h.room(owner);
    await h.join(room, member);
    await h.permissions(room, owner, member, 63);
    h.publisher.publish.mockClear();
    for (const action of ['mute', 'mute', 'unmute', 'unmute']) expect((await moderate(room, owner, member, action)).status).toBe(200);
    expect(await membership(room, member)).toMatchObject({ permissionBits: 63, statusBits: 0, isInRoom: true });
    expect(h.publisher.publish.mock.calls.map(([event]) => event.type)).toEqual(['MEMBER_MUTED', 'MEMBER_UNMUTED']);
  });

  test.each(['kick', 'ban', 'unban', 'mute', 'unmute'])('%s denies self, owner and missing permission without publishing', async action => {
    const room = await h.room(owner);
    await h.join(room, member);
    const outsider = await h.user();
    h.publisher.publish.mockClear();
    expectError(await moderate(room, owner, owner, action), 400, 'VALIDATION_ERROR');
    expectError(await moderate(room, member, outsider, action), 403, 'PERMISSION_DENIED');
    await h.permissions(room, owner, member, 255);
    h.publisher.publish.mockClear();
    expectError(await moderate(room, member, owner, action), 403, 'OWNER_PROTECTED');
    expect(h.publisher.publish).not.toHaveBeenCalled();
  });

  test.each(['kick', 'ban', 'unban', 'mute', 'unmute', 'permissions'])('non-owner admin cannot act on another admin via %s', async action => {
    const room = await h.room(owner);
    const admin = await h.user();
    await h.join(room, member);
    await h.join(room, admin);
    await h.permissions(room, owner, member, 255);
    await h.permissions(room, owner, admin, 255);
    h.publisher.publish.mockClear();
    const response = action === 'permissions'
      ? await h.call('put', `/api/chatrooms/${room.id}/members/${admin.id}/permissions`, member, { permissionBits: 3 })
      : await moderate(room, member, admin, action);
    expectError(response, 403, 'PERMISSION_DENIED');
    expect(h.publisher.publish).not.toHaveBeenCalled();
  });

  test('permission mask replaces previous bits; admin may grant only own non-admin bits', async () => {
    const room = await h.room(owner);
    const target = await h.user();
    await h.join(room, member);
    await h.join(room, target);
    await h.permissions(room, owner, member, 163);
    expectError(await h.call('put', `/api/chatrooms/${room.id}/members/${target.id}/permissions`, member, { permissionBits: 128 }), 403, 'PERMISSION_DENIED');
    expectError(await h.call('put', `/api/chatrooms/${room.id}/members/${target.id}/permissions`, member, { permissionBits: 16 }), 403, 'PERMISSION_DENIED');
    expectMembershipDTO(await h.permissions(room, member, target, 32), room, target, { permissionBits: 32 });
    expectMembershipDTO(await h.permissions(room, owner, target, 0), room, target, { permissionBits: 0 });
    expectMembershipDTO(await h.permissions(room, owner, target, 255), room, target, { permissionBits: 255 });
  });

  test.each([-1, 256, 1.5, '3', null])('rejects invalid permission mask %j', async permissionBits => {
    const room = await h.room(owner);
    await h.join(room, member);
    expectError(await h.call('put', `/api/chatrooms/${room.id}/members/${member.id}/permissions`, owner, { permissionBits }), 400, 'VALIDATION_ERROR');
  });

  test('owner transfer is owner-only, promotes/unmutes target and demotes old owner atomically', async () => {
    const room = await h.room(owner, { isPublic: false, inviteCode: 'TransferCode' });
    await h.join(room, member);
    await moderate(room, owner, member, 'mute');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/transfer-ownership`, member, { newOwnerId: owner.id }), 403, 'PERMISSION_DENIED');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/transfer-ownership`, owner, { newOwnerId: owner.id }), 400, 'VALIDATION_ERROR');
    const transfer = await h.call('post', `/api/chatrooms/${room.id}/transfer-ownership`, owner, { newOwnerId: member.id });
    expect(transfer.status).toBe(200);
    expect(transfer.body.data).toMatchObject({ ownerId: member.id, inviteCode: null });
    expect(await membership(room, owner)).toMatchObject({ permissionBits: 3, statusBits: 0, isInRoom: true });
    expect(await membership(room, member)).toMatchObject({ permissionBits: 255, statusBits: 0, isInRoom: true });
    expect(h.publisher.publish.mock.calls.at(-1)[0]).toMatchObject({ type: 'OWNER_TRANSFERRED', payload: { roomId: room.id, oldOwnerId: owner.id, newOwnerId: member.id } });
    expectError(await h.call('delete', `/api/chatrooms/${room.id}`, owner), 403, 'PERMISSION_DENIED');
    expect((await h.call('post', `/api/chatrooms/${room.id}/leave`, owner, {})).status).toBe(200);
  });

  test('owner transfer rejects inactive/banned targets and rolls back when second membership update fails', async () => {
    const room = await h.room(owner);
    expectError(await h.call('post', `/api/chatrooms/${room.id}/transfer-ownership`, owner, { newOwnerId: member.id }), 404, 'MEMBER_NOT_FOUND');
    await moderate(room, owner, member, 'ban');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/transfer-ownership`, owner, { newOwnerId: member.id }), 404, 'MEMBER_NOT_FOUND');
    await moderate(room, owner, member, 'unban');
    await h.join(room, member);
    h.publisher.publish.mockClear();
    await database.prisma.$executeRawUnsafe(`CREATE FUNCTION phase2_fail_transfer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.permission_bits = 3 AND OLD.permission_bits = 255 THEN RAISE EXCEPTION 'fixture demotion failure'; END IF; RETURN NEW; END $$`);
    await database.prisma.$executeRawUnsafe('CREATE TRIGGER phase2_fail_transfer BEFORE UPDATE ON room_memberships FOR EACH ROW EXECUTE FUNCTION phase2_fail_transfer()');
    try {
      expectError(await h.call('post', `/api/chatrooms/${room.id}/transfer-ownership`, owner, { newOwnerId: member.id }), 500, 'INTERNAL_ERROR');
      expect((await database.prisma.chatRoom.findUnique({ where: { id: room.id } })).ownerId).toBe(owner.id);
      expect((await membership(room, owner)).permissionBits).toBe(255);
      expect((await membership(room, member)).permissionBits).toBe(3);
      expect(h.publisher.publish).not.toHaveBeenCalled();
    } finally {
      await database.prisma.$executeRawUnsafe('DROP TRIGGER phase2_fail_transfer ON room_memberships');
      await database.prisma.$executeRawUnsafe('DROP FUNCTION phase2_fail_transfer()');
    }
  });

  test('delete snapshots active recipients and cleanup before cascade, then publishes only after commit', async () => {
    const room = await h.room(owner);
    await h.join(room, member);
    const banned = await h.user();
    await moderate(room, owner, banned, 'ban');
    const messageId = randomUUID();
    const assetId = randomUUID();
    const attachmentUrl = `/api/assets/${assetId}`;
    await database.prisma.attachmentAsset.create({ data: { id: assetId, filePath: 'fixture/attachment', originalName: 'fixture.txt', size: 1n } });
    await database.prisma.chatMessage.create({ data: { id: messageId, senderId: owner.id, roomId: room.id, sentAt: BigInt(INITIAL_TIME), content: '', attachments: { create: { attachmentOrder: 0, attachmentUrl } } } });
    await h.permissions(room, owner, member, 255);
    expectError(await h.call('delete', `/api/chatrooms/${room.id}`, member), 403, 'PERMISSION_DENIED');
    h.publisher.publish.mockClear();
    const observed = [];
    h.publisher.publish.mockImplementation(async event => {
      observed.push({ event, room: await database.prisma.chatRoom.findUnique({ where: { id: room.id } }) });
    });
    h.cleanup.deleteRoom.mockImplementation(async descriptor => {
      observed.push({ descriptor, messages: await database.prisma.chatMessage.count({ where: { roomId: room.id } }) });
    });
    expect((await h.call('delete', `/api/chatrooms/${room.id}`, owner)).body).toEqual({ data: {} });
    expect(await database.prisma.roomMembership.count({ where: { roomId: room.id } })).toBe(0);
    expect(await database.prisma.chatMessageAttachment.count({ where: { messageId } })).toBe(0);
    const event = observed.find(item => item.event);
    expect(event.room).toBeNull();
    expect(event.event).toMatchObject({ type: 'ROOM_DELETED', payload: { roomId: room.id }, audience: { kind: 'users' } });
    expect([...event.event.audience.userIds].sort()).toEqual([owner.id, member.id].sort());
    expect(observed.find(item => item.descriptor)).toMatchObject({ messages: 0, descriptor: { roomId: room.id, avatarPath: null, attachmentUrls: [attachmentUrl], assets: [{ id: assetId, filePath: 'fixture/attachment' }] } });
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, member, {}), 404, 'ROOM_NOT_FOUND');
  });

  test('post-commit publisher and cleanup failures preserve success and use safe logs', async () => {
    const room = await h.room(owner);
    h.publisher.publish.mockRejectedValue(new Error(`secret ${member.sessionId}`));
    expect((await h.call('post', `/api/chatrooms/${room.id}/join`, member, {})).status).toBe(200);
    expect(await membership(room, member)).not.toBeNull();
    h.cleanup.deleteRoom.mockRejectedValue(new Error(`secret ${owner.sessionId}`));
    expect((await h.call('delete', `/api/chatrooms/${room.id}`, owner)).status).toBe(200);
    expect(await database.prisma.chatRoom.findUnique({ where: { id: room.id } })).toBeNull();
    expect(h.logger.error).toHaveBeenCalled();
  });

  test('session missing/invalid/revoked/expired rejects mutations and supplied invalid auth never becomes guest', async () => {
    const room = await h.room(owner);
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, null, {}), 401, 'SESSION_REQUIRED');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, { sessionId: 'bad-token' }, {}), 401, 'SESSION_INVALID');
    for (const url of ['/api/chatrooms/listing', `/api/chatrooms/${room.id}/overview`]) {
      expectError(await h.call('get', url, { sessionId: randomUUID() }), 401, 'SESSION_INVALID');
    }
    await database.prisma.session.delete({ where: { id: member.sessionId } });
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, member, {}), 401, 'SESSION_INVALID');
    const expired = await h.user();
    h.setTime(INITIAL_TIME + 86_400_000);
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, expired, {}), 401, 'SESSION_EXPIRED');
    expect(await membership(room, expired)).toBeNull();
  });

  test('route, action, field and UUID validation use stable errors', async () => {
    const room = await h.room(owner);
    expectError(await h.call('get', '/api/chatrooms/invalid/overview'), 400, 'VALIDATION_ERROR');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/members/${member.id}/explode`, owner, {}), 400, 'INVALID_ACTION');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/members/bad/ban`, owner, {}), 400, 'VALIDATION_ERROR');
    expectError(await moderate(room, owner, { id: randomUUID() }, 'ban'), 404, 'USER_NOT_FOUND');
    expectError(await moderate(room, owner, member, 'kick'), 404, 'MEMBER_NOT_FOUND');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/leave`, owner, { silentLeave: 'true' }), 400, 'VALIDATION_ERROR');
    expectError(await moderate(room, owner, member, 'ban', 'x'.repeat(513)), 400, 'VALIDATION_ERROR');
    expectError(await h.call('post', `/api/chatrooms/${room.id}/join`, member, { permissionBits: 255 }), 400, 'VALIDATION_ERROR');
    expectError(await h.call('post', `/api/chatrooms/invite/validcode/join`, member, { unexpected: true }), 400, 'VALIDATION_ERROR');
  });
});
