const {Router} = require('express');

function createRoomRouter(roomController, memberController, authenticate, optionallyAuthenticate) {
  const router = Router();
  router.post('/', authenticate, roomController.create);
  router.get('/listing', optionallyAuthenticate, roomController.listing);
  router.get('/mine', authenticate, roomController.mine);
  router.get('/invite/:code', optionallyAuthenticate, roomController.previewInvite);
  router.post('/invite/:code/join', authenticate, roomController.joinByInvite);
  router.get('/:id/overview', optionallyAuthenticate, roomController.overview);
  router.patch('/:id', authenticate, roomController.update);
  router.delete('/:id', authenticate, roomController.delete);
  router.post('/:id/join', authenticate, roomController.join);
  router.post('/:id/leave', authenticate, roomController.leave);
  router.post('/:id/invite-code', authenticate, roomController.resetInvite);
  router.get('/:id/members', authenticate, memberController.list);
  router.post('/:id/members/:userId/:action', authenticate, memberController.moderate);
  router.put('/:id/members/:userId/permissions', authenticate, memberController.setPermissions);
  router.post('/:id/transfer-ownership', authenticate, memberController.transferOwnership);
  return router;
}

module.exports = createRoomRouter;
