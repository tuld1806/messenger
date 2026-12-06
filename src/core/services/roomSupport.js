const { randomBytes } = require('node:crypto');
const AppError = require('../errors/AppError');
const { PRESENCE, ROOM_PERMISSIONS } = require('../constants');
const { toSafeNumber, toUserDTO, toRoomDTO, toMembershipDTO } = require('../dto');
const { validateSessionId } = require('../validation');
const { can } = require('../roomPolicy');
const { publishRoomEffects } = require('../roomEvents');
const RoomRepository = require('../repositories/RoomRepository');
const RoomMembershipRepository = require('../repositories/RoomMembershipRepository');
const createServiceSupport = require('./serviceSupport');

function inviteConstraint(error) {
  if (error.code !== 'P2002') return false;
  const pending = [error];
  const seen = new Set();
  let described = false;
  let matches = false;
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    if (typeof value.modelName === 'string' && value.modelName !== 'ChatRoom') return false;
    for (const key of ['target', 'fields', 'index']) {
      const field = value[key];
      if (typeof field === 'string' || Array.isArray(field)) {
        described = true;
        const parts = Array.isArray(field) ? field : [field];
        if (parts.length === 1 && ['invite_code', 'inviteCode', 'chat_rooms_invite_code_key'].includes(parts[0])) matches = true;
      }
    }
    if (typeof value.constraint === 'string') {
      described = true;
      if (value.constraint === 'chat_rooms_invite_code_key') matches = true;
    }
    for (const key of ['meta', 'cause', 'driverAdapterError', 'constraint']) {
      if (value[key] && typeof value[key] === 'object') pending.push(value[key]);
    }
  }
  // Older adapters may omit constraint metadata. Only that case needs a lookup.
  return described ? matches : null;
}

function createRoomSupport(options) {
  const base = createServiceSupport(options);
  const roomRepository = options.roomRepository || (options.prisma && new RoomRepository(options.prisma));
  const membershipRepository = options.membershipRepository || (options.prisma && new RoomMembershipRepository(options.prisma));
  if (!roomRepository || !membershipRepository) throw new TypeError('Room services require room and membership repositories.');
  const effects = {
    publisher: options.publisher || { publish: async () => {} },
    cleanup: options.cleanup || { deleteRoom: async () => {} },
    logger: options.logger || console,
  };

  function roomDTO(room, membership) {
    return toRoomDTO(room, {
      memberCount: room._count?.memberships ?? 0,
      canManage: Boolean(membership?.isInRoom && can(membership.permissionBits, ROOM_PERMISSIONS.MANAGE_ROOM)),
    });
  }

  function memberDTO(membership) {
    return toMembershipDTO(membership, toUserDTO(membership.user, {
      hasActiveSession: membership.user.sessions.length > 0,
    }));
  }

  function read(sessionId, callback) {
    if (sessionId === null || sessionId === undefined) {
      return base.transactions(client => callback({ user: null, now: base.now(), client }));
    }
    return base.withLockedSession(sessionId, callback);
  }

  async function finish(result) {
    if (result.sessionError) {
      if (result.sessionError === 'expired') {
        await base.disconnectSafely(result.sessionId, 'expired');
        await base.publishUser(result.user);
      }
      throw new AppError(result.sessionError === 'expired' ? 'SESSION_EXPIRED' : 'SESSION_INVALID',
        result.sessionError === 'expired' ? 'The session has expired.' : 'The session is invalid.', 401);
    }
    await publishRoomEffects(effects, result);
    return result.value;
  }

  async function mutate(sessionId, roomId, callback) {
    const normalizedId = validateSessionId(sessionId);
    const snapshot = await base.sessionRepository.findById(normalizedId);
    if (!snapshot) throw new AppError('SESSION_INVALID', 'The session is invalid.', 401);
    const result = await base.transactions(async client => {
      // Every existing-room mutation takes this lock before permission checks or writes.
      const room = await roomRepository.lock(roomId, client);
      if (!room) throw new AppError('ROOM_NOT_FOUND', 'The room does not exist.', 404);
      // Logout also locks the user. Recheck after waiting on the room, so stale middleware
      // authentication cannot authorize a revoked or expired session.
      const user = await base.userRepository.lock(snapshot.userId, client);
      const session = await base.sessionRepository.findById(normalizedId, client);
      if (!user || !session || session.userId !== snapshot.userId) return { sessionError: 'invalid' };
      const now = base.now();
      if (toSafeNumber(session.expiresAt) <= now) {
        await base.sessionRepository.delete(normalizedId, client);
        if (await base.sessionRepository.countActiveForUser(user.id, now, client) === 0) {
          await base.userRepository.update(user.id, { presence: PRESENCE.OFFLINE }, client);
        }
        return { sessionError: 'expired', sessionId: normalizedId, user: await base.dto(user, now, client) };
      }
      const actorMembership = await membershipRepository.find(room.id, user.id, client);
      return callback({ room, user, actorMembership, now, client });
    });
    return finish(result);
  }

  async function inviteCommand(customCode, operation) {
    const generated = !customCode;
    const maximum = generated ? 3 : 1;
    for (let attempt = 0; attempt < maximum; attempt += 1) {
      const code = customCode || (options.createInviteCode || (() => randomBytes(12).toString('base64url')))();
      try { return await operation(code); } catch (error) {
        const constraint = inviteConstraint(error);
        const collision = error.code === 'INVITE_CODE_TAKEN'
          || constraint === true
          || (constraint === null && await roomRepository.findByInviteCode(code));
        if (!collision) throw error;
        if (attempt === maximum - 1) {
          throw new AppError('INVITE_CODE_TAKEN', 'The invite code is already in use.', 409);
        }
      }
    }
    throw new AppError('INTERNAL_ERROR', 'Invite creation did not complete.', 500);
  }

  return {
    ...base, roomRepository, membershipRepository, cleanup: effects.cleanup, roomDTO, memberDTO, read, mutate, finish, inviteCommand,
  };
}

module.exports = createRoomSupport;
