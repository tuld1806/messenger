class AssetRepository {
  constructor(prisma) { this.prisma = prisma; }

  findById(id, client = this.prisma) {
    return client.attachmentAsset.findUnique({ where: { id } });
  }

  create(data, client = this.prisma) {
    return client.attachmentAsset.create({ data });
  }

  async removeIfUnreferenced(id, url, client = this.prisma) {
    const [attachment, user, room] = await Promise.all([
      client.chatMessageAttachment.findFirst({ where: { attachmentUrl: url }, select: { messageId: true } }),
      client.user.findFirst({ where: { avatarPath: url }, select: { id: true } }),
      client.chatRoom.findFirst({ where: { avatarPath: url }, select: { id: true } }),
    ]);
    if (attachment || user || room) return null;
    const asset = await this.findById(id, client);
    if (!asset) return null;
    await client.attachmentAsset.delete({ where: { id } });
    return { id: asset.id, filePath: asset.filePath };
  }
}

module.exports = AssetRepository;
