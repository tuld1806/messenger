const { Prisma } = require('@prisma/client');

function messageInclude(now) {
  return {
    sender: { select: {
      id: true, username: true, displayName: true, avatarPath: true, presence: true, statusText: true,
      sessions: { where: { expiresAt: { gt: BigInt(now) } }, take: 1, select: { expiresAt: true } },
    } },
    attachments: { orderBy: { attachmentOrder: 'asc' } },
  };
}

class MessageRepository {
  constructor(prisma) { this.prisma = prisma; }

  find(roomId, id, now, client = this.prisma) {
    return client.chatMessage.findFirst({ where: { roomId, id }, include: messageInclude(now) });
  }

  async page(roomId, { limit, cursor, q, now }, client = this.prisma) {
    // PostgreSQL compares UUID columns directly, including ties at the same millisecond.
    // strpos makes user '%' and '_' literal characters without LIKE escaping ambiguity.
    const boundary = cursor ? Prisma.sql`AND (sent_timestamp < ${cursor.sentAt}
      OR (sent_timestamp = ${cursor.sentAt} AND chat_message_uuid < ${cursor.id}::uuid))` : Prisma.empty;
    const search = q === null ? Prisma.empty : Prisma.sql`AND strpos(lower(content), lower(${q})) > 0`;
    const rows = await client.$queryRaw(Prisma.sql`
      SELECT chat_message_uuid AS id FROM chat_messages
      WHERE chat_room_uuid = ${roomId}::uuid ${boundary} ${search}
      ORDER BY sent_timestamp DESC, chat_message_uuid DESC LIMIT ${limit + 1}`);
    if (rows.length === 0) return [];
    return client.chatMessage.findMany({
      where: { roomId, id: { in: rows.map(row => row.id) } },
      orderBy: [{ sentAt: 'desc' }, { id: 'desc' }], include: messageInclude(now),
    });
  }

  create(data, urls, now, client = this.prisma) {
    return client.chatMessage.create({
      data: { ...data, attachments: { create: urls.map((attachmentUrl, attachmentOrder) => ({ attachmentUrl, attachmentOrder })) } },
      include: messageInclude(now),
    });
  }

  async update(roomId, id, content, { keepAttachments, now }, client = this.prisma) {
    if (!keepAttachments) await client.chatMessageAttachment.deleteMany({ where: { messageId: id } });
    return client.chatMessage.update({ where: { id, roomId }, data: { content }, include: messageInclude(now) });
  }

  delete(roomId, id, client = this.prisma) {
    return client.chatMessage.delete({ where: { id, roomId } });
  }
}

module.exports = MessageRepository;
