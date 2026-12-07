const fs = require('node:fs/promises');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const bcrypt = require('bcryptjs');
const {createDatabase} = require('../../src/config/prisma');
const {BCRYPT_COST} = require('../../src/core/constants');
const {noSymlinkPath, writeJson, fixtureForSeed, metadata, runProcess, compose, assertConnection} = require('./helpers');

async function prepare(config, args) {
  if (args['measurement-version'] !== undefined && args['measurement-version'] !== 2) throw new Error('Only measurement version 2 is supported.');
  await Promise.all([noSymlinkPath(config.uploadRoot), noSymlinkPath(config.artifactRoot)]);
  await fs.mkdir(config.artifactBase, {recursive: true});
  await fs.mkdir(config.uploadBase, {recursive: true});
  // mkdir without recursive is the run ownership claim: a second prepare never resets an existing run.
  await fs.mkdir(config.artifactRoot);
  const manifest = {...metadata(), version: 2, measurementVersion: 2, runId: config.runId, environment: args.environment, seed: args.seed, targetHash: config.targetHash, database: config.database, uploadRoot: config.uploadRoot, artifactRoot: config.artifactRoot, projectName: config.projectName, transport: 'websocket', poolMax: 10, status: 'PREPARING', containers: args.environment === 'local' ? {project: config.projectName, services: ['db']} : null};
  await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
  let database;
  try {
    await fs.mkdir(config.uploadRoot);
    await fs.chmod(config.uploadRoot, 0o777);
    await fs.writeFile(path.join(config.uploadRoot, '.messenger-load-owner.json'), JSON.stringify({runId: config.runId, targetHash: config.targetHash}), {mode: 0o600});
    if (args.environment === 'local') await compose(config, ['up', '-d', '--wait', '--wait-timeout', '90', 'db']);
    const cliPath = path.join(path.dirname(require.resolve('prisma/package.json')), 'build/index.js');
    await runProcess(process.execPath, [cliPath, 'migrate', 'deploy'], {env: {...process.env, DATABASE_URL: config.databaseUrl}, log: path.join(config.artifactRoot, 'runner.log')});
    database = createDatabase({databaseUrl: config.databaseUrl});
    await database.prisma.$connect();
    await assertConnection(database.prisma, config);
    const fixture = fixtureForSeed(args.seed);
    const now = BigInt(Date.now());
    const sessions = fixture.users.map(user => ({id: randomUUID(), userId: user.id, createdAt: now, expiresAt: now + 86400000n}));
    const passwordHash = await bcrypt.hash(`load-fixture-${args.seed}`, BCRYPT_COST);
    await database.prisma.$transaction(async tx => {
      // Serialize concurrent prepare attempts before inspecting emptiness.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(1876403221)`;
      const counts = await Promise.all(['user', 'chatRoom', 'chatMessage', 'attachmentAsset', 'session', 'roomMembership', 'userCredential', 'chatMessageAttachment'].map(model => tx[model].count()));
      if (counts.some(Boolean)) throw new Error('Load prepare requires an empty migrated load database; cleanup the previous owned fixture first.');
      await tx.user.createMany({data: fixture.users});
      await tx.userCredential.createMany({data: fixture.users.map(user => ({userId: user.id, passwordHash}))});
      await tx.session.createMany({data: sessions});
      await tx.chatRoom.createMany({data: fixture.rooms});
      await tx.roomMembership.createMany({data: fixture.memberships});
      for (let i = 0; i < fixture.messages.length; i += 1000) await tx.chatMessage.createMany({data: fixture.messages.slice(i, i + 1000)});
    }, {timeout: 60000});
    const summary = {seed: args.seed, checksum: fixture.checksum, userCount: 100, sessionCount: 100, sharedRoomCount: 10, hotRoomCount: 1, membershipCount: 200, messagesPerRoom: 1000, messageCount: 11000, payloadCodePoints: 128, deterministicEpoch: fixture.epoch, checksumExcludes: ['credential hashes', 'opaque session tokens and live session times']};
    const runtime = {host: 'http://127.0.0.1:3004', users: fixture.users.map((user, i) => ({id: user.id, sessionId: sessions[i].id, roomId: fixture.rooms[i % 10].id})), hotRoomId: fixture.rooms[10].id, rooms: fixture.rooms.map((room, i) => ({id: room.id, cursorMessageId: fixture.messages[i * 1000 + 500].id})), seed: args.seed, runId: config.runId, fixture: {checksum: fixture.checksum, messageCount: fixture.messages.length}};
    await writeJson(path.join(config.artifactRoot, 'runtime.json'), runtime, true);
    await writeJson(path.join(config.artifactRoot, 'fixture-summary.json'), summary);
    Object.assign(manifest, {status: 'PREPARED', fixture: summary, fixtureIds: {users: fixture.users.map(row => row.id), rooms: fixture.rooms.map(row => row.id)}, preparedAt: new Date().toISOString()});
    const [pg] = await database.prisma.$queryRaw`SELECT version() AS version`;
    manifest.versions.postgresql = pg.version;
    await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
    return manifest;
  } catch (error) {
    manifest.status = 'FAILED'; manifest.failure = 'Preparation failed; inspect runner.log and guarded cleanup before retrying with a new run ID.';
    await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
    throw error;
  } finally { await database?.close(); }
}

module.exports = {prepare};
