const express = require('express');
const {
  validateObject
} = require('../../../src/core/validation');
const createAuthMiddleware = require('../../../src/api/middlewares/authMiddleware');
function createUploadRouter({
  uploadService,
  authService
}) {
  const router = express.Router();
  router.use(express.json({
    limit: '64kb'
  }));
  router.use(createAuthMiddleware(authService));
  router.post('/', async (req, res) => res.status(201).json({
    data: await uploadService.issue(req.auth.sessionId, req.body)
  }));
  router.post('/:uploadId/complete', async (req, res) => {
    validateObject(req.body === undefined ? {} : req.body, []);
    res.json({
      data: await uploadService.complete(req.auth.sessionId, req.params.uploadId)
    });
  });
  return router;
}
module.exports = createUploadRouter;
