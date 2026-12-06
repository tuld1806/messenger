const AppError = require('./errors/AppError');
const { PRESENCE } = require('./constants');

function toSafeNumber(value) {
  if ((typeof value !== 'bigint' && typeof value !== 'number')
      || (typeof value === 'bigint' && (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)))) {
    throw new AppError('INTERNAL_ERROR', 'Stored numeric data cannot be represented safely.', 500);
  }
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) {
    throw new AppError('INTERNAL_ERROR', 'Stored numeric data cannot be represented safely.', 500);
  }
  return result;
}

function toUserDTO(user, { hasActiveSession = false } = {}) {
  const validAsset = typeof user.avatarPath === 'string'
    && /^\/api\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(user.avatarPath);
  return {
    id: user.id, username: user.username, displayName: user.displayName,
    avatarUrl: validAsset ? user.avatarPath : null,
    presence: hasActiveSession ? user.presence : PRESENCE.OFFLINE,
    statusText: user.statusText ?? null,
  };
}

function toRoomDTO(room, {memberCount = 0, canManage = false} = {}) {
  return {
    id: room.id, ownerId: room.ownerId, name: room.name, motd: room.motd,
    avatarUrl: typeof room.avatarPath === 'string' && /^\/api\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(room.avatarPath) ? room.avatarPath : null, createdAt: toSafeNumber(room.createdAt), isPublic: room.isPublic,
    inviteCode: !room.isPublic && canManage ? room.inviteCode : null,
    memberCount: toSafeNumber(memberCount),
  };
}

function toMembershipDTO(membership, userDTO) {
  return {
    roomId: membership.roomId, userId: membership.userId, joinedAt: toSafeNumber(membership.joinedAt),
    permissionBits: membership.permissionBits, statusBits: membership.statusBits,
    isInRoom: membership.isInRoom, user: userDTO,
  };
}

function toMessageDTO(message) {
  return {
    id: message.id, roomId: message.roomId, senderId: message.senderId,
    sender: toUserDTO(message.sender, { hasActiveSession: message.sender.sessions.length > 0 }),
    content: message.content, attachments: message.attachments.map(file => file.attachmentUrl),
    sentAt: toSafeNumber(message.sentAt),
  };
}

module.exports = { toSafeNumber, toUserDTO, toRoomDTO, toMembershipDTO, toMessageDTO };
