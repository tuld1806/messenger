const { Router } = require('express');

function createAssetRouter(controller) {
  const router = Router();
  router.get('/:assetId', controller.get.bind(controller));
  return router;
}

module.exports = createAssetRouter;
