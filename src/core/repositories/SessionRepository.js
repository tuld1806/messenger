class SessionRepository {
  constructor(prisma) { this.prisma = prisma; }

  findById(id, client = this.prisma) {
    return client.session.findUnique({ where: { id } });
  }

  create(data, client = this.prisma) {
    return client.session.create({ data });
  }

  delete(id, client = this.prisma) {
    return client.session.deleteMany({ where: { id } });
  }

  countActiveForUser(userId, now, client = this.prisma) {
    return client.session.count({ where: { userId, expiresAt: { gt: BigInt(now) } } });
  }
}

module.exports = SessionRepository;
