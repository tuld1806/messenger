const AppError = require('./errors/AppError');
const { validateObject, validateText, validateId } = require('./validation');
const { validateLimit } = require('./roomValidation');
const { MESSAGE_LIMITS } = require('./constants');

const hasOwn = (input, key) => Object.prototype.hasOwnProperty.call(input, key);
const invalid = message => { throw new AppError('VALIDATION_ERROR', message, 400); };

function validateMessageQuery(query = {}, { search = false } = {}) {
  validateObject(query, search ? ['limit', 'beforeMessageId', 'q'] : ['limit', 'beforeMessageId'], search ? ['q'] : []);
  const limit = validateLimit(hasOwn(query, 'limit') ? { limit: query.limit } : {});
  const beforeMessageId = hasOwn(query, 'beforeMessageId') ? validateId(query.beforeMessageId, 'beforeMessageId') : null;
  const q = search ? validateText(query.q, 'q', MESSAGE_LIMITS.content, 1) : null;
  return { limit, beforeMessageId, q };
}

function validateSendMessage(input) {
  validateObject(input, ['content', 'uploadedFiles']);
  const content = hasOwn(input, 'content') ? validateText(input.content, 'content', MESSAGE_LIMITS.content) : '';
  const uploadedFiles = hasOwn(input, 'uploadedFiles') ? input.uploadedFiles : [];
  if (!Array.isArray(uploadedFiles) || uploadedFiles.length > MESSAGE_LIMITS.attachments) {
    invalid(`uploadedFiles must be an array of at most ${MESSAGE_LIMITS.attachments} files.`);
  }
  for (const file of uploadedFiles) {
    validateObject(file, ['attachment', 'fileName'], ['attachment']);
    if (typeof file.attachment !== 'string' || (hasOwn(file, 'fileName') && typeof file.fileName !== 'string')) {
      throw new AppError('INVALID_ATTACHMENT', 'Attachments must contain base64 text and an optional fileName.', 400);
    }
  }
  if (!content && uploadedFiles.length === 0) invalid('A message must contain text or an attachment.');
  return { content, uploadedFiles };
}

function validateEditMessage(input) {
  validateObject(input, ['content', 'keepAttachments']);
  const content = hasOwn(input, 'content') ? validateText(input.content, 'content', MESSAGE_LIMITS.content) : '';
  const keepAttachments = hasOwn(input, 'keepAttachments') ? input.keepAttachments : false;
  if (typeof keepAttachments !== 'boolean') invalid('keepAttachments must be a boolean.');
  return { content, keepAttachments };
}

module.exports = { validateMessageQuery, validateSendMessage, validateEditMessage };
