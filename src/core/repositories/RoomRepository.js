const { lockRoom } = require('./locks');

const roomCount = { _count: { select: { memberships: { where: { isInRoom: true } } } } };

class RoomRepository {
  constructor(prisma) { this.prisma = prisma; }

  findById(id, client = this.prisma) {
    return client.chatRoom.findUnique({ where: { id }, include: roomCount });
  }

  findByInviteCode(inviteCode, client = this.prisma) {
    return client.chatRoom.findUnique({ where: { inviteCode }, include: roomCount });
  }

  listPublic(limit, client = this.prisma) {
    return client.chatRoom.findMany({
      where: { isPublic: true }, take: limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], include: roomCount,
    });
  }

  listJoined(userId, limit, client = this.prisma) {
    return client.chatRoom.findMany({
      where: { memberships: { some: { userId, isInRoom: true } } }, take: limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      include: { ...roomCount, memberships: { where: { userId, isInRoom: true } } },
    });
  }

  create(data, client = this.prisma) {
    return client.chatRoom.create({ data, include: roomCount });
  }

  update(id, data, client = this.prisma) {
    return client.chatRoom.update({ where: { id }, data, include: roomCount });
  }

  delete(id, client = this.prisma) {
    return client.chatRoom.delete({ where: { id } });
  }

  async lock(id, client) {
    await lockRoom(client, id);
    return this.findById(id, client);
  }

  async snapshotCleanup(room, client = this.prisma) {
    const attachments = await client.chatMessageAttachment.findMany({
      where: { message: { roomId: room.id } }, select: { attachmentUrl: true },
      orderBy: [{ messageId: 'asc' }, { attachmentOrder: 'asc' }],
    });
    const attachmentUrls = [...new Set(attachments.map(row => row.attachmentUrl))];
    const assetIds = [...new Set([room.avatarPath, ...attachmentUrls].flatMap(url => {
      const match = typeof url === 'string' && /^\/api\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(url);
      return match ? [match[1].toLowerCase()] : [];
    }))];
    const assets = assetIds.length ? await client.attachmentAsset.findMany({
      where: { id: { in: assetIds } }, select: { id: true, filePath: true }, orderBy: { id: 'asc' },
    }) : [];
    return { roomId: room.id, avatarPath: room.avatarPath, attachmentUrls, assets };
  }
}

module.exports = RoomRepository;
