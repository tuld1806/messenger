const AppError = require('./errors/AppError');
const { PRESENCE } = require('./constants');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function invalid(message) {
  throw new AppError('VALIDATION_ERROR', message, 400);
}

function validateObject(input, allowed, required = []) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)
      || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    invalid('Body must be a JSON object.');
  }
  if (Object.keys(input).some(key => !allowed.includes(key))) invalid('Body contains unsupported fields.');
  if (required.some(key => !hasOwn(input, key))) invalid('Required fields are missing.');
}

function validateText(value, field, maximum, minimum = 0) {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')
      || Array.from(value).length > maximum) {
    invalid(`${field} must be valid text of at most ${maximum} characters, without NUL.`);
  }
  const normalized = value.trim();
  if (Array.from(normalized).length < minimum) invalid(`${field} must contain at least ${minimum} characters.`);
  return normalized;
}

function validateUsername(value) {
  const username = validateText(value, 'username', 32, 3).toLowerCase();
  if (!/^[a-z0-9_.]{3,32}$/.test(username)) invalid('username has an invalid format.');
  return username;
}

function validatePassword(value) {
  if (typeof value !== 'string' || !value.isWellFormed()
      || Array.from(value).length < 6 || Buffer.byteLength(value, 'utf8') > 72) {
    invalid('password must contain at least 6 characters and at most 72 UTF-8 bytes.');
  }
  return value;
}

function validateRegister(input) {
  validateObject(input, ['username', 'password', 'displayName'], ['username', 'password']);
  const username = validateUsername(input.username);
  return {
    username,
    password: validatePassword(input.password),
    displayName: hasOwn(input, 'displayName') ? validateText(input.displayName, 'displayName', 64, 1) : username,
  };
}

function validateLogin(input) {
  validateObject(input, ['username', 'password'], ['username', 'password']);
  return { username: validateUsername(input.username), password: validatePassword(input.password) };
}

function validateProfile(input) {
  validateObject(input, ['displayName', 'presence', 'statusText']);
  if (Object.keys(input).length === 0) invalid('At least one profile field is required.');
  const result = {};
  if (hasOwn(input, 'displayName')) result.displayName = validateText(input.displayName, 'displayName', 64, 1);
  if (hasOwn(input, 'presence')) {
    if (!Object.values(PRESENCE).includes(input.presence)) invalid('presence is invalid.');
    result.presence = input.presence;
  }
  if (hasOwn(input, 'statusText')) {
    result.statusText = input.statusText === null ? null : validateText(input.statusText, 'statusText', 128) || null;
  }
  return result;
}

function validateId(id, field = 'id') {
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) invalid(`${field} must be a UUID.`);
  return id.toLowerCase();
}

function validateSessionId(sessionId) {
  if (sessionId === undefined || sessionId === null || sessionId === '') {
    throw new AppError('SESSION_REQUIRED', 'A session is required.', 401);
  }
  if (typeof sessionId !== 'string'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)) {
    throw new AppError('SESSION_INVALID', 'The session is invalid.', 401);
  }
  return sessionId.toLowerCase();
}

module.exports = { validateRegister, validateLogin, validateProfile, validateId, validateSessionId, validateObject, validateText };
