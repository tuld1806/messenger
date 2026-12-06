function memberInclude(now) {
  return { user: { select: {
    id: true, username: true, displayName: true, avatarPath: true, presence: true, statusText: true,
    sessions: { where: { expiresAt: { gt: BigInt(now) } }, take: 1, select: { expiresAt: true } },
  } } };
}

class RoomMembershipRepository {
  constructor(prisma) { this.prisma = prisma; }

  find(roomId, userId, client = this.prisma) {
    return client.roomMembership.findUnique({ where: { roomId_userId: { roomId, userId } } });
  }

  findWithUser(roomId, userId, now, client = this.prisma) {
    return client.roomMembership.findUnique({
      where: { roomId_userId: { roomId, userId } }, include: memberInclude(now),
    });
  }

  create(data, client = this.prisma) {
    return client.roomMembership.create({ data });
  }

  update(roomId, userId, data, client = this.prisma) {
    return client.roomMembership.update({ where: { roomId_userId: { roomId, userId } }, data });
  }

  delete(roomId, userId, client = this.prisma) {
    return client.roomMembership.delete({ where: { roomId_userId: { roomId, userId } } });
  }

  list(roomId, { now, includeBanned = false, limit } = {}, client = this.prisma) {
    return client.roomMembership.findMany({
      where: { roomId, ...(includeBanned
        ? { OR: [{ isInRoom: true }, { statusBits: { in: [2, 3] } }] }
        : { isInRoom: true }) },
      ...(limit === undefined ? {} : { take: limit }),
      orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }], include: memberInclude(now),
    });
  }

  activeUserIds(roomId, client = this.prisma) {
    return client.roomMembership.findMany({
      where: { roomId, isInRoom: true }, select: { userId: true }, orderBy: { userId: 'asc' },
    }).then(rows => rows.map(row => row.userId));
  }
}

module.exports = RoomMembershipRepository;
