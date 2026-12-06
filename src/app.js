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

function createApp({config, authService, userService, roomService, roomMemberService, logger = console}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin !== `${req.protocol}://${req.get('host')}` && !config.corsOrigins.includes(origin)) {
      throw new AppError('ORIGIN_NOT_ALLOWED', 'Origin is not allowed.', 403);
    }
    next();
  });
  app.use(cors({origin: true, allowedHeaders: ['Authorization', 'Content-Type'], methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']}));
  app.use(express.json({limit: '64kb'}));
  app.get('/api/health', (req, res) => res.type('text/plain').send('OK'));
  app.get('/api-docs.json', (req, res) => res.json(swaggerSpec));
  app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  const authenticate = createAuthMiddleware(authService);
  app.use('/api/auth', createAuthRouter(new AuthController(authService), authenticate));
  app.use('/api/user', createUserRouter(new UserController(userService), authenticate, createAuthMiddleware(authService, {optional: true})));
  app.use('/api/chatrooms', createRoomRouter(new RoomController(roomService), new RoomMemberController(roomMemberService), authenticate, createAuthMiddleware(authService, {optional: true})));
  // The former DM client depends on removed JWT APIs. The new UI belongs to phase 3.
  app.use((req, res, next) => next(new AppError('NOT_FOUND', 'Resource not found.', 404)));
  app.use(createErrorMiddleware(logger));
  return app;
}
module.exports = createApp;
