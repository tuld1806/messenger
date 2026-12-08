'use strict';
const {
  S3Client, HeadObjectCommand, CopyObjectCommand, GetObjectCommand,
  DeleteObjectCommand, ListObjectsV2Command, CreateBucketCommand,
  PutPublicAccessBlockCommand, DeleteBucketPolicyCommand, PutBucketCorsCommand,
} = require('@aws-sdk/client-s3');
const { createPresignedPost } = require('@aws-sdk/s3-presigned-post');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { parseObjectKey } = require('./objectKeys');
const TIMEOUT_MS = 5000;
const SAFE_MEDIA = new Set(['application/octet-stream', 'application/pdf', 'text/plain', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'audio/webm', 'audio/ogg', 'audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/opus', 'video/webm', 'video/mp4', 'video/quicktime']);

function requireKey(key, kind) {
  const parsed = parseObjectKey(key);
  if (!parsed || (kind && parsed.kind !== kind)) throw new TypeError('Invalid storage key');
  return parsed;
}
function expiry(value, maximum) {
  if (!Number.isInteger(value) || value < 1 || value > maximum) throw new TypeError('Invalid signed URL expiry');
}
function disposition(originalName) {
  const name = String(originalName || 'download').replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, 255).toWellFormed();
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

class S3ObjectStore {
  constructor({ internalEndpoint, publicEndpoint, bucket, region, credentials }) {
    for (const endpoint of [internalEndpoint, publicEndpoint]) {
      const url = new URL(endpoint);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new TypeError('Invalid S3 endpoint');
    }
    if (typeof bucket !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new TypeError('Invalid S3 bucket');
    this.bucket = bucket;
    this.region = region;
    const options = { region, forcePathStyle: true, maxAttempts: 1, requestHandler: { connectionTimeout: TIMEOUT_MS, requestTimeout: TIMEOUT_MS } };
    // SDK credential attribution mutates the supplied credential object.
    // Keep immutable application configuration out of that mutable SDK state.
    const sdkCredentials = () => typeof credentials === 'object' && credentials !== null ? { ...credentials, ...(credentials.$source ? { $source: { ...credentials.$source } } : {}) } : credentials;
    this.internal = new S3Client({ ...options, credentials: sdkCredentials(), endpoint: internalEndpoint });
    this.public = new S3Client({ ...options, credentials: sdkCredentials(), endpoint: publicEndpoint });
  }

  async createUploadPolicy({ stagingKey, size, expiresSeconds = 120 }) {
    requireKey(stagingKey, 'staging');
    if (!Number.isSafeInteger(size) || size < 1 || size > 5242880) throw new TypeError('File size must be 1..5242880 bytes');
    expiry(expiresSeconds, 120);
    const expiresAt = Date.now() + expiresSeconds * 1000;
    const result = await createPresignedPost(this.public, {
      Bucket: this.bucket, Key: stagingKey, Expires: expiresSeconds,
      Conditions: [['content-length-range', size, size], { key: stagingKey }],
    });
    return { method: 'POST', ...result, expiresAt };
  }

  async send(command, signal = AbortSignal.timeout(TIMEOUT_MS)) {
    return this.internal.send(command, { abortSignal: signal });
  }

  async head(key) {
    requireKey(key);
    const result = await this.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
    return { size: result.ContentLength, etag: result.ETag };
  }

  async promote({ stagingKey, objectKey, etag }) {
    const from = requireKey(stagingKey, 'staging');
    const to = requireKey(objectKey, 'objects');
    if (from.scope !== to.scope || from.id !== to.id || typeof etag !== 'string' || !etag || /[\r\n]/.test(etag)) throw new TypeError('Invalid object promotion');
    // Completion's database lifecycle lock serializes all writes to the destination.
    // CopyObject runs entirely in storage and checks the source bytes atomically.
    await this.send(new CopyObjectCommand({ Bucket: this.bucket, Key: objectKey, CopySource: `${this.bucket}/${stagingKey.split('/').map(encodeURIComponent).join('/')}`, CopySourceIfMatch: etag, MetadataDirective: 'REPLACE', ContentType: 'application/octet-stream' }));
    return this.head(objectKey);
  }

  async readPrefix(key, limit = 512) {
    requireKey(key);
    if (!Number.isInteger(limit) || limit < 1 || limit > 512) throw new TypeError('Prefix limit must be 1..512 bytes');
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    const result = await this.send(new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${limit - 1}` }), signal);
    const body = result.Body;
    const onAbort = () => body.destroy(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    const chunks = [];
    let length = 0;
    try {
      signal.throwIfAborted();
      for await (const chunk of body) {
        const remaining = limit - length;
        chunks.push(Buffer.from(chunk).subarray(0, remaining));
        length += Math.min(chunk.length, remaining);
        if (length === limit) break;
      }
      return Buffer.concat(chunks, length);
    } finally { signal.removeEventListener('abort', onAbort); body.destroy(); }
  }

  async signedDownload({ key, originalName, mediaType, expiresSeconds = 60 }) {
    requireKey(key, 'objects');
    expiry(expiresSeconds, 60);
    return getSignedUrl(this.public, new GetObjectCommand({ Bucket: this.bucket, Key: key, ResponseContentType: SAFE_MEDIA.has(mediaType) ? mediaType : 'application/octet-stream', ResponseContentDisposition: disposition(originalName), ResponseCacheControl: 'private, no-store' }), { expiresIn: expiresSeconds });
  }

  async delete(key) {
    requireKey(key);
    await this.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  // Returns an array; require one complete scope to prevent cross-run inventory.
  async list(prefix) {
    if (typeof prefix !== 'string' || !/^scopes\/[a-z0-9_-]{1,80}\/(?:staging\/|objects\/)?$/.test(prefix)) throw new TypeError('A scoped storage prefix is required');
    const rows = [];
    let token;
    do {
      const page = await this.send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000 }));
      for (const row of page.Contents || []) rows.push({ key: row.Key, size: row.Size, etag: row.ETag, lastModified: row.LastModified });
      const next = page.IsTruncated ? page.NextContinuationToken : undefined;
      if (page.IsTruncated && (!next || next === token)) throw new Error('Invalid S3 pagination token');
      token = next;
    } while (token);
    return rows;
  }

  async setupBucket({ origins, corsManagedExternally = false, provider = 's3' }) {
    if (!['s3', 'minio'].includes(provider)) throw new TypeError('Unknown storage provider');
    if (!Array.isArray(origins) || !origins.length) throw new TypeError('Explicit CORS origins required');
    for (const origin of origins) {
      const url = new URL(origin);
      if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) throw new TypeError('CORS origin must be exact');
    }
    try { await this.send(new CreateBucketCommand({ Bucket: this.bucket, ...(this.region === 'us-east-1' ? {} : { CreateBucketConfiguration: { LocationConstraint: this.region } }) })); }
    catch (error) { if (error.name !== 'BucketAlreadyOwnedByYou') throw error; }
    // MinIO authorizes anonymous access exclusively through bucket policy; it
    // does not implement AWS's public-access-block API or public bucket ACLs.
    if (provider === 's3') await this.send(new PutPublicAccessBlockCommand({ Bucket: this.bucket, PublicAccessBlockConfiguration: { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } }));
    await this.send(new DeleteBucketPolicyCommand({ Bucket: this.bucket }));
    // MinIO releases without bucket CORS require an explicit server-level origin setting.
    if (!corsManagedExternally) await this.send(new PutBucketCorsCommand({ Bucket: this.bucket, CORSConfiguration: { CORSRules: [{ AllowedOrigins: origins, AllowedMethods: ['GET', 'HEAD', 'POST'], AllowedHeaders: ['content-type'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 300 }] } }));
  }

  close() { this.internal.destroy(); this.public.destroy(); }
}

module.exports = { S3ObjectStore };
