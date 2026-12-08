const http = require('node:http');
const {
  loadConfig
} = require('../../src/config/env');
const {
  loadCloudConfig
} = require('./config');
const {
  startServer
} = require('../../src/server');
async function startCloudServer({
  variant,
  env = process.env,
  config,
  dependencies,
  logger = console,
  host
} = {}) {
  const selected = variant === undefined ? env.CLOUD_VARIANT || 'baseline' : variant;
  if (!['baseline', 'combined'].includes(selected)) throw new Error('Invalid or missing configuration: CLOUD_VARIANT');
  const resolvedConfig = config || loadConfig(env);
  if (selected === 'baseline') return startServer({
    config: resolvedConfig,
    env,
    dependencies,
    logger,
    host
  });
  const cloudConfig = dependencies ? null : loadCloudConfig({
    ...env,
    CLOUD_VARIANT: selected
  });
  const {
    createCloudDependencies
  } = require('./dependencies');
  const {
    createCloudApp
  } = require('./app');
  const {
    createRealtime
  } = require('../../src/realtime');
  const resolved = dependencies || (await createCloudDependencies({
    config: resolvedConfig,
    cloudConfig,
    logger
  }));
  let server, realtime, closing;
  function shutdown() {
    if (!closing) closing = (async () => {
      try {
        if (realtime) {
          const timer = setTimeout(() => server?.closeAllConnections(), 10000);
          timer.unref();
          try {
            await realtime.close();
          } finally {
            clearTimeout(timer);
          }
        }
        if (server?.listening) await new Promise((resolve, reject) => {
          const timer = setTimeout(() => server.closeAllConnections(), 10000);
          timer.unref();
          server.close(error => {
            clearTimeout(timer);
            error ? reject(error) : resolve();
          });
          server.closeIdleConnections();
        });
      } finally {
        await resolved.close();
      }
      logger.info?.('server_stopped');
    })();
    return closing;
  }
  try {
    await resolved.prisma.$connect();
    const app = createCloudApp({
      config: resolvedConfig,
      dependencies: resolved,
      logger
    });
    server = http.createServer(app);
    realtime = createRealtime({
      server,
      config: resolvedConfig,
      ...resolved,
      logger
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(resolvedConfig.port, host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    logger.info?.('server_started', {
      variant: selected,
      port: server.address().port,
      nodeEnv: resolvedConfig.nodeEnv
    });
    return {
      app,
      server,
      io: realtime.io,
      dependencies: resolved,
      shutdown
    };
  } catch (error) {
    await shutdown();
    throw error;
  }
}
if (require.main === module) {
  require('dotenv').config({
    quiet: true
  });
  startCloudServer().then(({
    shutdown
  }) => {
    const stop = () => shutdown().catch(() => {
      console.error('CLOUD_SHUTDOWN_FAILED');
      process.exitCode = 1;
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }).catch(error => {
    console.error('CLOUD_STARTUP_FAILED:', error.message.startsWith('Invalid or missing configuration: ') ? error.message : 'Check database, Redis, storage and migration configuration.');
    process.exitCode = 1;
  });
}
module.exports = {
  startCloudServer
};
