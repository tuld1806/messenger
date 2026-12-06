const fs = require('node:fs/promises');
const path = require('node:path');
const {createDatabase} = require('../../src/config/prisma');
const {loadManifest, readJson, writeJson, fixtureForSeed, compose, runProcess, assertConnection} = require('./helpers');

async function cleanup(config, args) {
  const manifest = await loadManifest(config, args);
  if (manifest.cleanedAt) return manifest;
  try { await fs.access(path.join(config.artifactRoot, '.run.lock')); throw new Error('Refusing cleanup while the run ownership lock exists.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const owner = await readJson(path.join(config.uploadRoot, '.messenger-load-owner.json'));
  if (owner.runId !== config.runId || owner.targetHash !== config.targetHash) throw new Error('Upload ownership marker does not match the load run.');
  if (manifest.environment === 'local') await compose(config, ['stop', 'app', 'locust']);
  if (manifest.fixtureIds) {
    const fixture = fixtureForSeed(manifest.seed);
    if (manifest.fixture.checksum !== fixture.checksum || JSON.stringify(manifest.fixtureIds.users) !== JSON.stringify(fixture.users.map(row => row.id)) || JSON.stringify(manifest.fixtureIds.rooms) !== JSON.stringify(fixture.rooms.map(row => row.id))) throw new Error('Fixture identity does not match the guarded run.');
    const database = createDatabase({databaseUrl: config.databaseUrl});
    try {
      await database.prisma.$connect(); await assertConnection(database.prisma, config);
      await database.prisma.$transaction(async tx => {
        const users = await tx.user.findMany({where: {id: {in: manifest.fixtureIds.users}}, select: {id: true, username: true}});
        if (users.some(user => fixture.users.find(row => row.id === user.id)?.username !== user.username)) throw new Error('Database fixture ownership changed; cleanup refused.');
        const foreignRooms = await tx.chatRoom.count({where: {ownerId: {in: manifest.fixtureIds.users}, id: {notIn: manifest.fixtureIds.rooms}}});
        const foreignMessages = await tx.chatMessage.count({where: {senderId: {in: manifest.fixtureIds.users}, roomId: {notIn: manifest.fixtureIds.rooms}}});
        const outsiderMessages = await tx.chatMessage.count({where: {roomId: {in: manifest.fixtureIds.rooms}, senderId: {notIn: manifest.fixtureIds.users}}});
        const outsiderMemberships = await tx.roomMembership.count({where: {roomId: {in: manifest.fixtureIds.rooms}, userId: {notIn: manifest.fixtureIds.users}}});
        if (foreignRooms || foreignMessages || outsiderMessages || outsiderMemberships) throw new Error('Data outside the owned fixture would be affected; cleanup refused.');
        await tx.chatRoom.deleteMany({where: {id: {in: manifest.fixtureIds.rooms}}});
        await tx.user.deleteMany({where: {id: {in: manifest.fixtureIds.users}}});
      }, {timeout: 60000});
    } finally { await database.close(); }
  }
  if (manifest.environment === 'local') {
    await compose(config, ['down', '--remove-orphans']);
    const volume = `${config.projectName}_load_database`;
    const inspect = JSON.parse(await runProcess('docker', ['volume', 'inspect', volume]));
    if (inspect.length !== 1 || inspect[0].Labels?.['com.docker.compose.project'] !== config.projectName || inspect[0].Labels?.['com.docker.compose.volume'] !== 'load_database') throw new Error('Database volume ownership did not match the run.');
    await runProcess('docker', ['volume', 'rm', volume], {log: path.join(config.artifactRoot, 'runner.log')});
  }
  await fs.rm(config.uploadRoot, {recursive: true});
  await fs.rm(path.join(config.artifactRoot, 'runtime.json'), {force: true});
  manifest.cleanedAt = new Date().toISOString();
  await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
  return manifest;
}

module.exports = {cleanup};
