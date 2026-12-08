const {
  createClient
} = require('redis');
const {
  createDependencies
} = require('../../src/dependencies');
const MessageService = require('../../src/core/services/MessageService');
const {
  createTransactionRunner
} = require('../../src/core/transactions');
const RedisTokenBucket = require('./rate/RedisTokenBucket');
const RateLimitedMessageService = require('./rate/RateLimitedMessageService');
const {
  S3ObjectStore
} = require('./storage/S3ObjectStore');
const UploadRepository = require('./storage/UploadRepository');
const UploadService = require('./storage/UploadService');
const HybridAssetService = require('./storage/HybridAssetService');
const ValetMessageService = require('./messages/ValetMessageService');
const {
  createGarbageCollector
} = require('./storage/garbageCollect');
async function createCloudDependencies({
  config,
  cloudConfig,
  database,
  clock = Date.now,
  logger = console,
  store: providedStore,
  quota: providedQuota,
  publisher,
  createId
} = {}) {
  if (cloudConfig.variant !== 'combined') throw new TypeError('Cloud dependencies require combined configuration.');
  let redis, store, base, closing;
  try {
    if (!providedQuota) {
      redis = createClient({
        url: cloudConfig.redisUrl,
        disableOfflineQueue: true,
        socket: {
          connectTimeout: 1000,
          reconnectStrategy: false
        }
      });
      redis.on('error', () => {
        try {
          logger.error?.({
            code: 'REDIS_CONNECTION_FAILED'
          });
        } catch {}
      });
      await redis.connect();
    }
    const quota = providedQuota || new RedisTokenBucket({
      client: redis,
      policies: cloudConfig.policies
    });
    store = providedStore || new S3ObjectStore(cloudConfig.storage);
    let hybrid;
    const cleanup = {
      removeUrls: (...args) => hybrid.removeUrls(...args),
      deleteRoom: descriptor => hybrid.deleteRoom(descriptor)
    };
    base = createDependencies({
      config,
      database,
      clock,
      logger,
      publisher,
      cleanup,
      createId
    });
    const uploadRepository = new UploadRepository({
      prisma: base.prisma,
      scope: cloudConfig.scope
    });
    hybrid = new HybridAssetService({
      local: base.assetService,
      prisma: base.prisma,
      store,
      logger,
      uploadRepository
    });
    const shared = {
      ...base,
      config,
      clock,
      logger,
      createId,
      transactions: createTransactionRunner(base.prisma),
      assetService: hybrid,
      cleanup,
      uploadRepository,
      scope: cloudConfig.scope,
      store,
      quota
    };
    const original = new MessageService(shared);
    const valet = new ValetMessageService({
      ...shared,
      delegate: original
    });
    const messageService = new RateLimitedMessageService({
      delegate: valet,
      authService: base.authService,
      quota,
      scope: cloudConfig.scope
    });
    const uploadService = new UploadService(shared);
    const garbageCollector = createGarbageCollector({
      ...shared
    });
    return {
      ...base,
      assetService: hybrid,
      messageService,
      cloudServices: {
        uploadService,
        uploadRepository,
        store,
        quota,
        garbageCollector
      },
      close() {
        if (!closing) closing = (async () => {
          try {
            if (redis?.isOpen) redis.destroy();
          } finally {
            try {
              if (!providedStore) await store?.close();
            } finally {
              await base.close();
            }
          }
        })();
        return closing;
      }
    };
  } catch (error) {
    try {
      if (redis?.isOpen) redis.destroy();
    } finally {
      try {
        if (!providedStore) await store?.close();
      } finally {
        await base?.close();
      }
    }
    throw error;
  }
}
module.exports = {
  createCloudDependencies
};
