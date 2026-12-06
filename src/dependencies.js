const {createDatabase} = require('./config/prisma');
const UserRepository = require('./core/repositories/UserRepository');
const SessionRepository = require('./core/repositories/SessionRepository');
const AuthService = require('./core/services/AuthService');
const UserService = require('./core/services/UserService');
const {createTransactionRunner} = require('./core/transactions');

function createDependencies({config, database, clock = Date.now, disconnectSession = async () => {}, publisher = {publish: async () => {}}, logger = console}) {
  const ownedDatabase = database || createDatabase({databaseUrl: config.databaseUrl});
  const {prisma} = ownedDatabase;
  const userRepository = new UserRepository(prisma);
  const sessionRepository = new SessionRepository(prisma);
  const shared = {userRepository, sessionRepository, transactions: createTransactionRunner(prisma), clock, sessionTtlSeconds: config.sessionTtlSeconds, disconnectSession, publisher, logger};
  return {prisma, userRepository, sessionRepository, publisher, authService: new AuthService(shared), userService: new UserService(shared), close: () => ownedDatabase.close()};
}

module.exports = {createDependencies};
