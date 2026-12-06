const AppError = require('../../core/errors/AppError');

function createAuthMiddleware(authService, {optional = false} = {}) {
  return async (req, res, next) => {
    const header = req.headers.authorization;
    if (header === undefined && optional) return next();
    if (header === undefined) throw new AppError('SESSION_REQUIRED', 'A session is required.', 401);
    const match = typeof header === 'string' && /^Bearer ([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(header);
    if (!match) throw new AppError('SESSION_INVALID', 'Invalid session.', 401);
    req.auth = await authService.authenticate(match[1]);
    next();
  };
}

module.exports = createAuthMiddleware;
