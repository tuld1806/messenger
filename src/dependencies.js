const {createDatabase} = require('./config/prisma');
const UserRepository = require('./core/repositories/UserRepository');
const SessionRepository = require('./core/repositories/SessionRepository');
const AuthService = require('./core/services/AuthService');
const UserService = require('./core/services/UserService');
const RoomRepository = require('./core/repositories/RoomRepository');
const RoomMembershipRepository = require('./core/repositories/RoomMembershipRepository');
const RoomService = require('./core/services/RoomService');
const RoomMemberService = require('./core/services/RoomMemberService');
const {createTransactionRunner} = require('./core/transactions');

function createDependencies({config, database, clock = Date.now, disconnectSession = async () => {}, publisher = {publish: async () => {}}, cleanup = {deleteRoom: async () => {}}, createId, createInviteCode, logger = console}) {
  const ownedDatabase = database || createDatabase({databaseUrl: config.databaseUrl});
  const {prisma} = ownedDatabase;
  const userRepository = new UserRepository(prisma);
  const sessionRepository = new SessionRepository(prisma);
  const roomRepository = new RoomRepository(prisma);
  const membershipRepository = new RoomMembershipRepository(prisma);
  const shared = {userRepository, sessionRepository, roomRepository, membershipRepository, transactions: createTransactionRunner(prisma), clock, createId, createInviteCode, sessionTtlSeconds: config.sessionTtlSeconds, disconnectSession, publisher, cleanup, logger};
  return {
    prisma, userRepository, sessionRepository, roomRepository, membershipRepository, publisher, cleanup,
    authService: new AuthService(shared), userService: new UserService(shared),
    roomService: new RoomService(shared), roomMemberService: new RoomMemberService(shared),
    close: () => ownedDatabase.close(),
  };
}

module.exports = {createDependencies};
