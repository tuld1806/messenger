const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { createDatabase } = require('../src/config/prisma');
const { validateDatabaseUrl } = require('../src/config/env');
const { BCRYPT_COST, PRESENCE } = require('../src/core/constants');

function seedDatabaseUrl(env) {
  if (env.NODE_ENV !== undefined && !['development', 'test'].includes(env.NODE_ENV)) {
    throw new Error('Development seed requires a development or test environment.');
  }
  const databaseUrl = validateDatabaseUrl(env.SEED_DATABASE_URL, 'SEED_DATABASE_URL');
  const url = new URL(databaseUrl);
  if (!/^\/[a-zA-Z0-9_]+_dev$/.test(decodeURIComponent(url.pathname))
      || (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public')) {
    throw new Error('SEED_DATABASE_URL must target an explicit development database ending in _dev.');
  }
  return databaseUrl;
}

async function seedDevelopment({ env = process.env } = {}) {
  const databaseUrl = seedDatabaseUrl(env);
  const database = createDatabase({ databaseUrl });
  const demos = [
    { username: 'tuandl', displayName: 'Đỗ Tấn Tuấn' },
    { username: 'minhth', displayName: 'Trần Hoàng Minh' },
    { username: 'lanhuong', displayName: 'Nguyễn Lan Hương' },
  ].map((user) => ({ ...user, id: randomUUID(), presence: PRESENCE.OFFLINE }));

  try {
    await database.prisma.$connect();
    const [target] = await database.prisma.$queryRaw`SELECT current_database() AS name, current_schema() AS schema`;
    const expectedDatabase = decodeURIComponent(new URL(databaseUrl).pathname).slice(1);
    if (target.name !== expectedDatabase || target.schema !== 'public') {
      throw new Error('Connected database/schema does not match the explicit development target.');
    }
    const passwordHash = await bcrypt.hash('demo-password-123', BCRYPT_COST);
    await database.prisma.$transaction(async (tx) => {
      for (const demo of demos) {
        const user = await tx.user.upsert({
          where: { username: demo.username }, update: {}, create: demo,
        });
        await tx.userCredential.upsert({
          where: { userId: user.id }, update: {},
          create: { userId: user.id, passwordHash },
        });
      }
    });
    return { userCount: demos.length };
  } finally {
    await database.close();
  }
}

if (require.main === module) {
  seedDevelopment().then(({ userCount }) => {
    console.log(`Development seed complete: ${userCount} demo accounts. Existing accounts were preserved.`);
  }).catch(() => {
    console.error('Development seed failed. Check the explicit SEED_DATABASE_URL and development migrations.');
    process.exitCode = 1;
  });
}

module.exports = { seedDevelopment };
