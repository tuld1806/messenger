const path = require('node:path');

function configurationError(name) {
  return new Error(`Invalid or missing configuration: ${name}`);
}

function integer(env, name, fallback, max) {
  const raw = env[name] === undefined ? String(fallback) : env[name];
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) throw configurationError(name);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > max) throw configurationError(name);
  return value;
}

function validateDatabaseUrl(value, name = 'DATABASE_URL') {
  try {
    const url = new URL(value);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname || url.pathname.length <= 1 || url.hash) throw configurationError(name);
  } catch {
    throw configurationError(name);
  }
  return value;
}

function loadConfig(env = process.env) {
  const nodeEnv = env.NODE_ENV === undefined ? 'development' : env.NODE_ENV;
  if (!['development', 'test', 'production'].includes(nodeEnv)) throw configurationError('NODE_ENV');
  const databaseUrl = validateDatabaseUrl(env.DATABASE_URL);
  const port = integer(env, 'PORT', 3000, 65535);
  const sessionTtlSeconds = integer(env, 'SESSION_TTL_SECONDS', 86400, 31536000);
  const root = env.UPLOAD_ROOT === undefined ? './storage' : env.UPLOAD_ROOT;
  if (typeof root !== 'string' || !root.trim() || root.includes('\0')) throw configurationError('UPLOAD_ROOT');
  const origins = env.CORS_ORIGINS === undefined ? '' : env.CORS_ORIGINS;
  if (typeof origins !== 'string') throw configurationError('CORS_ORIGINS');
  const corsOrigins = origins ? origins.split(',').map((origin) => origin.trim()) : [];
  for (const origin of corsOrigins) {
    try {
      const url = new URL(origin);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) throw configurationError('CORS_ORIGINS');
    } catch {
      throw configurationError('CORS_ORIGINS');
    }
  }
  return Object.freeze({nodeEnv, port, databaseUrl, sessionTtlSeconds, uploadRoot: path.resolve(root), corsOrigins: Object.freeze([...new Set(corsOrigins)])});
}

module.exports = {loadConfig, validateDatabaseUrl};
