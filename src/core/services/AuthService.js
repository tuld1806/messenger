const bcrypt = require('bcryptjs');
const AppError = require('../errors/AppError');
const { PRESENCE, BCRYPT_COST } = require('../constants');
const { toSafeNumber, toUserDTO } = require('../dto');
const { validateRegister, validateLogin } = require('../validation');
const createServiceSupport = require('./serviceSupport');

class AuthService {
  constructor(options) { this.dependencies = createServiceSupport(options); }

  async register(input) {
    const { username, password, displayName } = validateRegister(input);
    const d = this.dependencies;
    const id = d.createId();
    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    try {
      const user = await d.transactions(async client => {
        const created = await d.userRepository.create({
          id, username, displayName, avatarPath: null, presence: PRESENCE.OFFLINE, statusText: null,
        }, client);
        await d.userRepository.createCredential(id, passwordHash, client);
        return created;
      });
      return toUserDTO(user);
    } catch (error) {
      if (error.code === 'P2002' && await d.userRepository.findByUsername(username)) {
        throw new AppError('USERNAME_TAKEN', 'The username is already in use.', 409);
      }
      throw error;
    }
  }

  async login(input) {
    const { username, password } = validateLogin(input);
    const d = this.dependencies;
    const user = await d.userRepository.findByUsername(username);
    const credential = user && await d.userRepository.findCredential(user.id);
    if (!credential || !await bcrypt.compare(password, credential.passwordHash)) {
      throw new AppError('INVALID_CREDENTIALS', 'The username or password is incorrect.', 401);
    }
    const sessionId = d.createId();
    const createdAt = d.now();
    const expiresAt = toSafeNumber(createdAt + d.sessionTtlSeconds * 1000);
    const result = await d.transactions(async client => {
      const current = await d.userRepository.lock(user.id, client);
      if (!current) throw new AppError('INVALID_CREDENTIALS', 'The username or password is incorrect.', 401);
      await d.sessionRepository.create({
        id: sessionId, userId: user.id, createdAt: BigInt(createdAt), expiresAt: BigInt(expiresAt),
      }, client);
      const updated = await d.userRepository.update(user.id, { presence: PRESENCE.ONLINE }, client);
      return { sessionId, expiresAt, user: await d.dto(updated, d.now(), client) };
    });
    await d.publishUser(result.user);
    return result;
  }

  authenticate(sessionId) { return this.dependencies.authenticate(sessionId); }

  async logout(sessionId) {
    const d = this.dependencies;
    const userDTO = await d.withLockedSession(sessionId, async ({ session, user, now, client }) => {
      await d.sessionRepository.delete(session.id, client);
      let updated = user;
      if (await d.sessionRepository.countActiveForUser(user.id, now, client) === 0) {
        updated = await d.userRepository.update(user.id, { presence: PRESENCE.OFFLINE }, client);
      }
      return d.dto(updated, now, client);
    });
    await d.disconnectSafely(sessionId.toLowerCase(), 'logged_out');
    await d.publishUser(userDTO);
    return {};
  }

  getMe(sessionId) {
    const d = this.dependencies;
    return d.withLockedSession(sessionId, ({ user, now, client }) => d.dto(user, now, client));
  }
}

module.exports = AuthService;
