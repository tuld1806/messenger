const { validateId } = require('../../../src/core/validation');
const { toSafeNumber } = require('../../../src/core/dto');
const AppError = require('../../../src/core/errors/AppError');
const { objectKeys, decodeCloudPath } = require('./objectKeys');
class HybridAssetService {
  constructor({local,prisma,store,uploadRepository,logger=console}) { Object.assign(this,{local,prisma,store,uploadRepository,logger}); }
  prepareFiles(...args) { return this.local.prepareFiles(...args); }
  prepareAvatar(...args) { return this.local.prepareAvatar(...args); }
  persist(...args) { return this.local.persist(...args); }
  discard(...args) { return this.local.discard(...args); }
  removeUrls(...args) { return this.local.removeUrls(...args); }
  async get(rawId, { metadataOnly = false } = {}) {
    const id=validateId(rawId,'assetId');
    const row=await this.prisma.attachmentAsset.findUnique({where:{id}});
    if (!row) throw new AppError('ASSET_NOT_FOUND','The asset does not exist.',404);
    const cloud=decodeCloudPath(row.filePath);
    if (!cloud) return this.local.get(id);
    if (cloud.id !== id) throw new AppError('ASSET_NOT_FOUND','The asset does not exist.',404);
    const ticket=this.uploadRepository && await this.uploadRepository.find(id);
    const mediaType=(ticket?.scope===cloud.scope && ['READY','ATTACHED'].includes(ticket.state) ? ticket.mediaType : null) || 'application/octet-stream';
    const descriptor={id,originalName:row.originalName,size:toSafeNumber(row.size),mediaType};
    if (metadataOnly) return descriptor;
    const redirectUrl=await this.store.signedDownload({key:objectKeys(cloud.scope,cloud.id).objectKey,originalName:row.originalName,mediaType,expiresSeconds:60});
    return {...descriptor,redirectUrl};
  }
  async cleanupFiles(descriptors=[]) {
    const local=[];
    for (const descriptor of descriptors) {
      const cloud=decodeCloudPath(descriptor.filePath);
      if (!cloud) { local.push(descriptor);continue; }
      for (const key of Object.values(objectKeys(cloud.scope,cloud.id))) {
        try { await this.store.delete(key); }
        catch { try { this.logger.error?.({code:'CLOUD_ASSET_CLEANUP_FAILED',assetId:descriptor.id}); } catch {} }
      }
    }
    if (local.length) await this.local.cleanupFiles(local);
  }
  deleteRoom(descriptor) { return this.cleanupFiles(descriptor.files || []); }
}
module.exports=HybridAssetService;
