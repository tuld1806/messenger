const AuthService = require('../../src/core/services/AuthService');
const UserService = require('../../src/core/services/UserService');

const USER = 'e1176c5a-9c2b-4717-b762-7c1c4cdf9001';
const SESSION = 'e1176c5a-9c2b-4717-b762-7c1c4cdf9002';

function fixture({ expired = false, hookFailure = false } = {}) {
  const state = {
    user: { id: USER, username: 'alice', displayName: 'Alice', presence: 'AWAY', avatarPath: null, statusText: 'Working' },
    session: { id: SESSION, userId: USER, expiresAt: BigInt(expired ? 100 : 2000) },
    activeCount: expired ? 0 : 1,
    committed: false,
  };
  const client = {};
  const userRepository = {
    findById: jest.fn(async () => state.user),
    lock: jest.fn(async () => state.user),
    update: jest.fn(async (id, data) => { state.user = { ...state.user, ...data }; return state.user; }),
  };
  const sessionRepository = {
    findById: jest.fn(async () => state.session),
    delete: jest.fn(async () => { state.session = null; state.activeCount = 0; }),
    countActiveForUser: jest.fn(async () => state.activeCount),
  };
  const transactions = async callback => {
    const result = await callback(client);
    state.committed = true;
    return result;
  };
  const disconnectSession = jest.fn(async () => {
    expect(state.committed).toBe(true);
    if (hookFailure) throw new Error('secret credential-bearing hook failure');
  });
  const logger = { error: jest.fn() };
  const publisher = { publish: jest.fn() };
  const dependencies = { transactions, userRepository, sessionRepository, clock: () => 1000, disconnectSession, logger, publisher };
  return { state, client, userRepository, sessionRepository, disconnectSession, logger, publisher,
    auth: new AuthService(dependencies), users: new UserService(dependencies) };
}

test('logout commits before calling the hook, and hook failures do not turn success into failure', async () => {
  const f = fixture({ hookFailure: true });
  await expect(f.auth.logout(SESSION)).resolves.toEqual({});
  expect(f.state.session).toBeNull();
  expect(f.state.user.presence).toBe('OFFLINE');
  expect(f.disconnectSession).toHaveBeenCalledWith(SESSION, 'logged_out');
  expect(f.logger.error).toHaveBeenCalledWith({ code: 'SESSION_HOOK_FAILED', reason: 'logged_out' });
  expect(JSON.stringify(f.logger.error.mock.calls)).not.toContain('secret');
  expect(f.publisher.publish).toHaveBeenCalledWith(expect.objectContaining({type: 'USER_UPDATED', audience: {kind: 'userPeers', userId: USER}}));
});

test('expiry persists cleanup and only then reports SESSION_EXPIRED', async () => {
  const f = fixture({ expired: true });
  await expect(f.auth.authenticate(SESSION)).rejects.toMatchObject({ code: 'SESSION_EXPIRED', status: 401 });
  expect(f.state.committed).toBe(true);
  expect(f.state.session).toBeNull();
  expect(f.disconnectSession).toHaveBeenCalledWith(SESSION, 'expired');
});

test('mutation rechecks the current session after taking the user lock', async () => {
  const f = fixture();
  f.userRepository.lock.mockImplementation(async () => { f.state.session = null; return f.state.user; });
  await expect(f.users.updateMe(SESSION, { displayName: 'Changed' })).rejects.toMatchObject({ code: 'SESSION_INVALID' });
  expect(f.userRepository.update).not.toHaveBeenCalled();
  expect(f.disconnectSession).not.toHaveBeenCalled();
});

test('profile updates are partial, preserve manual presence, and use the locked transaction', async () => {
  const f = fixture();
  await expect(f.users.updateMe(SESSION, { statusText: null })).resolves.toMatchObject({ presence: 'AWAY', statusText: null, displayName: 'Alice' });
  expect(f.userRepository.update).toHaveBeenCalledWith(USER, { statusText: null }, f.client);
  expect(f.publisher.publish).toHaveBeenCalledWith(expect.objectContaining({type: 'USER_UPDATED', audience: {kind: 'userPeers', userId: USER}}));
});

test('public user reads calculate OFFLINE without rewriting the stored preference', async () => {
  const f = fixture({ expired: true });
  await expect(f.users.getById(USER)).resolves.toMatchObject({ presence: 'OFFLINE' });
  expect(f.state.user.presence).toBe('AWAY');
  expect(f.userRepository.update).not.toHaveBeenCalled();
});
