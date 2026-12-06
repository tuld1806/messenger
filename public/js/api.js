import {getSession} from './session.js';
export class ApiError extends Error {
  constructor(code, message, status = 0) { super(message); this.code = code; this.status = status; }
}
export async function api(path, {method = 'GET', body, signal} = {}) {
  const headers = {};
  const session = getSession();
  if (session) headers.Authorization = `Bearer ${session.sessionId}`;
  if (body !== undefined && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  let response;
  try { response = await fetch(path, {method, headers, body, signal, cache: 'no-store'}); }
  catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new ApiError('NETWORK_ERROR', 'Không thể kết nối. Thao tác có thể đã được lưu; hãy kiểm tra lại trước khi gửi lần nữa.');
  }
  const value = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new ApiError(value.error?.code || 'REQUEST_FAILED', value.error?.message || 'Yêu cầu không thành công.', response.status);
    if (['SESSION_INVALID', 'SESSION_EXPIRED', 'SESSION_REQUIRED'].includes(error.code) && session
        && getSession()?.sessionId === session.sessionId) {
      window.dispatchEvent(new CustomEvent('messenger:session-ended', {detail: error.code}));
    }
    throw error;
  }
  return value;
}
export const roomPath = roomId => `/api/chatrooms/${encodeURIComponent(roomId)}`;
