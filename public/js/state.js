export const state = {
  me: null, publicRooms: [], mine: [], room: null, roomId: null, members: [],
  messages: new Map(), page: {hasMore: false, nextBeforeMessageId: null}, query: '',
  generation: 0, listGeneration: 0, identityGeneration: 0,
  connected: false, syncing: false, dirty: false, sending: false, loadingHistory: false,
  files: [], drafts: new Map(), unread: new Set(), unknownSend: false,
};
export const PERMISSIONS = Object.freeze({SEND: 1, EDIT: 2, DELETE: 4, KICK: 8, BAN: 16, MANAGE: 32, MUTE: 64, GRANT: 128});
export const permissionLabels = [[1, 'Gửi tin nhắn'], [2, 'Sửa tin của mình'], [4, 'Xóa tin người khác'], [8, 'Kick thành viên'], [16, 'Ban / unban'], [32, 'Quản lý phòng'], [64, 'Mute / unmute'], [128, 'Cấp quyền']];
export function activeMembership() { const m = state.room?.viewerMembership; return m?.isInRoom && !(m.statusBits & 2) ? m : null; }
export function can(bit) { const m = activeMembership(); return Boolean(m && (m.permissionBits & bit) === bit); }
export function canCompose() { const m = activeMembership(); return Boolean(state.me && m && !(m.statusBits & 1) && can(PERMISSIONS.SEND)); }
export function currentRequest(token, roomId, query) { return token === state.generation && roomId === state.roomId && query === state.query; }
export function upsertMessage(message) { if (message.roomId === state.roomId) state.messages.set(message.id, message); }
export function sortedMessages() { return [...state.messages.values()].sort((a, b) => a.sentAt - b.sentAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); }
