const { execFile } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const { createDatabase } = require('../../src/config/prisma');
const { validateDatabaseUrl } = require('../../src/config/env');

const execFileAsync = promisify(execFile);
const guardedClients = new WeakMap();

function testDatabaseUrl() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Database tests cannot run in production.');
  }
  const databaseUrl = validateDatabaseUrl(process.env.TEST_DATABASE_URL, 'TEST_DATABASE_URL');
  const url = new URL(databaseUrl);
  if (!/^\/[a-zA-Z0-9_]+_test$/.test(decodeURIComponent(url.pathname))
      || (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public')) {
    throw new Error('TEST_DATABASE_URL must explicitly target a database ending in _test.');
  }
  return databaseUrl;
}

async function resetDatabase(prisma) {
  const expectedDatabase = guardedClients.get(prisma);
  if (!expectedDatabase) {
    throw new Error('Refusing to reset a client not created for an explicit test database.');
  }
  await verifyTestConnection(prisma, expectedDatabase);
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE public.chat_message_attachments,
    public.chat_messages, public.room_memberships, public.chat_rooms,
    public.attachment_assets, public.sessions, public.user_credentials, public.users CASCADE`);
}

async function verifyTestConnection(prisma, expectedDatabase) {
  const [row] = await prisma.$queryRaw`SELECT current_database() AS name, current_schema() AS schema`;
  if (row.name !== expectedDatabase || row.schema !== 'public') {
    throw new Error('Connected database/schema does not match the explicit test target.');
  }
}

async function createTestDatabase() {
  const databaseUrl = testDatabaseUrl();
  const expectedDatabase = decodeURIComponent(new URL(databaseUrl).pathname).slice(1);
  const database = createDatabase({ databaseUrl });
  try {
    await database.prisma.$connect();
    await verifyTestConnection(database.prisma, expectedDatabase);
    const cliPath = path.join(path.dirname(require.resolve('prisma/package.json')), 'build/index.js');
    await execFileAsync(process.execPath, [cliPath, 'migrate', 'deploy'], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, DATABASE_URL: databaseUrl },
      timeout: 60000,
    });
    guardedClients.set(database.prisma, expectedDatabase);
    return { ...database, reset: () => resetDatabase(database.prisma) };
  } catch (error) {
    await database.close();
    throw error;
  }
}

module.exports = { createTestDatabase, resetDatabase };
