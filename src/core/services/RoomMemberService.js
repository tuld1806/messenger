const AppError = require('../errors/AppError');
const { ROOM_PERMISSIONS: P, MEMBER_STATUS: S, ROOM_EVENTS } = require('../constants');
const { validateId } = require('../validation');
const {
  validateAction, validateModeration, validatePermissions, validateTransfer,
} = require('../roomValidation');
const {
  can, requireActiveMember, requirePermission, requireOwner, requireTarget, requireGrant,
} = require('../roomPolicy');
const { roomEvent } = require('../roomEvents');
const createRoomSupport = require('./roomSupport');

const actionPermission = {
  kick: P.KICK_MEMBERS, ban: P.BAN_MEMBERS, unban: P.BAN_MEMBERS,
  mute: P.MUTE_MEMBERS, unmute: P.MUTE_MEMBERS,
};
const actionEvent = {
  kick: ROOM_EVENTS.MEMBER_KICKED, ban: ROOM_EVENTS.MEMBER_BANNED, unban: ROOM_EVENTS.MEMBER_UNBANNED,
  mute: ROOM_EVENTS.MEMBER_MUTED, unmute: ROOM_EVENTS.MEMBER_UNMUTED,
};

function requireTargetActive(membership) {
  if (!membership?.isInRoom || (membership.statusBits & S.BANNED)) {
    throw new AppError('MEMBER_NOT_FOUND', 'The active room member does not exist.', 404);
  }
}

class RoomMemberService {
  constructor(options) { this.dependencies = createRoomSupport(options); }

  list(sessionId, rawRoomId) {
    const roomId = validateId(rawRoomId);
    const d = this.dependencies;
    return d.withLockedSession(sessionId, async ({ user, now, client }) => {
      const room = await d.roomRepository.findById(roomId, client);
      if (!room) throw new AppError('ROOM_NOT_FOUND', 'The room does not exist.', 404);
      const actor = requireActiveMember(await d.membershipRepository.find(roomId, user.id, client));
      const rows = await d.membershipRepository.list(roomId, {
        now, includeBanned: can(actor.permissionBits, P.BAN_MEMBERS),
      }, client);
      return rows.map(row => d.memberDTO(row));
    });
  }

  moderate(sessionId, rawRoomId, rawTargetId, rawAction, input = {}) {
    const roomId = validateId(rawRoomId);
    const targetId = validateId(rawTargetId, 'userId');
    const action = validateAction(rawAction);
    const { reason } = validateModeration(input);
    const d = this.dependencies;
    const joinedAt = d.now();
    return d.mutate(sessionId, roomId, async ({ room, user, actorMembership, client }) => {
      requirePermission(actorMembership, actionPermission[action]);
      const target = await d.membershipRepository.find(room.id, targetId, client);
      requireTarget(room, actorMembership, targetId, target);
      let changed = true;
      switch (action) {
        case 'ban': {
          if (target && (target.statusBits & S.BANNED)) {
            throw new AppError('ALREADY_BANNED', 'The user is already banned.', 409);
          }
          if (target) {
            await d.membershipRepository.update(room.id, targetId, {
              statusBits: target.statusBits | S.BANNED, isInRoom: false,
            }, client);
          } else {
            if (!await d.userRepository.findById(targetId, client)) {
              throw new AppError('USER_NOT_FOUND', 'The user does not exist.', 404);
            }
            await d.membershipRepository.create({
              roomId: room.id, userId: targetId, joinedAt: BigInt(joinedAt),
              permissionBits: 0, statusBits: S.BANNED, isInRoom: false,
            }, client);
          }
          break;
        }
        case 'unban':
          if (!target || !(target.statusBits & S.BANNED)) {
            throw new AppError('NOT_BANNED', 'The user is not banned.', 409);
          }
          await d.membershipRepository.delete(room.id, targetId, client);
          break;
        case 'kick':
          requireTargetActive(target);
          await d.membershipRepository.delete(room.id, targetId, client);
          break;
        case 'mute':
        case 'unmute': {
          requireTargetActive(target);
          const statusBits = action === 'mute' ? target.statusBits | S.MUTED : target.statusBits & ~S.MUTED;
          changed = statusBits !== target.statusBits;
          if (changed) await d.membershipRepository.update(room.id, targetId, { statusBits }, client);
          break;
        }
      }
      return {
        value: {},
        events: changed ? [roomEvent(actionEvent[action], {
          roomId: room.id, userId: targetId, actorId: user.id, reason,
        }, room.id, [targetId])] : [],
      };
    });
  }

  setPermissions(sessionId, rawRoomId, rawTargetId, input) {
    const roomId = validateId(rawRoomId);
    const targetId = validateId(rawTargetId, 'userId');
    const { permissionBits } = validatePermissions(input);
    const d = this.dependencies;
    return d.mutate(sessionId, roomId, async ({ room, user, actorMembership, now, client }) => {
      requirePermission(actorMembership, P.GRANT_PERMISSIONS);
      const target = await d.membershipRepository.find(room.id, targetId, client);
      requireTarget(room, actorMembership, targetId, target);
      requireGrant(room, actorMembership, target, permissionBits);
      const changed = permissionBits !== target.permissionBits;
      if (changed) await d.membershipRepository.update(room.id, targetId, { permissionBits }, client);
      const membership = await d.membershipRepository.findWithUser(room.id, targetId, now, client);
      return {
        value: d.memberDTO(membership),
        events: changed ? [roomEvent(ROOM_EVENTS.MEMBER_PERMISSIONS_CHANGED, {
          roomId: room.id, userId: targetId, actorId: user.id, permissionBits,
        }, room.id, [targetId])] : [],
      };
    });
  }

  transferOwnership(sessionId, rawRoomId, input) {
    const roomId = validateId(rawRoomId);
    const { newOwnerId } = validateTransfer(input);
    const d = this.dependencies;
    return d.mutate(sessionId, roomId, async ({ room, user, actorMembership, client }) => {
      requireActiveMember(actorMembership);
      requireOwner(room, user.id);
      if (newOwnerId === user.id) throw new AppError('VALIDATION_ERROR', 'The new owner must be another member.', 400);
      const target = await d.membershipRepository.find(room.id, newOwnerId, client);
      requireTargetActive(target);
      const updated = await d.roomRepository.update(room.id, { ownerId: newOwnerId }, client);
      await d.membershipRepository.update(room.id, newOwnerId, {
        permissionBits: P.ALL, statusBits: S.NONE, isInRoom: true,
      }, client);
      const oldOwner = await d.membershipRepository.update(room.id, user.id, { permissionBits: P.DEFAULT_MEMBER }, client);
      return {
        value: d.roomDTO(updated, oldOwner),
        events: [roomEvent(ROOM_EVENTS.OWNER_TRANSFERRED, {
          roomId: room.id, oldOwnerId: user.id, newOwnerId,
        }, room.id)],
      };
    });
  }
}

module.exports = RoomMemberService;
