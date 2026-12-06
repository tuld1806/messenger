const { Router } = require('express');

function createMessageRouter(controller, authenticate, optionallyAuthenticate) {
  const router = Router();
  router.get('/:roomId/history', optionallyAuthenticate, controller.history);
  router.get('/:roomId/search', optionallyAuthenticate, controller.search);
  router.post('/:roomId/messages', authenticate, controller.send);
  router.patch('/:roomId/messages/:messageId', authenticate, controller.edit);
  router.delete('/:roomId/messages/:messageId', authenticate, controller.delete);
  return router;
}

module.exports = createMessageRouter;
