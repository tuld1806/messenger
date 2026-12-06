const {ROOM_PERMISSIONS: P, MEMBER_STATUS: S, MODERATION_ACTIONS} = require('../../src/core/constants');
const policy = require('../../src/core/roomPolicy');
const v = require('../../src/core/roomValidation');
const {toRoomDTO, toMembershipDTO, toUserDTO} = require('../../src/core/dto');

const room = {id: 'room', ownerId: 'owner', name: 'Room', motd: '', createdAt: 1000n, isPublic: false, inviteCode: 'secret', avatarPath: '/private/file'};
const member = (userId, permissionBits = P.DEFAULT_MEMBER, extra = {}) => ({roomId: room.id, userId, permissionBits, statusBits: S.NONE, isInRoom: true, joinedAt: 1000n, ...extra});
const fails = (callback, code) => { expect(callback).toThrow(expect.objectContaining({code})); };

describe('room permission policy', () => {
  test('retains the eight independent reference bits and default masks', () => {
    expect(Object.values(P).slice(0, 8)).toEqual([1, 2, 4, 8, 16, 32, 64, 128]);
    expect(P.ALL).toBe(255);
    expect(P.DEFAULT_MEMBER).toBe(3);
    expect(S).toEqual({NONE: 0, MUTED: 1, BANNED: 2});
    expect(MODERATION_ACTIONS).toEqual(['kick', 'ban', 'unban', 'mute', 'unmute']);
    expect(policy.can(3, 3)).toBe(true);
    expect(policy.can(1, 3)).toBe(false);
  });
  test('inactive and banned memberships cannot supply administrative permissions', () => {
    fails(() => policy.requirePermission(null, P.MANAGE_ROOM), 'ROOM_ACCESS_DENIED');
    fails(() => policy.requirePermission(member('user', P.ALL, {isInRoom: false}), P.MANAGE_ROOM), 'ROOM_ACCESS_DENIED');
    fails(() => policy.requirePermission(member('user', P.ALL, {isInRoom: false, statusBits: S.BANNED}), P.MANAGE_ROOM), 'ROOM_BANNED');
    fails(() => policy.requirePermission(member('user'), P.MANAGE_ROOM), 'PERMISSION_DENIED');
    expect(policy.requirePermission(member('user', P.MANAGE_ROOM), P.MANAGE_ROOM)).toMatchObject({userId: 'user'});
  });
  test('public reads accept guests; private reads need membership; authenticated ban is enforced', () => {
    expect(() => policy.requireRoomRead({...room, isPublic: true}, null)).not.toThrow();
    fails(() => policy.requireRoomRead(room, null), 'ROOM_ACCESS_DENIED');
    fails(() => policy.requireRoomRead({...room, isPublic: true}, member('user', 3, {statusBits: 2, isInRoom: false})), 'ROOM_BANNED');
    expect(() => policy.requireRoomRead(room, member('user', 0, {statusBits: S.MUTED}))).not.toThrow();
  });
  test('only ownerId grants ownership operations, independently of ALL', () => {
    expect(() => policy.requireOwner(room, 'owner')).not.toThrow();
    fails(() => policy.requireOwner(room, 'admin'), 'PERMISSION_DENIED');
  });
  test('target protection covers self, owner and administrators', () => {
    const admin = member('admin', P.ALL);
    fails(() => policy.requireTarget(room, admin, 'admin', admin), 'VALIDATION_ERROR');
    fails(() => policy.requireTarget(room, admin, 'owner', member('owner', P.ALL)), 'OWNER_PROTECTED');
    fails(() => policy.requireTarget(room, admin, 'other', member('other', P.GRANT_PERMISSIONS)), 'PERMISSION_DENIED');
    expect(() => policy.requireTarget(room, member('owner', P.ALL), 'other', member('other', P.ALL))).not.toThrow();
  });
  test('non-owner admin may grant only owned bits and cannot grant admin', () => {
    const actor = member('admin', P.GRANT_PERMISSIONS | P.KICK_MEMBERS | P.SEND_MESSAGES);
    const target = member('target');
    expect(() => policy.requireGrant(room, actor, target, P.KICK_MEMBERS | P.SEND_MESSAGES)).not.toThrow();
    fails(() => policy.requireGrant(room, actor, target, P.GRANT_PERMISSIONS), 'PERMISSION_DENIED');
    fails(() => policy.requireGrant(room, actor, target, P.BAN_MEMBERS), 'PERMISSION_DENIED');
    expect(() => policy.requireGrant(room, member('owner', P.ALL), target, P.ALL)).not.toThrow();
    fails(() => policy.requireGrant(room, member('owner', P.ALL), {...target, isInRoom: false}, 1), 'MEMBER_NOT_FOUND');
    fails(() => policy.requireGrant(room, member('owner', P.ALL), target, 256), 'VALIDATION_ERROR');
  });
});

describe('room input validation', () => {
  test('normalizes only supported fields and preserves boolean defaults', () => {
    expect(v.validateCreateRoom({name: '  room  '})).toEqual({name: 'room', motd: '', isPublic: true, inviteCode: null});
    expect(v.validateCreateRoom({name: 'room', isPublic: false, inviteCode: ' Case_Code '})).toMatchObject({inviteCode: 'Case_Code'});
    expect(v.validateUpdateRoom({motd: ' '})).toEqual({motd: ''});
    expect(v.validateLeaveRoom({silentLeave: true, reason: 'private'})).toEqual({silentLeave: true, reason: null});
    expect(v.validateModeration({reason: ' '})).toEqual({reason: null});
  });
  test('counts code points on raw input and rejects invalid database text', () => {
    expect(v.validateCreateRoom({name: '😀'.repeat(64), motd: '😀'.repeat(512)}).name).toHaveLength(128);
    for (const name of ['😀'.repeat(65), 'x'.repeat(64) + ' ', '', '  ', '\0room', '\ud800']) {
      fails(() => v.validateCreateRoom({name}), 'VALIDATION_ERROR');
    }
    fails(() => v.validateUpdateRoom({motd: 'x'.repeat(512) + ' '}), 'VALIDATION_ERROR');
    fails(() => v.validateModeration({reason: 'x'.repeat(513)}), 'VALIDATION_ERROR');
    fails(() => v.validateLeaveRoom({silentLeave: true, reason: '\0'}), 'VALIDATION_ERROR');
  });
  test.each([
    {name: 'room', isPublic: 'false'}, {name: 'room', isPublic: null},
    {name: 'room', inviteCode: 'code'}, {name: 'room', ownerId: 'other'},
    {name: 'room', motd: null}, {name: 'room', inviteCode: null},
  ])('rejects malformed create %j', input => fails(() => v.validateCreateRoom(input), 'VALIDATION_ERROR'));
  test('rejects unsupported patch fields and null/non-object inputs', () => {
    for (const input of [{}, {isPublic: false}, {permissionBits: 255}, {avatarUrl: 'x'}, null, [], 'room']) {
      fails(() => v.validateUpdateRoom(input), 'VALIDATION_ERROR');
    }
    fails(() => v.validateLeaveRoom({silentLeave: 'false'}), 'VALIDATION_ERROR');
    fails(() => v.validateJoinRoom({inviteCode: null}), 'VALIDATION_ERROR');
  });
  test('invite validation enforces ASCII case-sensitive length before trim', () => {
    expect(v.validateInviteCode('  Ab_c-12  ')).toBe('Ab_c-12');
    expect(v.validateResetInvite({inviteCode: '  '})).toEqual({inviteCode: null});
    expect(v.validateJoinRoom()).toEqual({inviteCode: null});
    for (const code of ['abc', 'a'.repeat(33), 'a'.repeat(32) + ' ', 'café', 'code?', '', null]) {
      fails(() => v.validateInviteCode(code), 'VALIDATION_ERROR');
    }
  });
  test.each([-1, 256, 1.5, '3', null, true])('rejects permission mask %j', permissionBits => fails(() => v.validatePermissions({permissionBits}), 'VALIDATION_ERROR'));
  test('accepts both mask boundaries, valid transfer UUIDs and known actions', () => {
    expect(v.validatePermissions({permissionBits: 0})).toEqual({permissionBits: 0});
    expect(v.validatePermissions({permissionBits: 255})).toEqual({permissionBits: 255});
    const id = 'E1176C5A-9C2B-4717-B762-7C1C4CDF9001';
    expect(v.validateTransfer({newOwnerId: id})).toEqual({newOwnerId: id.toLowerCase()});
    fails(() => v.validateTransfer({newOwnerId: '1'}), 'VALIDATION_ERROR');
    expect(v.validateAction('ban')).toBe('ban');
    fails(() => v.validateAction('delete'), 'INVALID_ACTION');
  });
  test('limits use strict integer ranges and reject duplicate/unknown query keys', () => {
    expect(v.validateLimit()).toBe(50);
    expect(v.validateLimit({limit: '1'})).toBe(1);
    expect(v.validateLimit({limit: '100'})).toBe(100);
    for (const limit of ['0', '-1', '101', '1.5', '1x', ['1', '2'], '', ' 1', true]) {
      fails(() => v.validateLimit({limit}), 'VALIDATION_ERROR');
    }
    fails(() => v.validateLimit({offset: '1'}), 'VALIDATION_ERROR');
  });
});

describe('room DTO privacy', () => {
  test('room serializer whitelists fields and masks invite by audience', () => {
    const row = {...room, memberships: [{userId: 'hidden'}], passwordHash: 'hidden'};
    const dto = toRoomDTO(row, {memberCount: 5});
    expect(dto).toEqual({id: 'room', ownerId: 'owner', name: 'Room', motd: '', createdAt: 1000, isPublic: false, inviteCode: null, avatarUrl: null, memberCount: 5});
    expect(toRoomDTO(row, {canManage: true}).inviteCode).toBe('secret');
    expect(toRoomDTO({...row, isPublic: true}, {canManage: true}).inviteCode).toBeNull();
    fails(() => toRoomDTO({...row, createdAt: BigInt(Number.MAX_SAFE_INTEGER) + 1n}), 'INTERNAL_ERROR');
    fails(() => toRoomDTO(row, {memberCount: -1}), 'INTERNAL_ERROR');
  });
  test('membership serializer receives a safe user DTO, converts time and omits relations', () => {
    const user = toUserDTO({id: 'user', username: 'user', displayName: 'User', presence: 'ONLINE', passwordHash: 'hidden'});
    const dto = toMembershipDTO({...member('user'), private: 'hidden', session: 'hidden'}, user);
    expect(Object.keys(dto)).toEqual(['roomId', 'userId', 'joinedAt', 'permissionBits', 'statusBits', 'isInRoom', 'user']);
    expect(dto.joinedAt).toBe(1000);
    expect(dto.user.presence).toBe('OFFLINE');
    expect(JSON.stringify(dto)).not.toContain('hidden');
  });
});
