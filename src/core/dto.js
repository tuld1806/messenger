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

module.exports = { toSafeNumber, toUserDTO };
