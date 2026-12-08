function invalid(name) {
  throw new Error(`Invalid or missing configuration: ${name}`);
}
function text(env, name) {
  const value = env[name];
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) invalid(name);
  return value;
}
function endpoint(env, name, protocols) {
  const value = text(env, name);
  try {
    const url = new URL(value);
    if (!protocols.includes(url.protocol) || !url.hostname || url.username || url.password || url.hash || url.search) invalid(name);
    if (protocols.includes('http:') && url.pathname !== '/') invalid(name);
  } catch {
    invalid(name);
  }
  return value;
}
function policy(env, prefix, rate, burst) {
  const rawRate = env[`${prefix}_PER_SECOND`];
  const rawBurst = env[`${prefix}_BURST`];
  const ratePerSecond = rawRate === undefined ? rate : Number(rawRate);
  const capacity = rawBurst === undefined ? burst : Number(rawBurst);
  if (rawRate !== undefined && (typeof rawRate !== 'string' || !/^\d+(\.\d+)?$/.test(rawRate))) invalid(`${prefix}_PER_SECOND`);
  if (!Number.isFinite(ratePerSecond) || ratePerSecond <= 0 || ratePerSecond > 100000) invalid(`${prefix}_PER_SECOND`);
  if (rawBurst !== undefined && (typeof rawBurst !== 'string' || !/^\d+$/.test(rawBurst))) invalid(`${prefix}_BURST`);
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 100000) invalid(`${prefix}_BURST`);
  return Object.freeze({
    ratePerSecond,
    burst: capacity
  });
}
function loadCloudConfig(env = process.env) {
  const variant = env.CLOUD_VARIANT === undefined ? 'baseline' : env.CLOUD_VARIANT;
  if (!['baseline', 'combined'].includes(variant)) invalid('CLOUD_VARIANT');
  if (variant === 'baseline') return Object.freeze({
    variant
  });
  const scope = text(env, 'CLOUD_SCOPE');
  if (!/^[a-z0-9_-]{1,80}$/.test(scope)) invalid('CLOUD_SCOPE');
  // Redis URLs may carry credentials; never include this object in public logs.
  const redisUrl = text(env, 'REDIS_URL');
  try {
    const url = new URL(redisUrl);
    if (!['redis:', 'rediss:'].includes(url.protocol) || !url.hostname || url.hash) invalid('REDIS_URL');
  } catch {
    invalid('REDIS_URL');
  }
  const bucket = text(env, 'S3_BUCKET');
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) || bucket.includes('..')) invalid('S3_BUCKET');
  const region = text(env, 'S3_REGION');
  const storage = Object.freeze({
    internalEndpoint: endpoint(env, 'S3_INTERNAL_ENDPOINT', ['http:', 'https:']),
    publicEndpoint: endpoint(env, 'S3_PUBLIC_ENDPOINT', ['http:', 'https:']),
    bucket,
    region,
    credentials: Object.freeze({
      accessKeyId: text(env, 'S3_ACCESS_KEY_ID'),
      secretAccessKey: text(env, 'S3_SECRET_ACCESS_KEY')
    })
  });
  const policies = Object.freeze({
    messageUser: policy(env, 'RATE_USER', 5, 10),
    messageRoom: policy(env, 'RATE_ROOM', 80, 160),
    uploadTicket: policy(env, 'RATE_TICKET', 2, 4)
  });
  return Object.freeze({
    variant,
    scope,
    redisUrl,
    policies,
    storage,
    uploadPolicySeconds: 120,
    uploadTicketSeconds: 900
  });
}
module.exports = {
  loadCloudConfig
};
