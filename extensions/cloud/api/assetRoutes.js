const express=require('express');
const {streamAsset}=require('../../../src/api/controllers/AssetController');
function createAssetRouter(assetService){
 const router=express.Router();
 router.get('/:assetId',async(req,res)=>{
  const asset=await assetService.get(req.params.assetId,{metadataOnly:req.method==='HEAD'});
  if(req.method==='HEAD'&&asset.mediaType){
   res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');
   res.set('Content-Type',asset.mediaType);res.set('Content-Length',String(asset.size));res.end();return;
  }
  if(asset.redirectUrl){res.set('Cache-Control','no-store');res.set('X-Content-Type-Options','nosniff');res.redirect(302,asset.redirectUrl);return;}
  await streamAsset(asset,req,res);
 });return router;
}
module.exports=createAssetRouter;
