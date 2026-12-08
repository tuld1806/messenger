const AppError = require('../../../src/core/errors/AppError');
const { validateId } = require('../../../src/core/validation');
const { validateSendMessage } = require('../../../src/core/messageValidation');
const { ROOM_PERMISSIONS: P, MEMBER_STATUS: S, REALTIME_EVENTS: E } = require('../../../src/core/constants');
const { requirePermission } = require('../../../src/core/roomPolicy');
const { toMessageDTO } = require('../../../src/core/dto');
const { roomEvent } = require('../../../src/core/roomEvents');
const createRoomSupport = require('../../../src/core/services/roomSupport');
const MessageRepository = require('../../../src/core/repositories/MessageRepository');
const invalid = message => { throw new AppError('INVALID_ATTACHMENT', message, 400); };
function name(value) {
  if (typeof value !== 'string' || !value.isWellFormed() || /[\0\\/\r\n]/.test(value) || Array.from(value).length > 255 || !value.trim() || ['.','..'].includes(value.trim())) invalid('Invalid file name.');
  return value.trim();
}
class ValetMessageService {
  constructor(options) {
    this.delegate = options.delegate;
    this.d = createRoomSupport(options);
    this.repository = options.messageRepository || new MessageRepository(options.prisma);
    this.uploads = options.uploadRepository;
    this.scope = options.scope;
  }
  history(...args) { return this.delegate.history(...args); }
  search(...args) { return this.delegate.search(...args); }
  edit(...args) { return this.delegate.edit(...args); }
  delete(...args) { return this.delegate.delete(...args); }
  async send(sessionId, rawRoomId, input) {
    const { content, uploadedFiles } = validateSendMessage(input);
    const refs = uploadedFiles.filter(file => file.attachment.startsWith('valet:'));
    if (!refs.length) return this.delegate.send(sessionId, rawRoomId, input);
    if (refs.length !== uploadedFiles.length) invalid('Attachment formats cannot be mixed.');
    const ids = refs.map(file => {
      const raw = file.attachment.slice(6);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw)) invalid('Invalid upload reference.');
      if (file.fileName !== undefined) name(file.fileName);
      return raw.toLowerCase();
    });
    if (new Set(ids).size !== ids.length) invalid('Duplicate upload reference.');
    const roomId = validateId(rawRoomId,'roomId');
    const id = this.d.createId(), sentAt = BigInt(this.d.now());
    return this.d.mutate(sessionId,roomId,async ({room,user,actorMembership,now,client}) => {
      requirePermission(actorMembership,P.SEND_MESSAGES);
      if (actorMembership.statusBits & S.MUTED) throw new AppError('MEMBER_MUTED','You are muted in this room.',403);
      const locked = await this.uploads.lockMany([...ids].sort(),client);
      const tickets = ids.map(id => locked.find(ticket => ticket.id === id));
      const attachmentTime = this.d.now();
      for (let i=0;i<tickets.length;i++) {
        const ticket=tickets[i];
        if (!ticket || ticket.scope !== this.scope || ticket.ownerId !== user.id || ticket.roomId !== room.id || ticket.state !== 'READY' || BigInt(ticket.expiresAt) <= BigInt(attachmentTime)) {
          throw new AppError('UPLOAD_NOT_ATTACHABLE','The upload is unavailable for this message.',409);
        }
        if (refs[i].fileName !== undefined && name(refs[i].fileName) !== ticket.originalName) invalid('Upload file name does not match.');
      }
      for (const ticket of tickets) await client.attachmentAsset.create({data:{id:ticket.id,filePath:`cloud:${this.scope}:${ticket.id}`,originalName:ticket.originalName,size:ticket.actualSize}});
      const row=await this.repository.create({id,roomId:room.id,senderId:user.id,content,sentAt},ids.map(id=>`/api/assets/${id}`),now,client);
      await this.uploads.attach(ids,row.id,client);
      const value=toMessageDTO(row);
      return {value,events:[roomEvent(E.MESSAGE_CREATED,value,room.id)]};
    });
  }
}
module.exports = ValetMessageService;
