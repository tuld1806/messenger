const AppError = require('../../../src/core/errors/AppError');
const { validateId } = require('../../../src/core/validation');
const { validateSendMessage } = require('../../../src/core/messageValidation');

class RateLimitedMessageService {
  constructor({ delegate, authService, quota, scope }) {
    Object.assign(this, { delegate, authService, quota, scope });
  }

  async send(sessionId, rawRoomId, input) {
    const roomId = validateId(rawRoomId, 'roomId');
    // Core checks shape only: valet references are also attachment strings.
    validateSendMessage(input);
    const { userId } = await this.authService.authenticate(sessionId);
    let result;
    try {
      result = await this.quota.consume({ scope: this.scope, userId, roomId, kind: 'message', cost: 1 });
      if (!result || typeof result.allowed !== 'boolean' || !Number.isFinite(result.retryAfterMs) || result.retryAfterMs < 0) {
        throw new Error('Invalid quota response.');
      }
    } catch {
      throw new AppError('RATE_LIMIT_UNAVAILABLE', 'Temporarily unable to send messages. Please try again.', 503);
    }
    if (!result.allowed) {
      throw new AppError('RATE_LIMITED', `Sending too quickly. Try again after ${Math.ceil(result.retryAfterMs / 1000)} seconds.`, 429);
    }
    return this.delegate.send(sessionId, roomId, input);
  }

  history(...args) { return this.delegate.history(...args); }
  search(...args) { return this.delegate.search(...args); }
  edit(...args) { return this.delegate.edit(...args); }
  delete(...args) { return this.delegate.delete(...args); }
}
module.exports = RateLimitedMessageService;
