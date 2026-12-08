const AppError = require('../../../src/core/errors/AppError');
const {
  validateId,
  validateObject
} = require('../../../src/core/validation');
const fail = message => {
  throw new AppError('INVALID_ATTACHMENT', message, 400);
};
function validateIssue(input) {
  validateObject(input, ['roomId', 'files'], ['roomId', 'files']);
  const roomId = validateId(input.roomId, 'roomId');
  if (!Array.isArray(input.files) || input.files.length < 1 || input.files.length > 5) fail('A batch must contain1..5 files.');
  const files = input.files.map(file => {
    validateObject(file, ['fileName', 'size', 'contentType'], ['fileName', 'size']);
    const name = file.fileName;
    if (typeof name !== 'string' || !name.isWellFormed() || !name.trim() || ['.', '..'].includes(name.trim()) || /[\x00-\x1f\x7f/\\]/.test(name) || [...name].length > 255) fail('Invalid file name.');
    if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > 5242880) fail('File size must be1..5242880 bytes.');
    if (file.contentType !== undefined && (typeof file.contentType !== 'string' || file.contentType.length > 255 || /[\r\n\0]/.test(file.contentType))) fail('Invalid content type.');
    return {
      fileName: name.trim(),
      size: file.size,
      contentType: file.contentType || 'application/octet-stream'
    };
  });
  return {
    roomId,
    files
  };
}
module.exports = {
  validateIssue,
  validateUploadId: id => validateId(id, 'uploadId')
};
