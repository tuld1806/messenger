const AppError = require('./errors/AppError');
const {ROOM_PERMISSIONS: P, MEMBER_STATUS: S} = require('./constants');

const can = (bits, required) => (bits & required) === required;

function requireActiveMember(membership) {
  if (membership && (membership.statusBits & S.BANNED)) throw new AppError('ROOM_BANNED', 'You are banned from this room.', 403);
  if (!membership?.isInRoom) throw new AppError('ROOM_ACCESS_DENIED', 'Active room membership is required.', 403);
  return membership;
}

function requirePermission(membership, required) {
  requireActiveMember(membership);
  if (!can(membership.permissionBits, required)) throw new AppError('PERMISSION_DENIED', 'You do not have permission for this action.', 403);
  return membership;
}

function requireOwner(room, actorId) {
  if (room.ownerId !== actorId) throw new AppError('PERMISSION_DENIED', 'Only the room owner can perform this action.', 403);
}

function requireRoomRead(room, membership) {
  if (membership && (membership.statusBits & S.BANNED)) throw new AppError('ROOM_BANNED', 'You are banned from this room.', 403);
  if (!room.isPublic) requireActiveMember(membership);
}

function requireTarget(room, actorMembership, targetId, targetMembership) {
  const actor = requireActiveMember(actorMembership);
  if (actor.userId === targetId) throw new AppError('VALIDATION_ERROR', 'You cannot target yourself.', 400);
  if (room.ownerId === targetId) throw new AppError('OWNER_PROTECTED', 'The room owner is protected.', 403);
  if (actor.userId !== room.ownerId && targetMembership && can(targetMembership.permissionBits, P.GRANT_PERMISSIONS)) {
    throw new AppError('PERMISSION_DENIED', 'You cannot manage another room administrator.', 403);
  }
}

function requireGrant(room, actorMembership, targetMembership, newBits) {
  const actor = requirePermission(actorMembership, P.GRANT_PERMISSIONS);
  if (!targetMembership?.isInRoom || (targetMembership.statusBits & S.BANNED)) {
    throw new AppError('MEMBER_NOT_FOUND', 'The active room member does not exist.', 404);
  }
  requireTarget(room, actor, targetMembership.userId, targetMembership);
  if (!Number.isInteger(newBits) || newBits < 0 || newBits > P.ALL) {
    throw new AppError('VALIDATION_ERROR', 'permissionBits must be an integer from 0 to 255.', 400);
  }
  if (actor.userId !== room.ownerId && (can(newBits, P.GRANT_PERMISSIONS) || (newBits & ~actor.permissionBits) !== 0)) {
    throw new AppError('PERMISSION_DENIED', 'You cannot grant these permissions.', 403);
  }
}

module.exports = {can, requireActiveMember, requirePermission, requireOwner, requireRoomRead, requireTarget, requireGrant};
