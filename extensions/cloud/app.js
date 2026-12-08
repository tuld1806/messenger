const express = require('express');
const cors = require('cors');
const path = require('node:path');
const {
  randomUUID
} = require('node:crypto');
const createApp = require('../../src/app');
const AppError = require('../../src/core/errors/AppError');
const createErrorMiddleware = require('../../src/api/middlewares/errorMiddleware');
const createUploadRouter = require('./api/uploadRoutes');
const createAssetRouter = require('./api/assetRoutes');
function createCloudApp({
  config,
  dependencies,
  cloudServices = dependencies.cloudServices,
  logger = console
}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    req.requestId = randomUUID();
    res.set('X-Request-Id', req.requestId);
    next();
  });
  app.use((req, res, next) => {
    const origin = req.get('origin');
    if (origin && origin !== `${req.protocol}://${req.get('host')}` && !config.corsOrigins.includes(origin)) throw new AppError('ORIGIN_NOT_ALLOWED', 'Origin is not allowed.', 403);
    next();
  });
  app.use(cors({
    origin: true,
    allowedHeaders: ['Authorization', 'Content-Type', 'X-File-Name'],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
  }));
  app.use('/api/cloud/uploads', createUploadRouter({
    uploadService: cloudServices.uploadService,
    authService: dependencies.authService
  }));
  app.use('/api/assets', createAssetRouter(dependencies.assetService));
  app.get('/js/uploads.js', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.join(__dirname, 'public/uploads.js'));
  });
  app.get('/cloud/base/uploads.js', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.sendFile(path.resolve(__dirname, '../../public/js/uploads.js'));
  });
  app.use(createApp({
    config,
    ...dependencies,
    logger
  }));
  app.use(createErrorMiddleware(logger));
  return app;
}
module.exports = {
  createCloudApp
};
