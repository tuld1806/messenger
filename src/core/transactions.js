const AppError = require('./errors/AppError');
const RETRY_CODES = new Set(['P2034', '40001', '40P01']);

function isRetryable(error) {
  const pending = [error];
  const seen = new Set();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object' || seen.has(item)) continue;
    seen.add(item);
    if (RETRY_CODES.has(item.code) || RETRY_CODES.has(item.sqlState) || RETRY_CODES.has(item.originalCode)) return true;
    for (const key of ['cause', 'meta', 'driverAdapterError']) {
      if (item[key] && typeof item[key] === 'object') pending.push(item[key]);
    }
  }
  return false;
}

function createTransactionRunner(prisma) {
  return async function runTransaction(callback) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await prisma.$transaction(callback);
      } catch (error) {
        if (!isRetryable(error)) throw error;
        if (attempt === 3) throw new AppError('TRANSACTION_RETRY_EXHAUSTED', 'Please try the operation again.', 503);
      }
    }
    throw new AppError('INTERNAL_ERROR', 'The transaction did not complete.', 500);
  };
}

module.exports = { createTransactionRunner };
