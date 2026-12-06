const path = require('node:path');
const {createTestDatabase} = require('../helpers/database');
const {createDependencies} = require('../../src/dependencies');
const {startServer} = require('../../src/server');

async function main() {
  if (!process.env.TEST_UPLOAD_ROOT || path.resolve(process.env.TEST_UPLOAD_ROOT) === path.resolve(process.env.UPLOAD_ROOT || './storage')) {
    throw new Error('E2E requires a separate explicit TEST_UPLOAD_ROOT.');
  }
  const database = await createTestDatabase();
  await database.reset();
  const config = {
    nodeEnv: 'test', port: 3103, databaseUrl: process.env.TEST_DATABASE_URL,
    sessionTtlSeconds: 86400, uploadRoot: path.resolve(process.env.TEST_UPLOAD_ROOT), corsOrigins: [],
  };
  const dependencies = createDependencies({config, database});
  const {shutdown} = await startServer({config, dependencies});
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown().catch(() => { process.exitCode = 1; }));
}
main().catch(() => { console.error('e2e_server_start_failed'); process.exitCode = 1; });
