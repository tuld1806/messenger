const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');
const { validateDatabaseUrl } = require('./env');

function createDatabase({ databaseUrl } = {}) {
  validateDatabaseUrl(databaseUrl);

  const pool = new Pool({
    connectionString: databaseUrl,
    max: 10,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
  });
  const adapter = new PrismaPg(pool, { disposeExternalPool: false });
  const prisma = new PrismaClient({ adapter });
  let closing;

  function close() {
    if (!closing) {
      closing = (async () => {
        try {
          await prisma.$disconnect();
        } finally {
          await pool.end();
        }
      })();
    }
    return closing;
  }

  return { prisma, close };
}

module.exports = { createDatabase };
