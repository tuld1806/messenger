const express = require('express');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');
const swaggerSpec = require('./config/swagger');
const AuthController = require('./api/controllers/AuthController');
const UserController = require('./api/controllers/UserController');
const createAuthRouter = require('./api/routes/authRoutes');
const createUserRouter = require('./api/routes/userRoutes');
const RoomController = require('./api/controllers/RoomController');
const RoomMemberController = require('./api/controllers/RoomMemberController');
const createRoomRouter = require('./api/routes/roomRoutes');
const createAuthMiddleware = require('./api/middlewares/authMiddleware');
const createErrorMiddleware = require('./api/middlewares/errorMiddleware');
const AppError = require('./core/errors/AppError');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {MESSAGE_LIMITS} = require('./core/constants');
const MessageController = require('./api/controllers/MessageController');
const createMessageRouter = require('./api/routes/messageRoutes');
const AssetController = require('./api/controllers/AssetController');
const AvatarController = require('./api/controllers/AvatarController');
const createAssetRouter = require('./api/routes/assetRoutes');
const {createUserAvatarRouter, createRoomAvatarRouter} = require('./api/routes/avatarRoutes');

function createApp({config, authService, userService, roomService, roomMemberService, messageService, assetService, avatarService, logger = console}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => { req.requestId = randomUUID(); res.set('X-Request-Id', req.requestId); next(); });
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin !== `${req.protocol}://${req.get('host')}` && !config.corsOrigins.includes(origin)) {
      throw new AppError('ORIGIN_NOT_ALLOWED', 'Origin is not allowed.', 403);
    }
    next();
  });
  app.use(cors({origin: true, allowedHeaders: ['Authorization', 'Content-Type', 'X-File-Name'], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']}));
  const smallJSON = express.json({limit: '64kb'});
  const messageJSON = express.json({limit: MESSAGE_LIMITS.httpBodyBytes});
  app.use((req, res, next) => {
    const parser = req.method === 'POST' && /^\/api\/chatrooms\/[^/]+\/messages\/?$/.test(req.path) ? messageJSON : smallJSON;
    parser(req, res, next);
  });
  app.get('/api/health', (req, res) => res.type('text/plain').send('OK'));
  app.get('/api-docs.json', (req, res) => res.json(swaggerSpec));
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  const authenticate = createAuthMiddleware(authService);
  const optionalAuth = createAuthMiddleware(authService, {optional: true});
  app.use('/api/assets', createAssetRouter(new AssetController(assetService)));
  const avatarController = new AvatarController(avatarService);
  app.use('/api/user', createUserAvatarRouter(avatarController, authenticate, optionalAuth));
  app.use('/api/chatrooms', createRoomAvatarRouter(avatarController, authenticate, optionalAuth));
  app.use('/api/chatrooms', createMessageRouter(new MessageController(messageService), authenticate, optionalAuth));
  app.use('/api/auth', createAuthRouter(new AuthController(authService), authenticate));
  app.use('/api/user', createUserRouter(new UserController(userService), authenticate, createAuthMiddleware(authService, {optional: true})));
  app.use('/api/chatrooms', createRoomRouter(new RoomController(roomService), new RoomMemberController(roomMemberService), authenticate, createAuthMiddleware(authService, {optional: true})));
  app.use(express.static(path.join(__dirname, '..', 'public'), {dotfiles: 'deny', index: 'index.html'}));
  app.use((req, res, next) => next(new AppError('NOT_FOUND', 'Resource not found.', 404)));
  app.use(createErrorMiddleware(logger));
  return app;
}
module.exports = createApp;
