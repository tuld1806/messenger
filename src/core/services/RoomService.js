const AppError = require('../errors/AppError');
const { ROOM_PERMISSIONS, MEMBER_STATUS, ROOM_EVENTS } = require('../constants');
const { validateId } = require('../validation');
const {
  validateCreateRoom, validateUpdateRoom, validateJoinRoom, validateLeaveRoom,
  validateResetInvite, validateLimit, validateInviteCode,
} = require('../roomValidation');
const { toMembershipDTO } = require('../dto');
const { requireActiveMember, requirePermission, requireOwner, requireRoomRead } = require('../roomPolicy');
const { roomEvent, usersEvent } = require('../roomEvents');
const createRoomSupport = require('./roomSupport');

const inviteLink = code => code === null ? null : `/?invite=${encodeURIComponent(code)}`;

function requireNotBanned(membership) {
  if (membership && (membership.statusBits & MEMBER_STATUS.BANNED)) {
    throw new AppError('ROOM_BANNED', 'You are banned from this room.', 403);
  }
}

async function joinLocked(d, { room, user, actorMembership, now, client }, code, joinedAt) {
  requireNotBanned(actorMembership);
  if (!room.isPublic && (!room.inviteCode || room.inviteCode !== code)) {
    throw new AppError('ROOM_ACCESS_DENIED', 'A current invite code is required.', 403);
  }
  if (actorMembership?.isInRoom) throw new AppError('ALREADY_JOINED', 'You have already joined this room.', 409);
  const membership = actorMembership
    ? await d.membershipRepository.update(room.id, user.id, { isInRoom: true }, client)
    : await d.membershipRepository.create({
      roomId: room.id, userId: user.id, joinedAt: BigInt(joinedAt),
      permissionBits: ROOM_PERMISSIONS.DEFAULT_MEMBER, statusBits: MEMBER_STATUS.NONE, isInRoom: true,
    }, client);
  const userDTO = await d.dto(user, now, client);
  return {
    value: toMembershipDTO(membership, userDTO),
    events: [roomEvent(ROOM_EVENTS.MEMBER_JOINED, { roomId: room.id, user: userDTO }, room.id)],
  };
}

class RoomService {
  constructor(options) { this.dependencies = createRoomSupport(options); }

  async create(sessionId, input) {
    const data = validateCreateRoom(input);
    const d = this.dependencies;
    const id = d.createId();
    const createdAt = d.now();
    const create = code => d.withLockedSession(sessionId, async ({ user, client }) => {
      if (code && await d.roomRepository.findByInviteCode(code, client)) {
        throw new AppError('INVITE_CODE_TAKEN', 'The invite code is already in use.', 409);
      }
      await d.roomRepository.create({
        id, ownerId: user.id, name: data.name, motd: data.motd, isPublic: data.isPublic,
        avatarPath: null, createdAt: BigInt(createdAt), inviteCode: code,
      }, client);
      const owner = await d.membershipRepository.create({
        roomId: id, userId: user.id, joinedAt: BigInt(createdAt),
        permissionBits: ROOM_PERMISSIONS.ALL, statusBits: MEMBER_STATUS.NONE, isInRoom: true,
      }, client);
      const room = await d.roomRepository.findById(id, client);
      return { ...d.roomDTO(room, owner), inviteLink: inviteLink(code) };
    });
    return data.isPublic ? create(null) : d.inviteCommand(data.inviteCode, create);
  }

  listing(sessionId, query = {}) {
    const limit = validateLimit(query);
    const d = this.dependencies;
    return d.read(sessionId, async ({ client }) => {
      const rooms = await d.roomRepository.listPublic(limit, client);
      return rooms.map(room => d.roomDTO(room));
    });
  }

  mine(sessionId, query = {}) {
    const limit = validateLimit(query);
    const d = this.dependencies;
    return d.withLockedSession(sessionId, async ({ user, client }) => {
      const rooms = await d.roomRepository.listJoined(user.id, limit, client);
      return rooms.map(room => d.roomDTO(room, room.memberships[0]));
    });
  }

  overview(sessionId, rawRoomId) {
    const roomId = validateId(rawRoomId);
    const d = this.dependencies;
    return d.read(sessionId, async ({ user, now, client }) => {
      const room = await d.roomRepository.findById(roomId, client);
      if (!room) throw new AppError('ROOM_NOT_FOUND', 'The room does not exist.', 404);
      const membership = user && await d.membershipRepository.find(roomId, user.id, client);
      requireRoomRead(room, membership);
      const members = await d.membershipRepository.list(roomId, { now, limit: 50 }, client);
      return {
        ...d.roomDTO(room, membership), members: members.map(row => d.memberDTO(row).user),
        viewerMembership: membership?.isInRoom
          ? toMembershipDTO(membership, await d.dto(user, now, client)) : null,
      };
    });
  }

  previewInvite(sessionId, rawCode) {
    const code = validateInviteCode(rawCode);
    const d = this.dependencies;
    return d.read(sessionId, async ({ user, client }) => {
      const room = await d.roomRepository.findByInviteCode(code, client);
      if (!room || room.isPublic) throw new AppError('INVITE_NOT_FOUND', 'The invite does not exist.', 404);
      const membership = user && await d.membershipRepository.find(room.id, user.id, client);
      requireNotBanned(membership);
      return { ...d.roomDTO(room), members: [], viewerMembership: null };
    });
  }

  update(sessionId, rawRoomId, input) {
    const roomId = validateId(rawRoomId);
    const data = validateUpdateRoom(input);
    const d = this.dependencies;
    return d.mutate(sessionId, roomId, async ({ room, actorMembership, client }) => {
      requirePermission(actorMembership, ROOM_PERMISSIONS.MANAGE_ROOM);
      const updated = await d.roomRepository.update(room.id, data, client);
      return {
        value: d.roomDTO(updated, actorMembership),
        events: [roomEvent(ROOM_EVENTS.ROOM_UPDATED, d.roomDTO(updated), room.id)],
      };
    });
  }

  delete(sessionId, rawRoomId) {
    const roomId = validateId(rawRoomId);
    const d = this.dependencies;
    return d.mutate(sessionId, roomId, async ({ room, user, actorMembership, client }) => {
      requireActiveMember(actorMembership);
      requireOwner(room, user.id);
      const userIds = await d.membershipRepository.activeUserIds(room.id, client);
      const cleanupDescriptor = await d.roomRepository.snapshotCleanup(room, client);
      await d.roomRepository.delete(room.id, client);
      if (d.cleanup.removeUrls) {
        cleanupDescriptor.files = await d.cleanup.removeUrls([cleanupDescriptor.avatarPath, ...cleanupDescriptor.attachmentUrls], client);
      }
      return {
        value: {}, cleanupDescriptor,
        events: [usersEvent(ROOM_EVENTS.ROOM_DELETED, { roomId: room.id }, userIds)],
      };
    });
  }

  join(sessionId, rawRoomId, input = {}) {
    const roomId = validateId(rawRoomId);
    const { inviteCode } = validateJoinRoom(input);
    const d = this.dependencies;
    const joinedAt = d.now();
    return d.mutate(sessionId, roomId, context => joinLocked(d, context, inviteCode, joinedAt));
  }

  async joinByInvite(sessionId, rawCode) {
    const code = validateInviteCode(rawCode);
    const d = this.dependencies;
    const joinedAt = d.now();
    const snapshot = await d.roomRepository.findByInviteCode(code);
    if (!snapshot) throw new AppError('INVITE_NOT_FOUND', 'The invite does not exist.', 404);
    return d.mutate(sessionId, snapshot.id, context => {
      if (context.room.isPublic || context.room.inviteCode !== code) {
        throw new AppError('INVITE_NOT_FOUND', 'The invite does not exist.', 404);
      }
      return joinLocked(d, context, code, joinedAt);
    });
  }

  leave(sessionId, rawRoomId, input = {}) {
    const roomId = validateId(rawRoomId);
    const { silentLeave, reason } = validateLeaveRoom(input);
    const d = this.dependencies;
    return d.mutate(sessionId, roomId, async ({ room, user, actorMembership, now, client }) => {
      requireActiveMember(actorMembership);
      if (room.ownerId === user.id) throw new AppError('OWNER_CANNOT_LEAVE', 'Transfer ownership before leaving.', 403);
      const userDTO = await d.dto(user, now, client);
      await d.membershipRepository.delete(room.id, user.id, client);
      const payload = { roomId: room.id, user: userDTO, reason: silentLeave ? null : reason };
      return {
        value: {}, events: [silentLeave
          ? usersEvent(ROOM_EVENTS.MEMBER_LEFT, payload, [user.id])
          : roomEvent(ROOM_EVENTS.MEMBER_LEFT, payload, room.id, [user.id])],
      };
    });
  }

  resetInvite(sessionId, rawRoomId, input = {}) {
    const roomId = validateId(rawRoomId);
    const { inviteCode } = validateResetInvite(input);
    const d = this.dependencies;
    return d.inviteCommand(inviteCode, code => d.mutate(sessionId, roomId, async ({ room, actorMembership, client }) => {
      requirePermission(actorMembership, ROOM_PERMISSIONS.MANAGE_ROOM);
      if (room.isPublic) throw new AppError('VALIDATION_ERROR', 'Public rooms do not use invite codes.', 400);
      if (await d.roomRepository.findByInviteCode(code, client)) {
        throw new AppError('INVITE_CODE_TAKEN', 'The invite code is already in use.', 409);
      }
      await d.roomRepository.update(room.id, { inviteCode: code }, client);
      return { value: { inviteCode: code, inviteLink: inviteLink(code) } };
    }));
  }
}

module.exports = RoomService;
