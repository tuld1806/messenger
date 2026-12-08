const {
  Prisma
} = require('@prisma/client');
const {
  validateId
} = require('../../../src/core/validation');
const {
  validateScope
} = require('./objectKeys');
const columns = Prisma.sql`id,scope,owner_id AS "ownerId",room_id AS "roomId",staging_key AS "stagingKey",object_key AS "objectKey",original_name AS "originalName",expected_size AS "expectedSize",actual_size AS "actualSize",etag,media_type AS "mediaType",state,expires_at AS "expiresAt",attached_message_id AS "attachedMessageId",created_at AS "createdAt",completed_at AS "completedAt"`;
class UploadRepository {
  constructor({
    prisma,
    scope
  }) {
    this.prisma = prisma;
    this.scope = validateScope(scope);
  }
  async find(id, client = this.prisma) {
    const rows = await client.$queryRaw(Prisma.sql`SELECT ${columns} FROM cloud_extensions.uploads WHERE id=${validateId(id)}::uuid AND scope=${this.scope}`);
    return rows[0] || null;
  }
  async createBatch(tickets, client = this.prisma) {
    for (const t of tickets) {
      if (t.scope !== this.scope) throw new TypeError('Ticket scope mismatch.');
      await client.$executeRaw(Prisma.sql`INSERT INTO cloud_extensions.uploads(id,scope,owner_id,room_id,staging_key,object_key,original_name,expected_size,state,expires_at,created_at)
    VALUES(${t.id}::uuid,${this.scope},${t.ownerId}::uuid,${t.roomId}::uuid,${t.stagingKey},${t.objectKey},${t.originalName},${BigInt(t.expectedSize)},'ISSUED',${BigInt(t.expiresAt)},${BigInt(t.createdAt)})`);
    }
    return tickets;
  }
  async lockMany(ids, client = this.prisma, {
    nowait = false
  } = {}) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 5) throw new TypeError('Lock requires1..5 ticket IDs.');
    const normalized = [...new Set(ids.map(id => validateId(id)))].sort();
    const values = Prisma.join(normalized.map(id => Prisma.sql`${id}::uuid`));
    return client.$queryRaw(Prisma.sql`SELECT ${columns} FROM cloud_extensions.uploads WHERE scope=${this.scope} AND id IN (${values}) ORDER BY id FOR UPDATE ${nowait ? Prisma.sql`NOWAIT` : Prisma.empty}`);
  }
  async markReady(id, {
    actualSize,
    etag,
    mediaType,
    completedAt
  }, client = this.prisma) {
    return client.$executeRaw(Prisma.sql`UPDATE cloud_extensions.uploads SET state='READY',actual_size=${BigInt(actualSize)},etag=${etag},media_type=${mediaType},completed_at=${BigInt(completedAt)} WHERE scope=${this.scope} AND id=${validateId(id)}::uuid AND state='ISSUED'`);
  }
  async attach(ids, messageId, client = this.prisma) {
    for (const id of ids) {
      const count = await client.$executeRaw(Prisma.sql`UPDATE cloud_extensions.uploads SET state='ATTACHED',attached_message_id=${validateId(messageId)}::uuid WHERE scope=${this.scope} AND id=${validateId(id)}::uuid AND state='READY'`);
      if (count !== 1) throw new Error('Ticket state changed before attachment.');
    }
  }
  expiredCandidates(now, client = this.prisma) {
    return client.$queryRaw(Prisma.sql`SELECT ${columns} FROM cloud_extensions.uploads WHERE scope=${this.scope} AND expires_at<=${BigInt(now)} ORDER BY id`);
  }
  expire(id, client = this.prisma) {
    return client.$executeRaw(Prisma.sql`UPDATE cloud_extensions.uploads SET state='EXPIRED' WHERE scope=${this.scope} AND id=${validateId(id)}::uuid AND state<>'ATTACHED'`);
  }
}
module.exports = UploadRepository;
