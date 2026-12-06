const AppError = require('./errors/AppError');
const {validateObject, validateText, validateId} = require('./validation');
const {ROOM_PERMISSIONS, MODERATION_ACTIONS} = require('./constants');
const hasOwn = (input, key) => Object.prototype.hasOwnProperty.call(input, key);
const invalid = message => { throw new AppError('VALIDATION_ERROR', message, 400); };

function validateInviteCode(value, {allowEmpty = false} = {}) {
  const code = validateText(value, 'inviteCode', 32);
  if (code === '' && allowEmpty) return null;
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(code)) invalid('inviteCode must contain 4 to 32 letters, digits, underscores or hyphens.');
  return code;
}

function optionalInvite(input) {
  return hasOwn(input, 'inviteCode') ? validateInviteCode(input.inviteCode, {allowEmpty: true}) : null;
}

function validateCreateRoom(input) {
  validateObject(input, ['name', 'motd', 'isPublic', 'inviteCode'], ['name']);
  const name = validateText(input.name, 'name', 64, 1);
  const motd = hasOwn(input, 'motd') ? validateText(input.motd, 'motd', 512) : '';
  const isPublic = hasOwn(input, 'isPublic') ? input.isPublic : true;
  if (typeof isPublic !== 'boolean') invalid('isPublic must be a boolean.');
  const inviteCode = optionalInvite(input);
  if (isPublic && inviteCode !== null) invalid('Public rooms do not use invite codes.');
  return {name, motd, isPublic, inviteCode};
}

function validateUpdateRoom(input) {
  validateObject(input, ['name', 'motd']);
  if (Object.keys(input).length === 0) invalid('At least one room field is required.');
  const result = {};
  if (hasOwn(input, 'name')) result.name = validateText(input.name, 'name', 64, 1);
  if (hasOwn(input, 'motd')) result.motd = validateText(input.motd, 'motd', 512);
  return result;
}

function validateJoinRoom(input = {}) {
  validateObject(input, ['inviteCode']);
  return {inviteCode: optionalInvite(input)};
}
const validateResetInvite = validateJoinRoom;

function validateModeration(input = {}) {
  validateObject(input, ['reason']);
  return {reason: hasOwn(input, 'reason') ? validateText(input.reason, 'reason', 512) || null : null};
}

function validateLeaveRoom(input = {}) {
  validateObject(input, ['silentLeave', 'reason']);
  const silentLeave = hasOwn(input, 'silentLeave') ? input.silentLeave : false;
  if (typeof silentLeave !== 'boolean') invalid('silentLeave must be a boolean.');
  const reason = hasOwn(input, 'reason') ? validateText(input.reason, 'reason', 512) || null : null;
  return {silentLeave, reason: silentLeave ? null : reason};
}

function validatePermissions(input) {
  validateObject(input, ['permissionBits'], ['permissionBits']);
  const {permissionBits} = input;
  if (!Number.isInteger(permissionBits) || permissionBits < 0 || permissionBits > ROOM_PERMISSIONS.ALL) {
    invalid('permissionBits must be an integer from 0 to 255.');
  }
  return {permissionBits};
}

function validateTransfer(input) {
  validateObject(input, ['newOwnerId'], ['newOwnerId']);
  return {newOwnerId: validateId(input.newOwnerId, 'newOwnerId')};
}

function validateLimit(query = {}) {
  validateObject(query, ['limit']);
  if (!hasOwn(query, 'limit')) return 50;
  const raw = query.limit;
  if ((typeof raw !== 'string' || !/^[1-9][0-9]*$/.test(raw)) && !Number.isInteger(raw)) {
    invalid('limit must be an integer from 1 to 100.');
  }
  const limit = Number(raw);
  if (limit < 1 || limit > 100) invalid('limit must be an integer from 1 to 100.');
  return limit;
}

function validateAction(action) {
  if (!MODERATION_ACTIONS.includes(action)) throw new AppError('INVALID_ACTION', 'Invalid moderation action.', 400);
  return action;
}

module.exports = {
  validateCreateRoom, validateUpdateRoom, validateJoinRoom, validateLeaveRoom, validateResetInvite,
  validateModeration, validatePermissions, validateTransfer, validateLimit, validateInviteCode, validateAction,
};
