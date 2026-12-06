const AppError = require('../../core/errors/AppError');

function createErrorMiddleware(logger = console) {
  return (error, req, res, next) => {
    if (res.headersSent) return next(error);
    let result = error;
    if (error.type === 'entity.too.large') result = new AppError('PAYLOAD_TOO_LARGE', 'Request body is too large.', 413);
    else if (error.type === 'entity.parse.failed') result = new AppError('VALIDATION_ERROR', 'Invalid JSON body.', 400);
    else if (error instanceof URIError && error.status === 400) result = new AppError('VALIDATION_ERROR', 'Invalid URL encoding.', 400);
    else if (['charset.unsupported', 'encoding.unsupported'].includes(error.type)) result = new AppError('VALIDATION_ERROR', 'Unsupported JSON encoding.', 400);
    if (!(result instanceof AppError)) {
      // Database error text and request data can contain credentials.
      try { logger.error('request_failed', {requestId: req.requestId, method: req.method, code: 'INTERNAL_ERROR'}); } catch { /* Response still needs the stable envelope. */ }
      result = new AppError('INTERNAL_ERROR', 'Internal server error.', 500);
    }
    res.status(result.status).json({error: {code: result.code, message: result.message}});
  };
}

module.exports = createErrorMiddleware;
