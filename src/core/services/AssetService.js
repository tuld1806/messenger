const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const AppError = require('../errors/AppError');
const { validateId, validateObject } = require('../validation');
const { toSafeNumber } = require('../dto');
const AssetRepository = require('../repositories/AssetRepository');
const { MESSAGE_LIMITS } = require('../constants');

const MAX_BYTES = MESSAGE_LIMITS.fileBytes;
const ASSET_URL = /^\/api\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const SAFE_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,8}$/;
const fail = message => { throw new AppError('INVALID_ATTACHMENT', message, 400); };
const missing = () => new AppError('ASSET_NOT_FOUND', 'The asset does not exist.', 404);

function fileName(value = 'file.bin') {
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\0')
      || /[\\/\r\n]/.test(value) || Array.from(value).length > 255) fail('Invalid file name.');
  const name = value.trim();
  if (!name || name === '.' || name === '..') fail('Invalid file name.');
  return name;
}

function extension(name) {
  const ext = path.extname(name).slice(1).toLowerCase();
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : 'bin';
}

function checkBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) fail('File must not be empty.');
  if (bytes.length > MAX_BYTES) throw new AppError('PAYLOAD_TOO_LARGE', 'File exceeds 5 MiB.', 413);
}

function decodeAttachment(value) {
  if (typeof value !== 'string' || !value.length || value.length % 4 !== 0) fail('Invalid base64 attachment.');
  // Bound allocation before checking/decoding the complete representation.
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const size = value.length / 4 * 3 - padding;
  if (size > MAX_BYTES) throw new AppError('PAYLOAD_TOO_LARGE', 'File exceeds 5 MiB.', 413);
  if (/[^A-Za-z0-9+/=]/.test(value) || value.slice(0, value.length - padding).includes('=')) fail('Invalid base64 attachment.');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value) fail('Attachment base64 must be canonical.');
  checkBytes(bytes);
  return bytes;
}

function mediaType(bytes, name) {
  const ext = extension(name);
  const ascii = (start, end) => bytes.subarray(start, end).toString('ascii');
  if (ext === 'png' && bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (['jpg', 'jpeg'].includes(ext) && bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (ext === 'gif' && ['GIF87a', 'GIF89a'].includes(ascii(0, 6))) return 'image/gif';
  if (ext === 'webp' && bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ext === 'wav' && bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'audio/wav';
  if (ext === 'mp3' && (ascii(0, 3) === 'ID3' || (bytes.length >= 2 && bytes[0] === 255 && (bytes[1] & 224) === 224))) return 'audio/mpeg';
  if (['ogg', 'opus'].includes(ext) && ascii(0, 4) === 'OggS') return ext === 'opus' ? 'audio/opus' : 'audio/ogg';
  if (ext === 'webm' && bytes.subarray(0, 4).equals(Buffer.from([26,69,223,163]))) return 'video/webm';
  if (['mp4', 'm4a', 'mov'].includes(ext) && bytes.length >= 12 && ascii(4, 8) === 'ftyp') {
    return ext === 'm4a' ? 'audio/mp4' : ext === 'mov' ? 'video/quicktime' : 'video/mp4';
  }
  return 'application/octet-stream';
}

class AssetService {
  constructor({ prisma, assetRepository, config, uploadRoot = config?.uploadRoot, createId = randomUUID, filesystem = fs, logger = console }) {
    if (typeof uploadRoot !== 'string' || !uploadRoot) throw new TypeError('AssetService requires uploadRoot.');
    this.uploadRoot = path.resolve(uploadRoot);
    this.repository = assetRepository || new AssetRepository(prisma);
    this.createId = createId;
    this.fs = filesystem;
    this.logger = logger;
  }

  log(code, id) {
    try { this.logger.error?.({ code, assetId: id }); } catch { /* Cleanup cannot change a committed command. */ }
  }

  localPath(filePath) {
    if (typeof filePath !== 'string' || !SAFE_PATH.test(filePath)) throw missing();
    return path.join(this.uploadRoot, filePath);
  }

  async writePrepared(files) {
    if (!files.length) return [];
    await this.fs.mkdir(this.uploadRoot, { recursive: true });
    const prepared = [];
    try {
      for (const file of files) {
        const id = validateId(this.createId());
        const filePath = `${id}.${extension(file.originalName)}`;
        const handle = await this.fs.open(this.localPath(filePath), 'wx', 0o600);
        const metadata = { id, filePath, originalName: file.originalName, size: BigInt(file.bytes.length), url: `/api/assets/${id}` };
        prepared.push(metadata);
        try { await handle.writeFile(file.bytes); }
        finally { await handle.close(); }
      }
      return prepared;
    } catch (error) {
      await this.discard(prepared);
      throw error;
    }
  }

  async prepareFiles(files = []) {
    if (!Array.isArray(files) || files.length > MESSAGE_LIMITS.attachments) fail('At most 5 uploaded files are allowed.');
    const validated = files.map(file => {
      validateObject(file, ['attachment', 'fileName'], ['attachment']);
      const originalName = fileName(file.fileName);
      return { bytes: decodeAttachment(file.attachment), originalName };
    });
    return this.writePrepared(validated);
  }

  async prepareAvatar(input) {
    validateObject(input, ['bytes', 'fileName'], ['bytes', 'fileName']);
    checkBytes(input.bytes);
    const originalName = fileName(input.fileName);
    if (!mediaType(input.bytes, originalName).startsWith('image/')) fail('Avatar must be a PNG, JPEG, WebP or GIF matching its file name.');
    return this.writePrepared([{ bytes: input.bytes, originalName }]);
  }

  async persist(prepared, client) {
    for (const asset of prepared) {
      await this.repository.create({ id: asset.id, filePath: asset.filePath, originalName: asset.originalName, size: asset.size }, client);
    }
  }

  async discard(prepared) { await this.cleanupFiles(prepared); }

  async removeUrls(urls, client) {
    const removed = [];
    for (const url of new Set(urls)) {
      const match = typeof url === 'string' && ASSET_URL.exec(url);
      if (!match) continue;
      const descriptor = await this.repository.removeIfUnreferenced(match[1].toLowerCase(), url, client);
      if (descriptor) removed.push(descriptor);
    }
    return removed;
  }

  async cleanupFiles(descriptors = []) {
    for (const descriptor of descriptors) {
      try { await this.fs.unlink(this.localPath(descriptor.filePath)); }
      catch (error) { if (error.code !== 'ENOENT') this.log('ASSET_CLEANUP_FAILED', descriptor.id); }
    }
  }

  async deleteRoom(descriptor) {
    await this.cleanupFiles(descriptor.files || []);
  }

  async get(rawId) {
    const id = validateId(rawId, 'assetId');
    const asset = await this.repository.findById(id);
    if (!asset) throw missing();
    const localPath = this.localPath(asset.filePath);
    try {
      const stat = await this.fs.lstat(localPath);
      if (!stat.isFile()) throw missing();
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw missing();
      throw error;
    }
    return { id: asset.id, originalName: asset.originalName, size: toSafeNumber(asset.size), path: localPath };
  }
}

module.exports = AssetService;
module.exports.mediaType = mediaType;
