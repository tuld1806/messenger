const {objectKeys,validateScope,parseObjectKey}=require('./objectKeys');
// Inventory is authoritative for deterministic keys after a cascading room deletion.
// Ticket locks are held during storage deletion, serializing complete and attach.
function createGarbageCollector({prisma,uploadRepository,store,scope,clock=Date.now,logger=console}) {
  validateScope(scope);
  async function referenced(client,id) {
    const url=`/api/assets/${id}`;
    const [asset,attachment,user,room]=await Promise.all([
      client.attachmentAsset.findUnique({where:{id}}),
      client.chatMessageAttachment.findFirst({where:{attachmentUrl:url},select:{messageId:true}}),
      client.user.findFirst({where:{avatarPath:url},select:{id:true}}),
      client.chatRoom.findFirst({where:{avatarPath:url},select:{id:true}}),
    ]);
    return Boolean(asset || attachment || user || room);
  }
  return {async sweep({now=clock(),graceMs=300000,dryRun=true}={}) {
    if (!Number.isSafeInteger(now) || now<0 || !Number.isSafeInteger(graceMs) || graceMs<0 || typeof dryRun!=='boolean') throw new TypeError('Invalid garbage collection options.');
    const result={candidates:[],deleted:[],errors:[]};
    const inventory=await store.list(`scopes/${scope}/`);
    for await (const entry of inventory) {
      const parsed=parseObjectKey(entry.key);
      if (!parsed || parsed.scope!==scope) continue;
      const modified=entry.lastModified instanceof Date?entry.lastModified.getTime():entry.lastModified;
      if (!Number.isFinite(modified) || modified>now-graceMs) continue;
      try {
        await prisma.$transaction(async client=>{
          // find permits absence after FK cascade; existing rows must be locked and reread.
          const existing=await uploadRepository.find(parsed.id,client);
          const [ticket]=existing?await uploadRepository.lockMany([parsed.id],client):[];
          if (existing && !ticket) return;
          const attachedStaging=parsed.kind==='staging' && ticket?.state==='ATTACHED';
          if (!attachedStaging) {
            if (ticket && ['ISSUED','READY'].includes(ticket.state) && BigInt(ticket.expiresAt)>BigInt(now-graceMs)) return;
            if (await referenced(client,parsed.id)) return;
          }
          // Ensure no malformed inventory entry can cause deletion outside the deterministic pair.
          if (!Object.values(objectKeys(scope,parsed.id)).includes(entry.key)) return;
          result.candidates.push(entry.key);
          if (dryRun) return;
          await store.delete(entry.key);
          result.deleted.push(entry.key);
          if (ticket && ticket.state!=='ATTACHED' && BigInt(ticket.expiresAt)<=BigInt(now-graceMs)) await uploadRepository.expire(ticket.id,client);
        },{timeout:30000});
      } catch {
        result.errors.push(entry.key);
        try {logger.error?.({code:'CLOUD_GC_FAILED',assetId:parsed.id});}catch{}
      }
    }
    return result;
  }};
}
module.exports={createGarbageCollector};
