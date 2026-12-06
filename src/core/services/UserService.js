const AppError = require('../errors/AppError');
const { validateId, validateProfile } = require('../validation');
const createServiceSupport = require('./serviceSupport');

class UserService {
  constructor(options) { this.dependencies = createServiceSupport(options); }

  async getById(rawId) {
    const id = validateId(rawId);
    const d = this.dependencies;
    const user = await d.userRepository.findById(id);
    if (!user) throw new AppError('USER_NOT_FOUND', 'The user does not exist.', 404);
    return d.dto(user, d.now());
  }

  async updateMe(sessionId, input) {
    const data = validateProfile(input);
    const d = this.dependencies;
    const result = await d.withLockedSession(sessionId, async ({ user, now, client }) => {
      const updated = await d.userRepository.update(user.id, data, client);
      return d.dto(updated, now, client);
    });
    await d.publishUser(result);
    return result;
  }
}

module.exports = UserService;
