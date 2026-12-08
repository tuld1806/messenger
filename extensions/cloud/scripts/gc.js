const {
  validateDatabaseUrl
} = require('../../../src/config/env');
const {
  validateScope
} = require('../storage/objectKeys');
function parseGcArgs(args) {
  const result = {
    dryRun: true
  };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--apply') {
      if (!result.dryRun) throw new Error('Duplicate option.');
      result.dryRun = false;
    } else if (['--database-url', '--scope'].includes(key)) {
      const name = key === '--scope' ? 'scope' : 'databaseUrl';
      if (result[name] !== undefined || !args[i + 1]) throw new Error('Missing/duplicate option.');
      result[name] = args[++i];
    } else throw new Error('Unknown option.');
  }
  validateDatabaseUrl(result.databaseUrl);
  validateScope(result.scope);
  return {
    databaseUrl: result.databaseUrl,
    scope: result.scope,
    dryRun: result.dryRun
  };
}
async function main(args = process.argv.slice(2), env = process.env) {
  const options = parseGcArgs(args);
  const {
    loadCloudConfig
  } = require('../config');
  const config = loadCloudConfig(env);
  if (config.variant !== 'combined' || config.scope !== options.scope) throw new Error('GC scope must match explicitly configured CLOUD_SCOPE.');
  const {
    createDatabase
  } = require('../../../src/config/prisma');
  const {
    S3ObjectStore
  } = require('../storage/S3ObjectStore');
  const UploadRepository = require('../storage/UploadRepository');
  const {
    createGarbageCollector
  } = require('../storage/garbageCollect');
  const database = createDatabase({
    databaseUrl: options.databaseUrl
  });
  const store = new S3ObjectStore(config.storage);
  try {
    const [row] = await database.prisma.$queryRaw`SELECT current_database() AS name,current_schema() AS schema`;
    if (row.name !== decodeURIComponent(new URL(options.databaseUrl).pathname.slice(1)) || row.schema !== 'public') throw new Error('GC database/schema mismatch.');
    const uploads = new UploadRepository({
      prisma: database.prisma,
      scope: options.scope
    });
    const collector = createGarbageCollector({
      prisma: database.prisma,
      uploadRepository: uploads,
      store,
      scope: options.scope
    });
    const result = await collector.sweep({
      dryRun: options.dryRun
    });
    if (result.errors.length) process.exitCode = 1;
    return {
      scope: options.scope,
      dryRun: options.dryRun,
      ...result
    };
  } finally {
    store.close();
    await database.close();
  }
}
if (require.main === module) main().then(result => console.log(JSON.stringify(result))).catch(() => {
  console.error('CLOUD_GC_FAILED: explicit database/scope and cloud configuration required.');
  process.exitCode = 1;
});
module.exports = {
  parseGcArgs,
  main
};
