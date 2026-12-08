const {
  randomUUID
} = require('node:crypto');
const AppError = require('../../../src/core/errors/AppError');
const createRoomSupport = require('../../../src/core/services/roomSupport');
const {
  requirePermission
} = require('../../../src/core/roomPolicy');
const {
  ROOM_PERMISSIONS: P,
  MEMBER_STATUS: S
} = require('../../../src/core/constants');
const {
  mediaType
} = require('../../../src/core/services/AssetService');
const {
  validateIssue,
  validateUploadId
} = require('./validation');
const {
  objectKeys
} = require('./objectKeys');
function permission(member) {
  requirePermission(member, P.SEND_MESSAGES);
  if (member.statusBits & S.MUTED) throw new AppError('MEMBER_MUTED', 'You are muted in this room.', 403);
}
function lockConflict(error) {
  const pending = [error],
    seen = new Set();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    if ([item.code, item.sqlState, item.originalCode].includes('55P03')) return true;
    for (const value of Object.values(item)) if (value && typeof value === 'object') pending.push(value);
  }
  return false;
}
class UploadService {
  constructor(options) {
    this.d = createRoomSupport(options);
    this.prisma = options.prisma;
    this.repository = options.uploadRepository;
    this.store = options.store;
    this.quota = options.quota;
    this.scope = options.scope;
    this.authService = options.authService;
    this.createId = options.createId || randomUUID;
  }
  async issue(sessionId, input) {
    const {
      roomId,
      files
    } = validateIssue(input);
    const auth = await this.authService.authenticate(sessionId);
    let quota;
    try {
      quota = await this.quota.consume({
        scope: this.scope,
        userId: auth.userId,
        roomId,
        kind: 'upload-ticket',
        cost: 1
      });
    } catch {
      throw new AppError('RATE_LIMIT_UNAVAILABLE', 'Upload admission is temporarily unavailable.', 503);
    }
    if (!quota.allowed) throw new AppError('RATE_LIMITED', `Too many upload batches. Retry after ${Math.ceil(quota.retryAfterMs / 1000)} seconds.`, 429);
    const createdAt = this.d.now();
    const tickets = files.map(file => {
      const id = this.createId();
      return {
        id,
        scope: this.scope,
        ownerId: auth.userId,
        roomId,
        ...objectKeys(this.scope, id),
        originalName: file.fileName,
        expectedSize: BigInt(file.size),
        createdAt: BigInt(createdAt),
        expiresAt: BigInt(createdAt + 900000)
      };
    });
    let policies;
    try {
      policies = await Promise.all(tickets.map(t => this.store.createUploadPolicy({
        stagingKey: t.stagingKey,
        size: Number(t.expectedSize),
        expiresSeconds: 120
      })));
    } catch {
      throw new AppError('STORAGE_UNAVAILABLE', 'Upload storage is temporarily unavailable.', 503);
    }
    await this.d.mutate(sessionId, roomId, async ({
      user,
      actorMembership,
      client
    }) => {
      permission(actorMembership);
      if (user.id !== auth.userId) throw new AppError('SESSION_INVALID', 'The session is invalid.', 401);
      await this.repository.createBatch(tickets, client);
      return {
        value: {}
      };
    });
    return {
      uploads: tickets.map((t, i) => ({
        uploadId: t.id,
        fileName: t.originalName,
        ...policies[i],
        ticketExpiresAt: Number(t.expiresAt)
      }))
    };
  }
  async recheck(sessionId, ticket, client) {
    const session = await this.d.sessionRepository.findById(sessionId, client);
    if (!session || session.userId !== ticket.ownerId) throw new AppError('SESSION_INVALID', 'The session is invalid.', 401);
    if (BigInt(session.expiresAt) <= BigInt(this.d.now())) throw new AppError('SESSION_EXPIRED', 'The session has expired.', 401);
    const room = await this.d.roomRepository.findById(ticket.roomId, client);
    if (!room) throw new AppError('ROOM_NOT_FOUND', 'The room does not exist.', 404);
    permission(await this.d.membershipRepository.find(ticket.roomId, ticket.ownerId, client));
    if (BigInt(ticket.expiresAt) <= BigInt(this.d.now())) throw new AppError('UPLOAD_EXPIRED', 'The upload ticket has expired.', 410);
  }
  async complete(sessionId, rawId) {
    const id = validateUploadId(rawId);
    const auth = await this.authService.authenticate(sessionId);
    try {
      return await this.prisma.$transaction(async client => {
        const [ticket] = await this.repository.lockMany([id], client, {
          nowait: true
        });
        if (!ticket) throw new AppError('UPLOAD_NOT_FOUND', 'The upload ticket does not exist.', 404);
        if (ticket.ownerId !== auth.userId) throw new AppError('PERMISSION_DENIED', 'This upload belongs to another user.', 403);
        await this.recheck(auth.sessionId, ticket, client);
        const result = {
          uploadId: id,
          attachmentRef: `valet:${id}`,
          fileName: ticket.originalName
        };
        if (['READY', 'ATTACHED'].includes(ticket.state)) return result;
        if (ticket.state !== 'ISSUED') throw new AppError('UPLOAD_EXPIRED', 'The upload ticket has expired.', 410);
        try {
          const staging = await this.store.head(ticket.stagingKey);
          if (BigInt(staging.size) !== BigInt(ticket.expectedSize)) throw new AppError('UPLOAD_SIZE_MISMATCH', 'Uploaded file size does not match the ticket.', 400);
          await this.store.promote({
            stagingKey: ticket.stagingKey,
            objectKey: ticket.objectKey,
            etag: staging.etag
          });
          const object = await this.store.head(ticket.objectKey);
          if (BigInt(object.size) !== BigInt(ticket.expectedSize)) throw new AppError('UPLOAD_SIZE_MISMATCH', 'Promoted file size does not match the ticket.', 400);
          const prefix = await this.store.readPrefix(ticket.objectKey);
          await this.recheck(auth.sessionId, ticket, client);
          await this.repository.markReady(id, {
            actualSize: BigInt(object.size),
            etag: object.etag,
            mediaType: mediaType(prefix, ticket.originalName),
            completedAt: BigInt(this.d.now())
          }, client);
        } catch (error) {
          if (error instanceof AppError) throw error;
          if (error.$metadata?.httpStatusCode === 404 || ['NotFound', 'NoSuchKey'].includes(error.name)) throw new AppError('UPLOAD_MISSING', 'Upload the file before completing the ticket.', 409);
          throw new AppError('STORAGE_UNAVAILABLE', 'Upload storage is temporarily unavailable.', 503);
        }
        return result;
      }, {
        maxWait: 5000,
        timeout: 30000
      });
    } catch (error) {
      if (lockConflict(error)) throw new AppError('UPLOAD_BUSY', 'This upload is being processed. Try again later.', 409);
      throw error;
    }
  }
}
module.exports = UploadService;
