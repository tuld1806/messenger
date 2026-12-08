const {
  Pool
} = require('pg');
const fs = require('node:fs/promises');
const path = require('node:path');
const {
  createHash
} = require('node:crypto');
const {
  validateDatabaseUrl
} = require('../../../src/config/env');
async function applyMigrations({
  databaseUrl
} = {}) {
  validateDatabaseUrl(databaseUrl);
  const expected = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
  const sql = await fs.readFile(path.join(__dirname, '../sql/001-uploads.sql'), 'utf8');
  const checksum = createHash('sha256').update(sql).digest('hex');
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 5000
  });
  let client;
  try {
    client = await pool.connect();
    const {
      rows: [row]
    } = await client.query('SELECT current_database() AS name,current_schema() AS schema');
    if (row.name !== expected || row.schema !== 'public') throw new Error('Migration target database/schema mismatch.');
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('messenger-cloud-migrations'))");
    await client.query('CREATE SCHEMA IF NOT EXISTS cloud_extensions');
    await client.query('CREATE TABLE IF NOT EXISTS cloud_extensions.schema_versions(version integer PRIMARY KEY,checksum varchar(64) NOT NULL,applied_at timestamptz NOT NULL DEFAULT now())');
    const {
      rows
    } = await client.query('SELECT checksum FROM cloud_extensions.schema_versions WHERE version=1');
    if (rows.length && rows[0].checksum !== checksum) throw new Error('Applied extension migration checksum mismatch.');
    if (!rows.length) {
      await client.query(sql);
      await client.query('INSERT INTO cloud_extensions.schema_versions(version,checksum) VALUES(1,$1)', [checksum]);
    }
    await client.query('COMMIT');
    return {
      version: 1,
      applied: rows.length === 0
    };
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client?.release();
    await pool.end();
  }
}
async function main(args = process.argv.slice(2)) {
  if (args.length !== 2 || args[0] !== '--database-url') throw new Error('Usage: migrate.js --database-url <explicit PostgreSQL URL>');
  return applyMigrations({
    databaseUrl: args[1]
  });
}
if (require.main === module) main().then(result => console.log(JSON.stringify(result))).catch(() => {
  console.error('CLOUD_MIGRATION_FAILED: check explicit target, connectivity and migration version.');
  process.exitCode = 1;
});
module.exports = {
  applyMigrations,
  main
};
