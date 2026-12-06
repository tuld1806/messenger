const fs = require('node:fs/promises');
const path = require('node:path');
const {createDatabase} = require('../../src/config/prisma');
const {sha256, fixtureForSeed, loadManifest, readJson, writeJson, assertConnection} = require('./helpers');

function verifyEvidence(fixture, messages, attempts, memberships) {
  const errors = [];
  const byId = new Map(messages.map(row => [row.id, row]));
  const seedIds = new Set(fixture.messages.map(row => row.id));
  for (const expected of fixture.messages) {
    const actual = byId.get(expected.id);
    if (!actual || ['roomId', 'senderId', 'content', 'sentAt'].some(key => String(actual[key]) !== String(expected[key]))) errors.push(`Fixture message differs: ${expected.id}`);
  }
  const knownUsers = new Set(fixture.users.map(row => row.id));
  const knownRooms = new Set(fixture.rooms.map(row => row.id));
  const allowed = new Set(memberships.filter(row => row.isInRoom && !(row.statusBits & 3) && (row.permissionBits & 1)).map(row => `${row.userId}:${row.roomId}`));
  const confirmed = new Set();
  let success = 0; let indeterminate = 0;
  for (const attempt of attempts) {
    if (!['http', 'socket'].includes(attempt.transport) || !['warmup', 'measure', 'measurement', 'drain'].includes(attempt.phase) || !['success', 'error', 'timeout', 'indeterminate'].includes(attempt.outcome) || !knownUsers.has(attempt.senderId) || !knownRooms.has(attempt.roomId) || !/^[a-f0-9]{64}$/.test(attempt.contentHash || '')) {
      errors.push('Malformed send-attempt evidence.'); continue;
    }
    if (['timeout', 'indeterminate'].includes(attempt.outcome)) indeterminate++;
    if (attempt.outcome === 'success') {
      success++;
      if (!attempt.messageId) errors.push('Successful send lacks a message ID.');
    }
    if (!attempt.messageId) continue;
    if (confirmed.has(attempt.messageId) || seedIds.has(attempt.messageId)) errors.push(`Duplicate or fixture send ID: ${attempt.messageId}`);
    confirmed.add(attempt.messageId);
    const row = byId.get(attempt.messageId);
    if (!row || row.senderId !== attempt.senderId || row.roomId !== attempt.roomId || sha256(row.content) !== attempt.contentHash) errors.push(`Confirmed message missing or mismatched: ${attempt.messageId}`);
    if (!allowed.has(`${attempt.senderId}:${attempt.roomId}`)) errors.push(`Confirmed send has no sending permission: ${attempt.messageId}`);
  }
  const added = messages.filter(row => !seedIds.has(row.id));
  for (const row of added) if (!knownUsers.has(row.senderId) || !allowed.has(`${row.senderId}:${row.roomId}`)) errors.push(`Unauthorized message in database: ${row.id}`);
  const unresolved = added.filter(row => !confirmed.has(row.id));
  if (unresolved.length > indeterminate) errors.push('Database contains more uncorrelated messages than indeterminate send attempts.');
  return {valid: errors.length === 0, errors, attempts: attempts.length, successfulAttempts: success, confirmedIds: confirmed.size, indeterminateAttempts: indeterminate, fixtureMessages: fixture.messages.length, databaseMessages: messages.length, addedMessages: added.length, uncorrelatedDatabaseMessages: unresolved.length, indeterminateOutcome: indeterminate ? 'Unknown outcomes remain indeterminate; aggregate counts do not prove individual success.' : null};
}

async function verify(config, args) {
  const manifest = await loadManifest(config, args);
  if (!['RAN', 'FAILED', 'VERIFIED'].includes(manifest.status)) throw new Error('Run must finish before verification.');
  const fixture = fixtureForSeed(manifest.seed);
  const database = createDatabase({databaseUrl: config.databaseUrl});
  let result;
  try {
    await database.prisma.$connect();
    await assertConnection(database.prisma, config);
    const raw = await fs.readFile(path.join(config.artifactRoot, 'send-attempts.jsonl'), 'utf8');
    const attempts = raw.split('\n').filter(Boolean).map(line => JSON.parse(line));
    const [messages, memberships, users, rooms, sessions, credentials, phaseTimes] = await Promise.all([
      database.prisma.chatMessage.findMany(), database.prisma.roomMembership.findMany(), database.prisma.user.findMany(), database.prisma.chatRoom.findMany(), database.prisma.session.count(), database.prisma.userCredential.count(), readJson(path.join(config.artifactRoot, 'phase-times.json')),
    ]);
    result = verifyEvidence(fixture, messages, attempts, memberships);
    const compareRows = (expected, actual, keys) => expected.length === actual.length && expected.every(row => {
      const other = actual.find(candidate => row.id ? candidate.id === row.id : candidate.roomId === row.roomId && candidate.userId === row.userId);
      return other && keys.every(key => String(other[key]) === String(row[key]));
    });
    if (!compareRows(fixture.users, users, ['id', 'username', 'displayName', 'presence']) || !compareRows(fixture.rooms, rooms, ['id', 'ownerId', 'name', 'motd', 'createdAt', 'isPublic']) || !compareRows(fixture.memberships, memberships, ['roomId', 'userId', 'joinedAt', 'permissionBits', 'statusBits', 'isInRoom']) || sessions !== 100 || credentials !== 100) result.errors.push('Fixture users, rooms, memberships, sessions or credentials changed.');
    if (manifest.fixture.checksum !== fixture.checksum) result.errors.push('Fixture checksum differs from prepared manifest.');
    if (!manifest.runCompleted || !phaseTimes.valid || phaseTimes.status !== 'DONE' || phaseTimes.readyUsers !== manifest.parameters.users || phaseTimes.requestedUsers !== manifest.parameters.users || phaseTimes.measurementSeconds < manifest.parameters.measureSeconds) result.errors.push('Runner phases/readiness were invalid.');
    result.valid = result.errors.length === 0;
    result.status = result.valid ? 'DONE' : 'FAILED'; result.checkedAt = new Date().toISOString(); result.runId = config.runId; result.fixtureChecksum = fixture.checksum;
  } finally { await database.close(); }
  await writeJson(path.join(config.artifactRoot, 'verification.json'), result);
  manifest.status = result.valid ? 'VERIFIED' : 'FAILED'; manifest.verification = result.status;
  await writeJson(path.join(config.artifactRoot, 'manifest.json'), manifest);
  return result;
}

module.exports = {verify, verifyEvidence};
