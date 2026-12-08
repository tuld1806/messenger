const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const script = readFileSync(join(__dirname, 'token-bucket.lua'), 'utf8');
const defaults = {
  messageUser: { ratePerSecond: 5, burst: 10 },
  messageRoom: { ratePerSecond: 80, burst: 160 },
  uploadTicket: { ratePerSecond: 2, burst: 4 },
};
function policy(value) {
  if (!value || !Number.isFinite(value.ratePerSecond) || value.ratePerSecond <= 0 || !Number.isSafeInteger(value.burst) || value.burst < 1
      || !Number.isSafeInteger(Math.ceil(value.burst / value.ratePerSecond * 1000) + 1000)) {
    throw new TypeError('Quota policy requires a finite positive rate and positive integer burst.');
  }
  return { ratePerSecond: value.ratePerSecond, burst: value.burst };
}
function identifier(value, name) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new TypeError(`Invalid quota ${name}.`);
  return value;
}
class RedisTokenBucket {
  constructor({ client, policies = defaults }) {
    if (!client || typeof client.eval !== 'function') throw new TypeError('Redis client is required.');
    this.client = client;
    this.policies = {
      messageUser: policy(policies.messageUser),
      messageRoom: policies.messageRoom === null ? null : policy(policies.messageRoom),
      uploadTicket: policy(policies.uploadTicket),
    };
  }

  async consume({ scope, userId, roomId, kind, cost }) {
    identifier(scope, 'scope'); identifier(userId, 'userId'); identifier(roomId, 'roomId');
    if (!['message', 'upload-ticket'].includes(kind) || cost !== 1) throw new TypeError('Quota requires a supported kind and cost 1.');
    const prefix = `cloud:${scope}:quota:${kind}`;
    const keys = [`${prefix}:user:${userId}`];
    const buckets = [kind === 'message' ? this.policies.messageUser : this.policies.uploadTicket];
    if (kind === 'message' && this.policies.messageRoom) {
      keys.push(`${prefix}:room:${roomId}`); buckets.push(this.policies.messageRoom);
    }
    const args = [String(cost), ...buckets.flatMap(p => [String(p.ratePerSecond), String(p.burst)])];
    let timer;
    try {
      // No retry: an interrupted command may already have consumed its token.
      const response = await Promise.race([
        this.client.eval(script, { keys, arguments: args }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Redis quota command timeout.')), 1000); }),
      ]);
      if (!Array.isArray(response) || response.length !== 2 || ![0, 1].includes(response[0]) || !Number.isSafeInteger(response[1]) || response[1] < 0) throw new Error('Invalid Redis quota response.');
      return { allowed: response[0] === 1, retryAfterMs: response[1] };
    } finally { clearTimeout(timer); }
  }

  // The caller supplies and owns the client and its connection lifecycle.
  async close() {}
}
module.exports = RedisTokenBucket;
