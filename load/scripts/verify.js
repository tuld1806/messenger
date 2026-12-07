const path = require('node:path');
const {createDatabase} = require('../../src/config/prisma');
const {ROOT, runProcess, fixtureForSeed, loadManifest, readJson, writeJson, assertConnection} = require('./helpers');

function snapshotEvidence(fixture, rows, runNonce, snapshotAt) {
  const errors = [];
  const compare = (expected, actual, keys) => {
    const byKey = new Map(actual.map(row => [row.id || `${row.roomId}:${row.userId}`, row]));
    return expected.length === actual.length && expected.every(row => {
      const other = byKey.get(row.id || `${row.roomId}:${row.userId}`);
      return other && keys.every(key => String(other[key]) === String(row[key]));
    });
  };
  const ids = new Set(fixture.messages.map(row => row.id));
  if (!compare(fixture.messages, rows.messages.filter(row => ids.has(row.id)), ['id','senderId','roomId','content','sentAt'])) errors.push('Fixture messages changed or missing.');
  if (!compare(fixture.users, rows.users, ['id','username','displayName','presence']) || !compare(fixture.rooms, rows.rooms, ['id','ownerId','name','motd','createdAt','isPublic']) || !compare(fixture.memberships, rows.memberships, ['roomId','userId','joinedAt','permissionBits','statusBits','isInRoom']) || rows.sessions !== 100 || rows.credentials !== 100) errors.push('Fixture users, rooms, memberships, sessions or credentials changed.');
  return {snapshotAt,runNonce,fixtureValid:errors.length === 0,errors,fixtureMessages:fixture.messages.length,messages:rows.messages.filter(row => !ids.has(row.id)).map(row => ({id:row.id,senderId:row.senderId,roomId:row.roomId,content:row.content,sentAt:String(row.sentAt)}))};
}

async function snapshotDatabase(config, manifest, filename) {
  const database = createDatabase({databaseUrl:config.databaseUrl});
  try {
    await database.prisma.$connect(); await assertConnection(database.prisma, config);
    const fixture = fixtureForSeed(manifest.seed);
    const [messages,users,rooms,memberships,sessions,credentials] = await Promise.all([database.prisma.chatMessage.findMany(),database.prisma.user.findMany(),database.prisma.chatRoom.findMany(),database.prisma.roomMembership.findMany(),database.prisma.session.count(),database.prisma.userCredential.count()]);
    const capture = await readJson(path.join(config.artifactRoot,'capture-manifest.json'));
    const result = snapshotEvidence(fixture,{messages,users,rooms,memberships,sessions,credentials},capture.runNonce,Number(process.hrtime.bigint()) / 1e9);
    if (manifest.fixture?.checksum !== fixture.checksum) { result.errors.push('Fixture checksum differs from prepared manifest.'); result.fixtureValid=false; }
    await writeJson(path.join(config.artifactRoot,filename),result);
    return result;
  } finally { await database.close(); }
}

async function verify(config, args) {
  const manifest = await loadManifest(config, args);
  if (manifest.measurementVersion !== 2) throw new Error('Only measurement version 2 is supported.');
  if (!['RAN', 'FAILED', 'VERIFIED'].includes(manifest.status)) throw new Error('Run must finish before verification.');
  // Preserve the actual post-shutdown observation for reproducible offline joins.
  await readJson(path.join(config.artifactRoot,'database-after-shutdown.json'));
  await runProcess(config.python,[path.join(ROOT,'load/v2_runner.py'),'--reconcile',config.artifactRoot,'--snapshot',path.join(config.artifactRoot,'database-after-shutdown.json')],{log:path.join(config.artifactRoot,'runner.log')});
  const result = await readJson(path.join(config.artifactRoot,'verification.json'));
  manifest.status = result.valid ? 'VERIFIED' : 'FAILED'; manifest.verification = result.valid ? 'DONE' : 'FAILED';
  await writeJson(path.join(config.artifactRoot,'manifest.json'),manifest);
  return result;
}

module.exports = {verify, snapshotEvidence, snapshotDatabase};
