const { lockUser } = require('./locks');

class UserRepository {
  constructor(prisma) { this.prisma = prisma; }

  findById(id, client = this.prisma) {
    return client.user.findUnique({ where: { id } });
  }

  findByUsername(username, client = this.prisma) {
    return client.user.findUnique({ where: { username } });
  }

  findCredential(userId, client = this.prisma) {
    return client.userCredential.findUnique({ where: { userId } });
  }

  create(data, client = this.prisma) {
    return client.user.create({ data });
  }

  createCredential(userId, passwordHash, client = this.prisma) {
    return client.userCredential.create({ data: { userId, passwordHash } });
  }

  update(id, data, client = this.prisma) {
    return client.user.update({ where: { id }, data });
  }

  async lock(id, client) {
    await lockUser(client, id);
    return this.findById(id, client);
  }
}

module.exports = UserRepository;
