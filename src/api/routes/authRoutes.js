const {Router} = require('express');
function createAuthRouter(controller, authenticate) {
  const router = Router();
  router.post('/register', controller.register);
  router.post('/login', controller.login);
  router.post('/logout', authenticate, controller.logout);
  router.get('/me', authenticate, controller.getMe);
  return router;
}
module.exports = createAuthRouter;
