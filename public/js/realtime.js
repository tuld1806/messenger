import {getSession} from './session.js';
import {ApiError} from './api.js';
let socket = null;
export function connectRealtime(handlers) {
  stopRealtime();
  const session = getSession();
  if (!session || typeof window.io !== 'function') return;
  const current = window.io({auth: {sessionId: session.sessionId}, autoConnect: false, reconnection: true});
  socket = current;
  current.on('realtime:event', event => { if (socket === current) handlers.event(event); });
  current.on('connect', () => { if (socket === current) handlers.connect(); });
  current.on('disconnect', reason => { if (socket === current) handlers.disconnect(reason); });
  current.on('connect_error', error => {
    if (socket !== current) return;
    if (['SESSION_INVALID', 'SESSION_EXPIRED', 'SESSION_REQUIRED'].includes(error.data?.code)) handlers.ended(error.data.code);
    else handlers.disconnect('connect_error');
  });
  current.on('session:ended', value => { if (socket === current) handlers.ended(value.reason); });
  current.connect();
}
export function stopRealtime() { if (socket) { const current = socket; socket = null; current.removeAllListeners(); current.disconnect(); } }
export function sendText(roomId, content) {
  // Check at the last moment: emitting while disconnected would buffer a future command.
  if (!socket?.connected) return Promise.reject(new ApiError('OFFLINE', 'Chưa kết nối realtime. Bản nháp được giữ lại.'));
  return new Promise((resolve, reject) => {
    socket.timeout(10000).emit('message:send', {roomId, content}, (error, ack) => {
      if (error) return reject(new ApiError('ACK_UNKNOWN', 'Chưa xác định kết quả gửi. Đang tải lại lịch sử; hãy kiểm tra trước khi gửi lại.'));
      if (ack?.ok) resolve(ack.data);
      else reject(new ApiError(ack?.error?.code || 'REQUEST_FAILED', ack?.error?.message || 'Không thể gửi tin nhắn.', ack?.error?.status));
    });
  });
}
