const AppError = require('../errors/AppError');
const { validateId } = require('../validation');
const { ROOM_PERMISSIONS, ROOM_EVENTS } = require('../constants');
const { requirePermission, requireRoomRead } = require('../roomPolicy');
const { roomEvent } = require('../roomEvents');
const createRoomSupport = require('./roomSupport');

class AvatarService {
  constructor(options) {
    this.dependencies = createRoomSupport(options);
    this.assetService = options.assetService;
    this.logger = options.logger || console;
    if (!this.assetService) throw new TypeError('AvatarService requires assetService.');
  }

  async discardSafely(prepared) {
    try { await this.assetService.discard(prepared); }
    catch { try { this.logger.error?.({ code: 'ASSET_COMPENSATION_FAILED', assetIds: prepared.map(asset => asset.id) }); } catch { /* Preserve the command error. */ } }
  }

  async cleanupSafely(files) {
    try { await this.assetService.cleanupFiles(files); }
    catch { try { this.logger.error?.({ code: 'ASSET_CLEANUP_FAILED', assetIds: files.map(asset => asset.id) }); } catch { /* Already committed. */ } }
  }

  async changeUser(sessionId, input) {
    const d = this.dependencies;
    await d.authenticate(sessionId);
    const prepared = input ? await this.assetService.prepareAvatar(input) : [];
    let result;
    try {
      result = await d.withLockedSession(sessionId, async ({ user, now, client }) => {
        await this.assetService.persist(prepared, client);
        const updated = await d.userRepository.update(user.id, { avatarPath: prepared[0]?.url ?? null }, client);
        const files = await this.assetService.removeUrls([user.avatarPath], client);
        return { value: await d.dto(updated, now, client), files };
      });
    } catch (error) { await this.discardSafely(prepared); throw error; }
    await this.cleanupSafely(result.files);
    await d.publishUser(result.value);
    return result.value;
  }

  setUser(sessionId, input) { return this.changeUser(sessionId, input); }
  removeUser(sessionId) { return this.changeUser(sessionId, null); }

  async changeRoom(sessionId, rawRoomId, input) {
    const roomId = validateId(rawRoomId, 'roomId');
    const d = this.dependencies;
    await d.authenticate(sessionId);
    const prepared = input ? await this.assetService.prepareAvatar(input) : [];
    let result;
    try {
      result = await d.mutate(sessionId, roomId, async ({ room, actorMembership, client }) => {
        requirePermission(actorMembership, ROOM_PERMISSIONS.MANAGE_ROOM);
        await this.assetService.persist(prepared, client);
        const updated = await d.roomRepository.update(room.id, { avatarPath: prepared[0]?.url ?? null }, client);
        const files = await this.assetService.removeUrls([room.avatarPath], client);
        return {
          value: { dto: d.roomDTO(updated, actorMembership), files },
          events: [roomEvent(ROOM_EVENTS.ROOM_UPDATED, d.roomDTO(updated), room.id)],
        };
      });
    } catch (error) { await this.discardSafely(prepared); throw error; }
    await this.cleanupSafely(result.files);
    return result.dto;
  }

  setRoom(sessionId, roomId, input) { return this.changeRoom(sessionId, roomId, input); }
  removeRoom(sessionId, roomId) { return this.changeRoom(sessionId, roomId, null); }

  getUser(sessionId, rawUserId) {
    const userId = validateId(rawUserId, 'userId');
    const d = this.dependencies;
    return d.read(sessionId, async ({ client }) => {
      const user = await d.userRepository.findById(userId, client);
      if (!user) throw new AppError('USER_NOT_FOUND', 'The user does not exist.', 404);
      return this.getAvatar(user.avatarPath);
    });
  }

  getRoom(sessionId, rawRoomId) {
    const roomId = validateId(rawRoomId, 'roomId');
    const d = this.dependencies;
    return d.read(sessionId, async ({ user, client }) => {
      const room = await d.roomRepository.findById(roomId, client);
      if (!room) throw new AppError('ROOM_NOT_FOUND', 'The room does not exist.', 404);
      const membership = user && await d.membershipRepository.find(roomId, user.id, client);
      requireRoomRead(room, membership);
      return this.getAvatar(room.avatarPath);
    });
  }

  getAvatar(url) {
    const match = typeof url === 'string' && /^\/api\/assets\/([0-9a-f-]{36})$/i.exec(url);
    if (!match) throw new AppError('ASSET_NOT_FOUND', 'The avatar does not exist.', 404);
    return this.assetService.get(match[1]);
  }
}

module.exports = AvatarService;
