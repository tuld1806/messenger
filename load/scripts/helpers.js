const fs = require('node:fs/promises');
const syncFs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn, execFileSync} = require('node:child_process');
const {validateDatabaseUrl} = require('../../src/config/env');

const ROOT = path.resolve(__dirname, '../..');
const SCENARIOS = ['read-api', 'shared-rooms-chat', 'hot-room-chat'];
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const publicDatabase = url => ({host: url.hostname, port: Number(url.port || 5432), name: decodeURIComponent(url.pathname).slice(1), user: decodeURIComponent(url.username)});

function parseArgs(action, argv) {
  const allowed = {
    prepare: ['environment', 'run-id', 'seed', 'measurement-version'],
    run: ['environment', 'run-id', 'seed', 'scenario', 'users', 'spawn-rate', 'warmup-seconds', 'measure-seconds', 'timeout-seconds', 'measurement-version', 'workers', 'observation-seconds', 'kind'],
    verify: ['environment', 'run-id', 'seed'], report: ['environment', 'run-id', 'seed'], cleanup: ['environment', 'run-id', 'seed'],
  }[action];
  if (!allowed) throw new Error('Expected action: prepare, run, verify, report or cleanup.');
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const item = argv[i];
    if (!item.startsWith('--') || !allowed.includes(item.slice(2)) || Object.hasOwn(args, item.slice(2))) throw new Error(`Unknown or duplicate argument: ${item.startsWith('--') ? item.split('=')[0] : '(positional)'}`);
    const name = item.slice(2);
    if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error(`Missing value: --${name}`);
    args[name] = argv[++i];
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(args['run-id'] || '')) throw new Error('--run-id must contain 1..80 lowercase letters, digits, hyphens or underscores.');
  if (args.environment !== undefined && !['local', 'kaggle'].includes(args.environment)) throw new Error('--environment must be local or kaggle.');
  if (['prepare', 'run'].includes(action) && !args.environment) throw new Error('--environment is required.');
  if (action === 'prepare' && args.seed === undefined) throw new Error('--seed is required.');
  if (args.seed !== undefined) args.seed = numberArgument(args.seed, '--seed', 0, 4294967295);
  if (['prepare', 'run'].includes(action)) args['measurement-version'] = numberArgument(args['measurement-version'] ?? '2', '--measurement-version', 2, 2);
  if (action === 'run') {
    args.kind ??= 'baseline';
    if (!['smoke','calibration','baseline'].includes(args.kind)) throw new Error('--kind must be smoke, calibration or baseline.');
    args.scenario ??= args.kind === 'calibration' ? 'hot-room-chat' : undefined;
    const defaults = {users: args.kind === 'smoke' ? 3 : 100, 'spawn-rate':5, 'warmup-seconds':args.kind === 'smoke' ? 2 : args.kind === 'calibration' ? 15 : 60, 'measure-seconds':args.kind === 'smoke' ? 5 : args.kind === 'calibration' ? 30 : 180, workers:2, 'timeout-seconds':5, 'observation-seconds':30};
    for (const [key,value] of Object.entries(defaults)) args[key] = numberArgument(String(args[key] ?? value), `--${key}`, key === 'warmup-seconds' ? 0 : 1, key === 'users' ? 100 : 86400);
    if (!SCENARIOS.includes(args.scenario)) throw new Error('--scenario is required and must name a supported workload.');
    if (args.workers !== 2 || args['timeout-seconds'] !== 5 || args['observation-seconds'] !== 30 || args['spawn-rate'] !== 5) throw new Error('v2 requires two workers, spawn rate 5, response deadline 5 and observation horizon 30.');
    if (args.users < 3) throw new Error('v2 requires at least three users across two workers.');
    if (args.kind === 'calibration' && (args.users !== 100 || args.scenario !== 'hot-room-chat' || args['warmup-seconds'] !== 15 || args['measure-seconds'] !== 30)) throw new Error('Calibration requires hot-room-chat 100 users, warmup 15 and measurement 30.');
    if (args.kind === 'baseline' && (![50,100].includes(args.users) || args['warmup-seconds'] !== 60 || args['measure-seconds'] !== 180)) throw new Error('v2 baseline requires 50/100 users, warmup 60 and measurement 180.');
    return args;
  }
  return args;
}

function numberArgument(raw, name, min, max) {
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min || Number(raw) > max) throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  return Number(raw);
}

function validateConfig(env, runId) {
  if (env.NODE_ENV === 'production') throw new Error('Load tooling refuses NODE_ENV=production.');
  const databaseUrl = validateDatabaseUrl(env.LOAD_DATABASE_URL, 'LOAD_DATABASE_URL');
  const url = new URL(databaseUrl);
  if (!/^\/[a-zA-Z0-9_]+_load$/.test(decodeURIComponent(url.pathname)) || [...url.searchParams.keys()].some(key => key !== 'schema') || (url.searchParams.has('schema') && url.searchParams.get('schema') !== 'public')) throw new Error('LOAD_DATABASE_URL must explicitly target a public database ending in _load.');
  const roots = ['LOAD_UPLOAD_ROOT', 'LOAD_ARTIFACT_ROOT'].map(name => {
    const value = env[name];
    if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0') || path.resolve(value) === path.parse(value).root || path.resolve(value) === ROOT) throw new Error(`${name} must be an explicit absolute directory outside the repository root itself.`);
    return path.resolve(value);
  });
  if (roots[0] === roots[1] || roots[0].startsWith(`${roots[1]}${path.sep}`) || roots[1].startsWith(`${roots[0]}${path.sep}`)) throw new Error('Load upload and artifact roots must be separate, non-nested directories.');
  if (typeof env.LOAD_PYTHON !== 'string' || !path.isAbsolute(env.LOAD_PYTHON) || env.LOAD_PYTHON.includes('\0')) throw new Error('LOAD_PYTHON must name an explicit absolute Python executable.');
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(runId || '')) throw new Error('Invalid run identifier.');
  const database = publicDatabase(url);
  const targetHash = sha256(JSON.stringify(database));
  const config = {databaseUrl, database, targetHash, uploadBase: roots[0], artifactBase: roots[1], uploadRoot: path.join(roots[0], runId), artifactRoot: path.join(roots[1], runId), python: env.LOAD_PYTHON, postgresPid: /^\d+$/.test(env.LOAD_POSTGRES_PID || '') && Number(env.LOAD_POSTGRES_PID) > 1 ? Number(env.LOAD_POSTGRES_PID) : null, runId, projectName: `messenger-load-${sha256(`${roots[1]}:${targetHash}:${runId}`).slice(0, 16)}`};
  return config;
}

async function noSymlinkPath(target) {
  const resolved = path.resolve(target);
  let part = path.parse(resolved).root;
  for (const segment of resolved.slice(part.length).split(path.sep).filter(Boolean)) {
    part = path.join(part, segment);
    try { if ((await fs.lstat(part)).isSymbolicLink()) throw new Error('Load paths must not contain symbolic links.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}

async function writeJson(file, value, privateFile = false) {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {mode: privateFile ? 0o600 : 0o644, flag:'wx'});
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, {force:true}); }
}

async function readJson(file) { return JSON.parse(await fs.readFile(file, 'utf8')); }

async function loadManifest(config, args = {}) {
  await Promise.all([noSymlinkPath(config.artifactRoot), noSymlinkPath(config.uploadRoot)]);
  const manifest = await readJson(path.join(config.artifactRoot, 'manifest.json'));
  if (manifest.runId !== config.runId || manifest.targetHash !== config.targetHash || manifest.uploadRoot !== config.uploadRoot || manifest.artifactRoot !== config.artifactRoot || manifest.projectName !== config.projectName) throw new Error('Run manifest does not match the explicit load database and roots.');
  if (args.environment && args.environment !== manifest.environment) throw new Error('--environment differs from the prepared run.');
  if (args.seed !== undefined && args.seed !== manifest.seed) throw new Error('--seed differs from the prepared run.');
  return manifest;
}

function seededUuid(seed, key) {
  const bytes = crypto.createHash('sha256').update(`messenger-load-v1:${seed}:${key}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function fixtureForSeed(seed) {
  const epoch = 1700000000000 + seed;
  const users = Array.from({length: 100}, (_, i) => ({id: seededUuid(seed, `user:${i}`), username: `load_${seed}_${String(i).padStart(3, '0')}`, displayName: `Load user ${i}`, presence: 'ONLINE'}));
  const rooms = Array.from({length: 11}, (_, i) => ({id: seededUuid(seed, `room:${i}`), ownerId: users[i < 10 ? i : 0].id, name: i < 10 ? `Shared room ${i}` : 'Hot room', motd: 'Deterministic load fixture', createdAt: BigInt(epoch + i), isPublic: true}));
  const memberships = [];
  for (let i = 0; i < users.length; i++) {
    for (const room of [rooms[i % 10], rooms[10]]) memberships.push({roomId: room.id, userId: users[i].id, joinedAt: BigInt(epoch + 100 + i), permissionBits: room.ownerId === users[i].id ? 255 : 3, statusBits: 0, isInRoom: true});
  }
  const messages = rooms.flatMap((room, r) => Array.from({length: 1000}, (_, i) => ({id: seededUuid(seed, `message:${r}:${i}`), roomId: room.id, senderId: users[r < 10 ? r + (i % 10) * 10 : i % 100].id, sentAt: BigInt(epoch + 1000 + Math.floor(i / 5)), content: `Fixture history ${seed} room ${r} message ${i} `.padEnd(128, 'x')})));
  const checksum = sha256(JSON.stringify({users, rooms, memberships, messages}, (_, value) => typeof value === 'bigint' ? value.toString() : value));
  return {users, rooms, memberships, messages, checksum, epoch};
}

function sourceChecksum(repository = ROOT) {
  const files = [];
  const runtimeExtensions = new Set(['.js', '.py', '.json', '.html', '.css', '.prisma', '.sql', '.ts', '.yaml', '.yml', '.lock', '.in', '.sh']);
  const excluded = new Set(['node_modules', '__pycache__', '.venv', 'venv', '.git']);
  function visit(relative) {
    const directory = path.join(repository, relative);
    if (!syncFs.existsSync(directory)) return;
    for (const entry of syncFs.readdirSync(directory, {withFileTypes: true})) {
      const child = path.join(relative, entry.name);
      if (entry.isDirectory() && !excluded.has(entry.name)) visit(child);
      else if (entry.isFile() && (entry.name === 'Dockerfile' || runtimeExtensions.has(path.extname(entry.name)))) files.push(child);
    }
  }
  for (const directory of ['src', 'public', 'prisma', 'load']) visit(directory);
  for (const filename of ['package.json', 'package-lock.json', 'Dockerfile', 'compose.yaml', 'prisma.config.ts']) if (syncFs.existsSync(path.join(repository, filename))) files.push(filename);
  const digest = crypto.createHash('sha256');
  for (const filename of files.sort()) {
    const bytes = syncFs.readFileSync(path.join(repository, filename));
    digest.update(`${filename.split(path.sep).join('/')}\0${bytes.length}\0`); digest.update(bytes);
  }
  return digest.digest('hex');
}

function metadata() {
  function git(args) { try { return execFileSync('git', args, {cwd: ROOT, encoding: 'utf8'}).trim(); } catch { return null; } }
  return {commit: git(['rev-parse', 'HEAD']), dirty: Boolean(git(['status', '--porcelain'])), sourceChecksum: sourceChecksum(), sourceChecksumAlgorithm: 'sha256-path-bytes-v1', node: process.version, os: {platform: os.platform(), release: os.release(), architecture: os.arch(), cpus: os.availableParallelism(), ramBytes: os.totalmem()}, versions: {prisma: require('@prisma/client/package.json').version, socketIo: require('socket.io/package.json').version}, createdAt: new Date().toISOString()};
}

function successfulShutdown(status) {
  return Boolean(status && status.forced === false && status.exitCode === 0 && status.signal === null);
}

async function runProcess(command, args, {env = process.env, log, timeout = 120000, onSpawn} = {}) {
  const handle = log ? await fs.open(log, 'a') : null;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(command, args, {cwd: ROOT, env, stdio: ['ignore', handle ? handle.fd : 'pipe', handle ? handle.fd : 'pipe']});
      onSpawn?.(child);
      let output = '';
      if (!handle) { child.stdout.on('data', data => { output = (output + data).slice(-50000); }); child.stderr.on('data', data => { output = (output + data).slice(-50000); }); }
      const timer = setTimeout(() => child.kill('SIGTERM'), timeout);
      const killTimer = setTimeout(() => child.kill('SIGKILL'), timeout + 10000);
      child.once('error', error => { clearTimeout(timer); clearTimeout(killTimer); reject(new Error(`Could not start ${path.basename(command)} (${error.code || 'spawn error'}).`)); });
      child.once('close', code => { clearTimeout(timer); clearTimeout(killTimer); code === 0 ? resolve(output) : reject(new Error(`${path.basename(command)} exited unsuccessfully (${code}); inspect run logs.`)); });
    });
  } finally { await handle?.close(); }
}

function composeEnv(config) {
  const url = new URL(config.databaseUrl);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('Local Compose LOAD_DATABASE_URL must use a loopback hostname.');
  if (!url.username || !url.password) throw new Error('Local Compose requires explicit database user and password.');
  if (decodeURIComponent(url.username) === 'messenger_load_admin' || decodeURIComponent(url.username).startsWith('pg_')) throw new Error('Local load role must differ from internal PostgreSQL administration roles.');
  const internal = new URL(config.databaseUrl); internal.hostname = 'db'; internal.port = '5432';
  return {...process.env, LOAD_COMPOSE_DATABASE: config.database.name, LOAD_COMPOSE_USER: config.database.user, LOAD_COMPOSE_PASSWORD: decodeURIComponent(url.password), LOAD_COMPOSE_DB_PORT: String(config.database.port), LOAD_COMPOSE_DATABASE_URL: internal.href, LOAD_COMPOSE_UPLOAD_ROOT: config.uploadRoot, LOAD_COMPOSE_ARTIFACT_ROOT: config.artifactRoot};
}

function compose(config, args, options = {}) {
  return runProcess('docker', ['compose', '--env-file', '/dev/null', '-f', path.join(ROOT, 'load/compose.yaml'), '-p', config.projectName, ...args], {env: composeEnv(config), log: path.join(config.artifactRoot, 'runner.log'), ...options});
}

async function assertConnection(prisma, config) {
  const [row] = await prisma.$queryRaw`SELECT current_database() AS name, current_schema() AS schema`;
  if (row.name !== config.database.name || row.schema !== 'public') throw new Error('Connected database/schema differs from the explicit load target.');
}

module.exports = {ROOT, SCENARIOS, sha256, parseArgs, validateConfig, noSymlinkPath, writeJson, readJson, loadManifest, seededUuid, fixtureForSeed, sourceChecksum, metadata, successfulShutdown, runProcess, composeEnv, compose, assertConnection};
