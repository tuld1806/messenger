const { Router } = require('express');
const Busboy = require('busboy');
const AppError = require('../../core/errors/AppError');
const { validateObject } = require('../../core/validation');
const { MESSAGE_LIMITS } = require('../../core/constants');

const MAX_BYTES = MESSAGE_LIMITS.fileBytes;
const invalid = () => new AppError('INVALID_ATTACHMENT', 'Expected exactly one avatar file.', 400);
const tooLarge = () => new AppError('PAYLOAD_TOO_LARGE', 'Avatar exceeds 5 MiB.', 413);

async function readAvatar(req, res, next) {
  try {
    const contentType = req.get('content-type') || '';
    if (/^multipart\/form-data(?:;|$)/i.test(contentType)) {
      req.avatarUpload = await readMultipart(req);
    } else {
      if (req.body !== undefined) throw invalid();
      const fileName = req.get('x-file-name');
      if (typeof fileName !== 'string' || !fileName) throw invalid();
      req.avatarUpload = { bytes: await readRaw(req), fileName };
    }
    next();
  } catch (error) { next(error); }
}

function readRaw(req) {
  return new Promise((resolve, reject) => {
    let length = 0;
    const chunks = [];
    const data = chunk => {
      length += chunk.length;
      if (length > MAX_BYTES) {
        req.removeListener('data', data);
        req.resume();
        reject(tooLarge());
      } else chunks.push(chunk);
    };
    req.on('data', data);
    req.once('end', () => { if (length <= MAX_BYTES) resolve(Buffer.concat(chunks, length)); });
    req.once('error', reject);
    req.once('aborted', () => reject(invalid()));
  });
}

function readMultipart(req) {
  return new Promise((resolve, reject) => {
    let parser;
    try { parser = Busboy({ headers: req.headers, preservePath: true, defParamCharset: 'utf8', limits: { fileSize: MAX_BYTES + 1, files: 1, fields: 0, parts: 2, fieldNameSize: 100, headerPairs: 100 } }); }
    catch { reject(invalid()); return; }
    let upload;
    let failure;
    let total = 0;
    const fail = error => { failure ||= error; };
    const count = chunk => {
      total += chunk.length;
      if (total > MAX_BYTES + 64 * 1024) {
        fail(tooLarge());
        req.unpipe(parser);
        parser.destroy();
        req.removeListener('data', count);
        req.resume();
        reject(failure);
      }
    };
    req.on('data', count);
    req.once('aborted', () => { parser.destroy(); reject(invalid()); });
    req.once('error', error => { parser.destroy(); reject(error); });
    parser.on('file', (field, stream, info) => {
      if (field !== 'file' || upload) { fail(invalid()); stream.resume(); return; }
      const chunks = [];
      let size = 0;
      upload = { fileName: info.filename, bytes: null };
      stream.on('limit', () => fail(tooLarge()));
      stream.on('data', chunk => { size += chunk.length; if (size > MAX_BYTES) fail(tooLarge()); else chunks.push(chunk); });
      stream.on('end', () => { upload.bytes = Buffer.concat(chunks); });
      stream.on('error', error => fail(error));
    });
    parser.on('filesLimit', () => fail(invalid()));
    parser.on('fieldsLimit', () => fail(invalid()));
    parser.on('partsLimit', () => fail(invalid()));
    parser.on('error', () => { fail(invalid()); });
    parser.on('close', () => {
      req.removeListener('data', count);
      if (failure) reject(failure);
      else if (!upload?.bytes) reject(invalid());
      else resolve(upload);
    });
    req.pipe(parser);
  });
}

function noBody(req, res, next) {
  try { if (req.body !== undefined) validateObject(req.body, []); next(); }
  catch (error) { next(error); }
}

function createUserAvatarRouter(controller, authenticate, optionalAuth) {
  const router = Router();
  router.put('/me/avatar', authenticate, readAvatar, controller.setUser.bind(controller));
  router.delete('/me/avatar', authenticate, noBody, controller.removeUser.bind(controller));
  router.get('/:id/avatar', optionalAuth, controller.getUser.bind(controller));
  return router;
}

function createRoomAvatarRouter(controller, authenticate, optionalAuth) {
  const router = Router();
  router.put('/:id/avatar', authenticate, readAvatar, controller.setRoom.bind(controller));
  router.delete('/:id/avatar', authenticate, noBody, controller.removeRoom.bind(controller));
  router.get('/:id/avatar', optionalAuth, controller.getRoom.bind(controller));
  return router;
}

module.exports = { createUserAvatarRouter, createRoomAvatarRouter };
