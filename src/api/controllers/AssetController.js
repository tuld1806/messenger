const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { pipeline } = require('node:stream/promises');
const AppError = require('../../core/errors/AppError');
const { mediaType } = require('../../core/services/AssetService');

async function streamAsset(asset, req, res) {
  let handle;
  try {
    handle = await fsp.open(asset.path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile()) throw new AppError('ASSET_NOT_FOUND', 'The asset does not exist.', 404);
    const prefix = Buffer.alloc(16);
    const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
    const contentType = mediaType(prefix.subarray(0, bytesRead), asset.originalName);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Type', contentType);
    res.set('Content-Length', String(stat.size));
    if (contentType === 'application/octet-stream') {
      const encoded = encodeURIComponent(asset.originalName).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      res.set('Content-Disposition', `attachment; filename="download"; filename*=UTF-8''${encoded}`);
    }
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = handle.createReadStream({ start: 0, autoClose: true });
    // pipeline destroys the file stream when the client closes the response.
    await pipeline(stream, res);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw new AppError('ASSET_NOT_FOUND', 'The asset does not exist.', 404);
    if (req.destroyed || res.destroyed || ['ERR_STREAM_PREMATURE_CLOSE', 'ECONNRESET'].includes(error.code)) return;
    throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

class AssetController {
  constructor(assetService) { this.service = assetService; }
  async get(req, res) { await streamAsset(await this.service.get(req.params.assetId), req, res); }
}

module.exports = AssetController;
module.exports.streamAsset = streamAsset;
