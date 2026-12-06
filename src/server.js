const http = require('node:http');
const createApp = require('./app');
const {loadConfig} = require('./config/env');
const {createDependencies} = require('./dependencies');
const {createRealtime} = require('./realtime');

async function startServer({env = process.env, config = loadConfig(env), dependencies, logger = console, host} = {}) {
  const resolved = dependencies || createDependencies({config, logger});
  let server;
  let realtime;
  let shutdownPromise;
  const shutdown = () => {
    if (!shutdownPromise) shutdownPromise = (async () => {
      try {
        if (realtime) {
          const deadline = setTimeout(() => server.closeAllConnections(), 10000);
          deadline.unref();
          try { await realtime.close(); } finally { clearTimeout(deadline); }
        }
        if (server && server.listening) {
          await new Promise((resolve, reject) => {
            const deadline = setTimeout(() => server.closeAllConnections(), 10000);
            deadline.unref();
            server.close((error) => {
              clearTimeout(deadline);
              error ? reject(error) : resolve();
            });
            server.closeIdleConnections();
          });
        }
      } finally {
        await resolved.close();
      }
      logger.info('server_stopped');
    })();
    return shutdownPromise;
  };
  try {
    await resolved.prisma.$connect();
    const app = createApp({config, ...resolved, logger});
    server = http.createServer(app);
    realtime = createRealtime({server, config, ...resolved, logger});
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, host, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    logger.info('server_started', {port: server.address().port, nodeEnv: config.nodeEnv});
    return {app, server, io: realtime.io, dependencies: resolved, shutdown};
  } catch (error) {
    await shutdown();
    throw error;
  }
}

if (require.main === module) {
  require('dotenv').config({quiet: true});
  startServer().then(({shutdown}) => {
    const stop = () => shutdown().catch(() => {
      console.error('shutdown_failed');
      process.exitCode = 1;
    });
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  }).catch((error) => {
    const message = error.message.startsWith('Invalid or missing configuration: ') ? error.message : 'Database connection or HTTP startup failed.';
    console.error('startup_failed:', message);
    process.exitCode = 1;
  });
}

module.exports = {startServer};
