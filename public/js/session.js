const SESSION_KEY = 'messenger.session';
let current = null;
try {
  const stored = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  if (stored && typeof stored.sessionId === 'string' && Number.isSafeInteger(stored.expiresAt)) current = stored;
} catch { sessionStorage.removeItem(SESSION_KEY); }
export function getSession() { return current; }
export function saveSession(value) {
  current = {sessionId: value.sessionId, expiresAt: value.expiresAt};
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(current));
}
export function clearSession() { current = null; sessionStorage.removeItem(SESSION_KEY); }
