const {
  randomUUID,
  createHash
} = require('node:crypto');
const assert = require('node:assert/strict');
const {
  loadCloudConfig
} = require('../config');
const {
  objectKeys
} = require('../storage/objectKeys');
function parsePreflightArgs(args) {
  if (!args.length) return {
    setup: false
  };
  if (args.length === 1 && args[0] === '--setup') return {
    setup: true
  };
  throw new Error('Usage: storage-preflight.js [--setup]');
}
async function preflight({
  store,
  scope,
  origins
}) {
  const keys = objectKeys(scope, randomUUID());
  const expected = Buffer.from('Messenger storage preflight\n');
  const replacement = Buffer.alloc(expected.length, 0x5a);
  const hash = value => createHash('sha256').update(value).digest('hex');
  async function post(policy, bytes, override = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      ...policy.fields,
      ...override
    })) form.append(key, value);
    form.append('file', new Blob([bytes]), 'preflight.bin');
    const response = await fetch(policy.url, {
      method: 'POST',
      body: form,
      headers: {
        Origin: origins[0]
      },
      signal: AbortSignal.timeout(10000)
    });
    await response.arrayBuffer();
    return response;
  }
  try {
    const policy = await store.createUploadPolicy({
      stagingKey: keys.stagingKey,
      size: expected.length
    });
    assert.equal((await post(policy, Buffer.alloc(0))).ok, false);
    assert.equal((await post(policy, expected, {
      key: keys.objectKey
    })).ok, false);
    const uploaded = await post(policy, expected);
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.headers.get('access-control-allow-origin'), origins[0]);
    const head = await store.head(keys.stagingKey);
    assert.equal(head.size, expected.length);
    assert.equal((await post(policy, replacement)).ok, true);
    await assert.rejects(store.promote({
      ...keys,
      etag: head.etag
    }), error => error.$metadata?.httpStatusCode === 412);
    const checked = await store.head(keys.stagingKey);
    await store.promote({
      ...keys,
      etag: checked.etag
    });
    assert.equal((await post(policy, expected)).ok, true);
    const signed = await store.signedDownload({
      key: keys.objectKey,
      originalName: 'tệp thử.bin',
      mediaType: 'application/octet-stream'
    });
    const download = await fetch(signed, {
      signal: AbortSignal.timeout(10000)
    });
    assert.equal(download.ok, true);
    assert.equal(hash(Buffer.from(await download.arrayBuffer())), hash(replacement));
    const anonymous = new URL(signed);
    anonymous.search = '';
    const denied = await fetch(anonymous, {
      signal: AbortSignal.timeout(10000)
    });
    await denied.arrayBuffer();
    assert.equal(denied.ok, false);
    const options = await fetch(policy.url, {
      method: 'OPTIONS',
      headers: {
        Origin: origins[0],
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      },
      signal: AbortSignal.timeout(10000)
    });
    await options.arrayBuffer();
    assert.equal(options.headers.get('access-control-allow-origin'), origins[0]);
    const foreign = await fetch(policy.url, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://foreign.invalid',
        'Access-Control-Request-Method': 'POST'
      },
      signal: AbortSignal.timeout(10000)
    });
    await foreign.arrayBuffer();
    assert.notEqual(foreign.headers.get('access-control-allow-origin'), 'https://foreign.invalid');
    const expiring = await store.createUploadPolicy({
      stagingKey: keys.stagingKey,
      size: 1,
      expiresSeconds: 1
    });
    await new Promise(resolve => setTimeout(resolve, 2100));
    assert.equal((await post(expiring, Buffer.from('x'))).ok, false);
    return {
      exactPost: true,
      conditionalCopy: true,
      immutableReadyBytes: true,
      privateDownloads: true,
      cors: true,
      policyExpiry: true,
      sha256Verified: true
    };
  } finally {
    await Promise.all(Object.values(keys).map(key => store.delete(key)));
  }
}
async function main(args = process.argv.slice(2), env = process.env) {
  const {
    setup
  } = parsePreflightArgs(args);
  const config = loadCloudConfig(env);
  if (config.variant !== 'combined') throw new Error('Storage preflight requires combined configuration.');
  if (process.versions.node.split('.')[0] !== '24') throw new Error('Node24 required.');
  const origins = (env.STORAGE_CORS_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  if (!origins.length) throw new Error('Explicit STORAGE_CORS_ORIGINS required.');
  for (const origin of origins) {
    const url = new URL(origin);
    if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid storage origin.');
  }
  const {
    S3ObjectStore
  } = require('../storage/S3ObjectStore');
  const store = new S3ObjectStore(config.storage);
  try {
    if (setup) await store.setupBucket({
      origins,
      provider: env.S3_PROVIDER || 's3',
      corsManagedExternally: env.S3_CORS_MANAGED_EXTERNALLY === '1'
    });
    const result = await preflight({
      store,
      scope: `preflight-${randomUUID()}`,
      origins
    });
    return {
      node: process.version,
      ...result
    };
  } finally {
    store.close();
  }
}
if (require.main === module) main().then(result => console.log(JSON.stringify(result))).catch(() => {
  console.error('STORAGE_PREFLIGHT_FAILED: verify private bucket, exact origins, signed policies and conditional copy support.');
  process.exitCode = 1;
});
module.exports = {
  parsePreflightArgs,
  preflight,
  main
};
