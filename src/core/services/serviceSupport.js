const { randomUUID } = require('crypto');
const AppError = require('../errors/AppError');
const { PRESENCE, SESSION_TTL_SECONDS } = require('../constants');
const { toSafeNumber, toUserDTO } = require('../dto');
const { validateSessionId } = require('../validation');
const { createTransactionRunner } = require('../transactions');
const UserRepository = require('../repositories/UserRepository');
const SessionRepository = require('../repositories/SessionRepository');

function createServiceSupport(options) {
  const {
    prisma, clock = Date.now, createId = randomUUID, sessionTtlSeconds = SESSION_TTL_SECONDS,
    disconnectSession = async () => {}, logger = console,
  } = options;
  const transactions = options.transactions || (prisma && createTransactionRunner(prisma));
  const userRepository = options.userRepository || (prisma && new UserRepository(prisma));
  const sessionRepository = options.sessionRepository || (prisma && new SessionRepository(prisma));
  if (typeof transactions !== 'function' || !userRepository || !sessionRepository) {
    throw new TypeError('Services require transactions, userRepository and sessionRepository.');
  }
  if (!Number.isSafeInteger(sessionTtlSeconds) || sessionTtlSeconds <= 0
      || !Number.isSafeInteger(sessionTtlSeconds * 1000)) {
    throw new TypeError('sessionTtlSeconds must be a positive safe integer.');
  }
  const now = () => toSafeNumber(clock());

  async function publishUser(user) {
    if (!options.publisher) return;
    try {
      await options.publisher.publish({type: 'USER_UPDATED', payload: user, audience: {kind: 'userPeers', userId: user.id}});
    } catch {
      try { logger.error?.({code: 'USER_PUBLISH_FAILED', userId: user.id}); } catch { /* committed */ }
    }
  }

  async function disconnectSafely(sessionId, reason) {
    try { await disconnectSession(sessionId, reason); } catch {
      try { logger.error?.({ code: 'SESSION_HOOK_FAILED', reason }); }
      catch { /* Logging must not turn a committed mutation into an error. */ }
    }
  }

  async function dto(user, currentTime, client) {
    const active = await sessionRepository.countActiveForUser(user.id, currentTime, client);
    return toUserDTO(user, { hasActiveSession: active > 0 });
  }

  async function withLockedSession(rawSessionId, callback) {
    const sessionId = validateSessionId(rawSessionId);
    const snapshot = await sessionRepository.findById(sessionId);
    if (!snapshot) throw new AppError('SESSION_INVALID', 'The session is invalid.', 401);
    const result = await transactions(async client => {
      const user = await userRepository.lock(snapshot.userId, client);
      const session = await sessionRepository.findById(sessionId, client);
      if (!session || !user) return { invalid: true };
      const currentTime = now();
      if (toSafeNumber(session.expiresAt) <= currentTime) {
        await sessionRepository.delete(sessionId, client);
        if (await sessionRepository.countActiveForUser(user.id, currentTime, client) === 0) {
          await userRepository.update(user.id, { presence: PRESENCE.OFFLINE }, client);
        }
        return { expired: true, user: await dto(user, currentTime, client) };
      }
      return { value: await callback({ sessionId, session, user, now: currentTime, client }) };
    });
    if (result.invalid) throw new AppError('SESSION_INVALID', 'The session is invalid.', 401);
    if (result.expired) {
      await disconnectSafely(sessionId, 'expired');
      await publishUser(result.user);
      throw new AppError('SESSION_EXPIRED', 'The session has expired.', 401);
    }
    return result.value;
  }

  async function authenticate(rawSessionId) {
    const sessionId = validateSessionId(rawSessionId);
    const session = await sessionRepository.findById(sessionId);
    if (!session) throw new AppError('SESSION_INVALID', 'The session is invalid.', 401);
    if (toSafeNumber(session.expiresAt) <= now()) {
      return withLockedSession(sessionId, ({ session: current }) => ({
        sessionId, userId: current.userId, expiresAt: toSafeNumber(current.expiresAt),
      }));
    }
    return { sessionId, userId: session.userId, expiresAt: toSafeNumber(session.expiresAt) };
  }

  return {
    transactions, userRepository, sessionRepository, now, createId, sessionTtlSeconds,
    disconnectSafely, dto, withLockedSession, authenticate, publishUser,
  };
}

module.exports = createServiceSupport;
