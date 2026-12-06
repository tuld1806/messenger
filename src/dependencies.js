const {createDatabase} = require('./config/prisma');
const UserRepository = require('./core/repositories/UserRepository');
const SessionRepository = require('./core/repositories/SessionRepository');
const AuthService = require('./core/services/AuthService');
const UserService = require('./core/services/UserService');
const RoomRepository = require('./core/repositories/RoomRepository');
const RoomMembershipRepository = require('./core/repositories/RoomMembershipRepository');
const RoomService = require('./core/services/RoomService');
const RoomMemberService = require('./core/services/RoomMemberService');
const MessageRepository = require('./core/repositories/MessageRepository');
const MessageService = require('./core/services/MessageService');
const AssetService = require('./core/services/AssetService');
const AvatarService = require('./core/services/AvatarService');
const RealtimeDispatcher = require('./realtime/RealtimeDispatcher');
const {createTransactionRunner} = require('./core/transactions');

function createDependencies({config, database, clock = Date.now, disconnectSession, publisher, cleanup, createId, createInviteCode, logger = console}) {
  const ownedDatabase = database || createDatabase({databaseUrl: config.databaseUrl});
  const {prisma} = ownedDatabase;
  const userRepository = new UserRepository(prisma);
  const sessionRepository = new SessionRepository(prisma);
  const roomRepository = new RoomRepository(prisma);
  const membershipRepository = new RoomMembershipRepository(prisma);
  const messageRepository = new MessageRepository(prisma);
  const assetService = new AssetService({prisma, config, logger});
  const realtimeDispatcher = new RealtimeDispatcher({prisma, clock, logger});
  const resolvedPublisher = publisher || realtimeDispatcher;
  const resolvedCleanup = cleanup || assetService;
  const shared = {userRepository, sessionRepository, roomRepository, membershipRepository, messageRepository, assetService,
    transactions: createTransactionRunner(prisma), clock, createId, createInviteCode, sessionTtlSeconds: config.sessionTtlSeconds,
    disconnectSession: disconnectSession || ((id, reason) => realtimeDispatcher.disconnectSession(id, reason)),
    publisher: resolvedPublisher, cleanup: resolvedCleanup, logger};
  const authService = new AuthService(shared);
  realtimeDispatcher.expireSession = id => authService.authenticate(id);
  return {
    prisma, clock, userRepository, sessionRepository, roomRepository, membershipRepository, messageRepository,
    assetService, realtimeDispatcher, publisher: resolvedPublisher, cleanup: resolvedCleanup,
    authService, userService: new UserService(shared),
    roomService: new RoomService(shared), roomMemberService: new RoomMemberService(shared),
    messageService: new MessageService(shared), avatarService: new AvatarService(shared),
    close: () => ownedDatabase.close(),
  };
}
module.exports = {createDependencies};
