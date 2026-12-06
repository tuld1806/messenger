const AppError = require('../errors/AppError');
const { validateId } = require('../validation');
const { validateMessageQuery, validateSendMessage, validateEditMessage } = require('../messageValidation');
const { ROOM_PERMISSIONS: P, MEMBER_STATUS: S, REALTIME_EVENTS: E } = require('../constants');
const { requireRoomRead, requireActiveMember, requirePermission } = require('../roomPolicy');
const { toMessageDTO } = require('../dto');
const { roomEvent } = require('../roomEvents');
const createRoomSupport = require('./roomSupport');
const MessageRepository = require('../repositories/MessageRepository');

function requireUnmuted(membership) {
  if (membership.statusBits & S.MUTED) throw new AppError('MEMBER_MUTED', 'You are muted in this room.', 403);
}

class MessageService {
  constructor(options) {
    this.dependencies = createRoomSupport(options);
    this.messageRepository = options.messageRepository || (options.prisma && new MessageRepository(options.prisma));
    this.assetService = options.assetService;
    this.logger = options.logger || console;
    if (!this.messageRepository || !this.assetService) throw new TypeError('MessageService requires messageRepository and assetService.');
  }

  history(sessionId, roomId, query = {}) { return this.read(sessionId, roomId, validateMessageQuery(query)); }
  search(sessionId, roomId, query = {}) { return this.read(sessionId, roomId, validateMessageQuery(query, { search: true })); }

  read(sessionId, rawRoomId, query) {
    const roomId = validateId(rawRoomId, 'roomId');
    const d = this.dependencies;
    return d.read(sessionId, async ({ user, now, client }) => {
      const room = await d.roomRepository.findById(roomId, client);
      if (!room) throw new AppError('ROOM_NOT_FOUND', 'The room does not exist.', 404);
      const membership = user && await d.membershipRepository.find(roomId, user.id, client);
      requireRoomRead(room, membership);
      const cursor = query.beforeMessageId
        ? await this.messageRepository.find(roomId, query.beforeMessageId, now, client) : null;
      if (query.beforeMessageId && !cursor) throw new AppError('INVALID_CURSOR', 'The cursor does not exist in this room.', 400);
      const rows = await this.messageRepository.page(roomId, { ...query, cursor, now }, client);
      const hasMore = rows.length > query.limit;
      const page = rows.slice(0, query.limit);
      const nextBeforeMessageId = hasMore ? page[page.length - 1].id : null;
      return { data: page.reverse().map(toMessageDTO), page: { nextBeforeMessageId, hasMore } };
    });
  }

  async send(sessionId, rawRoomId, input) {
    const roomId = validateId(rawRoomId, 'roomId');
    const { content, uploadedFiles } = validateSendMessage(input);
    const d = this.dependencies;
    const id = d.createId();
    const sentAt = d.now();
    // Reject an invalid session before disk I/O; the room command rechecks after locks.
    await d.authenticate(sessionId);
    const prepared = await this.assetService.prepareFiles(uploadedFiles);
    try {
      return await d.mutate(sessionId, roomId, async ({ room, user, actorMembership, now, client }) => {
        requirePermission(actorMembership, P.SEND_MESSAGES);
        requireUnmuted(actorMembership);
        await this.assetService.persist(prepared, client);
        const row = await this.messageRepository.create({ id, roomId: room.id, senderId: user.id, content, sentAt: BigInt(sentAt) }, prepared.map(file => file.url), now, client);
        const value = toMessageDTO(row);
        return { value, events: [roomEvent(E.MESSAGE_CREATED, value, room.id)] };
      });
    } catch (error) {
      await this.discardSafely(prepared);
      throw error;
    }
  }

  async edit(sessionId, rawRoomId, rawMessageId, input) {
    const roomId = validateId(rawRoomId, 'roomId');
    const messageId = validateId(rawMessageId, 'messageId');
    const { content, keepAttachments } = validateEditMessage(input);
    const result = await this.dependencies.mutate(sessionId, roomId, async ({ room, user, actorMembership, now, client }) => {
      requirePermission(actorMembership, P.EDIT_MESSAGES);
      requireUnmuted(actorMembership);
      const old = await this.messageRepository.find(room.id, messageId, now, client);
      if (!old) throw new AppError('MESSAGE_NOT_FOUND', 'The message does not exist in this room.', 404);
      if (old.senderId !== user.id) throw new AppError('PERMISSION_DENIED', 'Only the sender can edit a message.', 403);
      if (!content && (!keepAttachments || old.attachments.length === 0)) {
        throw new AppError('VALIDATION_ERROR', 'A message must contain text or an attachment.', 400);
      }
      const updated = await this.messageRepository.update(room.id, messageId, content, { keepAttachments, now }, client);
      const cleanup = keepAttachments ? [] : await this.assetService.removeUrls(old.attachments.map(file => file.attachmentUrl), client);
      const message = toMessageDTO(updated);
      return { value: { message, cleanup }, events: [roomEvent(E.MESSAGE_EDITED, message, room.id)] };
    });
    await this.cleanupSafely(result.cleanup);
    return result.message;
  }

  async delete(sessionId, rawRoomId, rawMessageId) {
    const roomId = validateId(rawRoomId, 'roomId');
    const messageId = validateId(rawMessageId, 'messageId');
    const result = await this.dependencies.mutate(sessionId, roomId, async ({ room, user, actorMembership, now, client }) => {
      requireActiveMember(actorMembership);
      const old = await this.messageRepository.find(room.id, messageId, now, client);
      if (!old) throw new AppError('MESSAGE_NOT_FOUND', 'The message does not exist in this room.', 404);
      if (old.senderId !== user.id) requirePermission(actorMembership, P.DELETE_MESSAGES);
      await this.messageRepository.delete(room.id, messageId, client);
      const cleanup = await this.assetService.removeUrls(old.attachments.map(file => file.attachmentUrl), client);
      return {
        value: { cleanup }, events: [roomEvent(E.MESSAGE_DELETED, { roomId: room.id, messageId, deletedBy: user.id }, room.id)],
      };
    });
    await this.cleanupSafely(result.cleanup);
    return {};
  }

  async discardSafely(prepared) {
    try { await this.assetService.discard(prepared); } catch {
      try { this.logger.error?.({ code: 'ASSET_COMPENSATION_FAILED', assetIds: prepared.map(file => file.id) }); } catch {}
    }
  }

  async cleanupSafely(descriptor) {
    try { await this.assetService.cleanupFiles(descriptor); } catch {
      try { this.logger.error?.({ code: 'ASSET_CLEANUP_FAILED', assetIds: descriptor.map(file => file.id) }); } catch {}
    }
  }
}

module.exports = MessageService;
