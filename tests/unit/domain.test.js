const AppError = require('../../src/core/errors/AppError');
const { validateRegister, validateLogin, validateProfile, validateId, validateSessionId } = require('../../src/core/validation');
const { toSafeNumber, toUserDTO } = require('../../src/core/dto');
const { createTransactionRunner } = require('../../src/core/transactions');

const ID = 'e1176c5a-9c2b-4717-b762-7c1c4cdf9001';

describe('domain input contracts', () => {
  test('normalizes identity without changing password content', () => {
    expect(validateRegister({ username: ' Alice ', password: ' 1234 ' })).toEqual({
      username: 'alice', password: ' 1234 ', displayName: 'alice',
    });
    expect(validateLogin({ username: 'ALICE', password: '123456' }).username).toBe('alice');
  });

  test('counts Unicode code points and bcrypt UTF-8 bytes independently', () => {
    expect(validateRegister({ username: 'alice', password: '🙂'.repeat(18), displayName: '🙂'.repeat(64) }).displayName).toHaveLength(128);
    expect(() => validateRegister({ username: 'alice', password: '🙂'.repeat(19) })).toThrow(AppError);
    expect(() => validateRegister({ username: 'alice', password: '🙂'.repeat(5) })).toThrow(AppError);
    expect(() => validateRegister({ username: 'alice', password: '123456', displayName: '🙂'.repeat(64) + ' ' })).toThrow(AppError);
    expect(() => validateRegister({ username: 'a'.repeat(32) + ' ', password: '123456' })).toThrow(AppError);
  });

  test('rejects text PostgreSQL cannot store and passwords that lose UTF-16 identity', () => {
    for (const displayName of ['A\0B', 'A\ud800B', 'A\udc00B']) {
      expect(() => validateRegister({ username: 'alice', password: '123456', displayName }))
        .toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR', status: 400 }));
    }
    for (const statusText of ['A\0B', '\ud800', '\udc00']) {
      expect(() => validateProfile({ statusText })).toThrow(AppError);
    }
    for (const password of ['abcde\ud800', 'abcde\udc00']) {
      expect(() => validateRegister({ username: 'alice', password })).toThrow(AppError);
      expect(() => validateLogin({ username: 'alice', password })).toThrow(AppError);
    }
    expect(validateRegister({ username: 'alice', password: 'abcde\0' }).password).toBe('abcde\0');
  });

  test.each([null, [], 'text', {}, { username: 'alice', password: '123456', role: 'admin' },
    { username: 'alice', password: 123456 }, { username: 'alice', password: '123456', displayName: null }])(
    'rejects malformed registration %#', input => {
      expect(() => validateRegister(input)).toThrow(AppError);
    },
  );

  test('profile omission preserves fields and explicit null clears only status text', () => {
    expect(validateProfile({ statusText: null })).toEqual({ statusText: null });
    expect(validateProfile({ statusText: '  ' })).toEqual({ statusText: null });
    expect(validateProfile({ displayName: ' Alice ', presence: 'AWAY' })).toEqual({ displayName: 'Alice', presence: 'AWAY' });
    expect(validateProfile({ statusText: '🙂'.repeat(128) }).statusText).toHaveLength(256);
    for (const input of [{}, { presence: 'online' }, { presence: null }, { displayName: null }, { avatarUrl: 'anything' }, { statusText: 'x'.repeat(128) + ' ' }]) {
      expect(() => validateProfile(input)).toThrow(AppError);
    }
  });

  test('distinguishes invalid resource IDs from missing/invalid session tokens', () => {
    expect(validateId(ID.toUpperCase())).toBe(ID);
    expect(() => validateId('123abc')).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR', status: 400 }));
    expect(() => validateSessionId()).toThrow(expect.objectContaining({ code: 'SESSION_REQUIRED', status: 401 }));
    expect(() => validateSessionId('bad')).toThrow(expect.objectContaining({ code: 'SESSION_INVALID', status: 401 }));
    expect(() => validateSessionId('e1176c5a-9c2b-1717-b762-7c1c4cdf9002')).toThrow(expect.objectContaining({ code: 'SESSION_INVALID' }));
  });
});

describe('DTO safety', () => {
  test('rejects unsafe or coercible numeric data without losing precision', () => {
    expect(toSafeNumber(0n)).toBe(0);
    expect(toSafeNumber(BigInt(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
    for (const value of [BigInt(Number.MAX_SAFE_INTEGER) + 1n, -1n, 1.5, Infinity, NaN, '10', null]) {
      expect(() => toSafeNumber(value)).toThrow(expect.objectContaining({ code: 'INTERNAL_ERROR', status: 500 }));
    }
  });

  test('whitelists DTO fields and applies effective presence and public asset URL policy', () => {
    const row = { id: ID, username: 'alice', displayName: 'Alice', presence: 'BUSY', statusText: null,
      avatarPath: '/private/avatar.png', passwordHash: 'secret', sessions: ['secret'] };
    expect(toUserDTO(row)).toEqual({ id: ID, username: 'alice', displayName: 'Alice', presence: 'OFFLINE', statusText: null, avatarUrl: null });
    expect(toUserDTO({ ...row, avatarPath: `/api/assets/${ID}` }, { hasActiveSession: true })).toMatchObject({ presence: 'BUSY', avatarUrl: `/api/assets/${ID}` });
    for (const avatarPath of ['https://example.com/a.png', `/api/assets/${ID}?token=secret`, '../a.png']) {
      expect(toUserDTO({ ...row, avatarPath }).avatarUrl).toBeNull();
    }
  });
});

describe('transaction retry boundaries', () => {
  test('retries recognized SQL state in a nested Prisma adapter error, then returns result', async () => {
    const callback = jest.fn();
    const prisma = { $transaction: jest.fn()
      .mockRejectedValueOnce({ code: 'P2010', meta: { driverAdapterError: { cause: { originalCode: '40P01' } } } })
      .mockResolvedValue('committed') };
    await expect(createTransactionRunner(prisma)(callback)).resolves.toBe('committed');
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(prisma.$transaction).toHaveBeenNthCalledWith(2, callback);
  });

  test.each(['P2034', '40001', '40P01'])('limits %s to three total attempts', async code => {
    const prisma = { $transaction: jest.fn().mockRejectedValue({ code }) };
    await expect(createTransactionRunner(prisma)(async () => {})).rejects.toMatchObject({ code: 'TRANSACTION_RETRY_EXHAUSTED', status: 503 });
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
  });

  test.each([{ code: 'P2002' }, { code: 'P2003' }, new AppError('VALIDATION_ERROR', 'Invalid.', 400), new Error('40001 in a message is not SQL state')])(
    'does not retry domain, unique, FK or unclassified failures %#', async error => {
      const prisma = { $transaction: jest.fn().mockRejectedValue(error) };
      await expect(createTransactionRunner(prisma)(async () => {})).rejects.toBe(error);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    },
  );
});
