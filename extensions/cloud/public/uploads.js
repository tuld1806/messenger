export {validateFiles,isRecording,startRecording,stopRecording} from '/cloud/base/uploads.js';
import {validateFiles} from '/cloud/base/uploads.js';
import {api,ApiError} from '/js/api.js';
import {state} from '/js/state.js';
import {getSession} from '/js/session.js';
async function uploadControl(path,options){
 try{return await api(path,options);}
 catch(error){
  // No message request has run while issuing or completing an upload.
  if(error.code==='NETWORK_ERROR')throw new ApiError('UPLOAD_NETWORK_ERROR','Không thể tải tệp. Hãy thử lại.');
  throw error;
 }
}
export async function encodeFiles(input){
 const files=validateFiles([...input]);if(!files.length)return [];
 const roomId=state.roomId,sessionId=getSession()?.sessionId,generation=state.identityGeneration;
 if(!roomId||!sessionId)throw new Error('Hãy đăng nhập và chọn phòng trước khi gửi tệp.');
 const controller=new AbortController();
 const unchanged=()=>state.roomId===roomId&&getSession()?.sessionId===sessionId&&state.identityGeneration===generation;
 const cancel=()=>controller.abort(new DOMException('Phiên hoặc phòng đã thay đổi.','AbortError'));
 const identityTimer=setInterval(()=>{if(!unchanged())cancel();},50);
 window.addEventListener('pagehide',cancel);window.addEventListener('messenger:session-ended',cancel);
 const deadline=setTimeout(()=>controller.abort(new DOMException('Tải tệp quá thời gian cho phép.','TimeoutError')),30000);
 async function stage(operation){
  if(!unchanged())cancel();controller.signal.throwIfAborted();
  const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(10000)]);
  const result=await operation(signal);
  if(!unchanged())cancel();controller.signal.throwIfAborted();return result;
 }
 try{
  const {data}=await stage(signal=>uploadControl('/api/cloud/uploads',{method:'POST',signal,body:{roomId,files:files.map(file=>({fileName:file.name,size:file.size,contentType:file.type||'application/octet-stream'}))}}));
  if(!Array.isArray(data.uploads)||data.uploads.length!==files.length)throw new Error('Phản hồi cấp quyền tải tệp không hợp lệ.');
  const refs=[];
  for(let index=0;index<data.uploads.length;index++){
   const ticket=data.uploads[index],form=new FormData();
   for(const [key,value]of Object.entries(ticket.fields))form.append(key,value);
   form.append('file',files[index]);
   const response=await stage(signal=>fetch(ticket.url,{method:'POST',body:form,signal,credentials:'omit'}));
   if(!response.ok)throw new Error('Không thể tải tệp. Hãy thử lại.');
   const completed=await stage(signal=>uploadControl(`/api/cloud/uploads/${ticket.uploadId}/complete`,{method:'POST',signal}));
   refs.push({attachment:completed.data.attachmentRef,fileName:completed.data.fileName});
  }
  if(!unchanged())throw new Error('Phiên hoặc phòng đã thay đổi.');return refs;
 }finally{clearInterval(identityTimer);clearTimeout(deadline);window.removeEventListener('pagehide',cancel);window.removeEventListener('messenger:session-ended',cancel);}
}
