const {Router} = require('express');
function createUserRouter(controller, authenticate, optionallyAuthenticate) {
  const router = Router();
  router.patch('/me', authenticate, controller.updateMe);
  router.get('/:id', optionallyAuthenticate, controller.getById);
  return router;
}
module.exports = createUserRouter;
