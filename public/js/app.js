import {api, ApiError, roomPath} from './api.js';
import {getSession, saveSession, clearSession} from './session.js';
import {state, PERMISSIONS as P, permissionLabels, can, activeMembership, canCompose, currentRequest, upsertMessage} from './state.js';
import {$, el, action, safeAsset, openDialog, notice, setPanels, renderAll, renderProfile, renderRooms, renderHeader, renderRoomInfo, renderMembers, renderMessages, renderComposer, renderConnection} from './render.js';
import {connectRealtime, stopRealtime, sendText} from './realtime.js';
import {validateFiles, encodeFiles, isRecording, startRecording, stopRecording} from './uploads.js';

let roomAbort;
let roomDirty = false;
let refreshTimer;
let syncRunning = false;
let recordingPending = false;
let inviteCode = new URL(location.href).searchParams.get('invite');
function report(error) { if (error.name !== 'AbortError') notice(error.message || 'Có lỗi xảy ra.', true); }
function renderRoom() { renderRooms(); renderHeader(); renderRoomInfo(); renderMembers(); renderMessages(); renderComposer(); }
function rememberDraft() {
  if (state.roomId) state.drafts.set(state.roomId, {text: $('composerText').value, files: [...state.files], unknown: state.unknownSend});
}
async function refreshLists() {
  const generation = ++state.listGeneration;
  const identity = state.identityGeneration;
  const [listing, mine] = await Promise.all([api('/api/chatrooms/listing?limit=100'), state.me ? api('/api/chatrooms/mine?limit=100') : Promise.resolve({data: []})]);
  if (generation !== state.listGeneration || identity !== state.identityGeneration) return;
  state.publicRooms = listing.data; state.mine = mine.data; renderRooms();
}
function messageQuery(beforeMessageId) {
  const params = new URLSearchParams({limit: '50'});
  if (state.query) params.set('q', state.query);
  if (beforeMessageId) params.set('beforeMessageId', beforeMessageId);
  return params;
}
async function loadRoom({scroll = false} = {}) {
  if (!state.roomId) return;
  roomAbort?.abort(); roomAbort = new AbortController();
  const token = ++state.generation, id = state.roomId, query = state.query, signal = roomAbort.signal;
  state.loadingHistory = true; roomDirty = false; $('historyStatus').textContent = 'Đang tải…';
  try {
    const [overview, history] = await Promise.all([
      api(`${roomPath(id)}/overview`, {signal}),
      api(`${roomPath(id)}/${query ? 'search' : 'history'}?${messageQuery()}`, {signal}),
    ]);
    const members = overview.data.viewerMembership?.isInRoom ? await api(`${roomPath(id)}/members`, {signal}) : {data: []};
    if (!currentRequest(token, id, query)) return;
    state.room = overview.data; state.members = members.data;
    state.messages = new Map(history.data.map(message => [message.id, message])); state.page = history.page;
    state.unread.delete(id); $('historyStatus').textContent = query ? `Kết quả cho “${query}”` : '';
    renderRoom(); renderMessages({scroll});
  } catch (error) {
    if (!currentRequest(token, id, query) || error.name === 'AbortError') return;
    state.room = null; state.members = []; state.messages.clear(); state.page = {hasMore: false, nextBeforeMessageId: null};
    $('historyStatus').textContent = error.message; renderRoom(); report(error);
  } finally {
    if (currentRequest(token, id, query)) {
      state.loadingHistory = false; $('loadOlder').disabled = false; renderComposer();
      if (roomDirty && !state.syncing) scheduleRefresh(false);
    }
  }
}
async function selectRoom(id) {
  if (state.sending) return notice('Hãy chờ thao tác gửi hiện tại hoàn tất.');
  rememberDraft(); stopRecording(true); updateRecordingUI(); roomAbort?.abort();
  state.generation++; state.roomId = id; state.room = null; state.members = []; state.messages.clear(); state.query = '';
  state.page = {hasMore: false, nextBeforeMessageId: null}; state.unread.delete(id);
  const draft = state.drafts.get(id); $('composerText').value = draft?.text || ''; state.files = draft?.files || []; state.unknownSend = Boolean(draft?.unknown);
  $('historyStatus').textContent = ''; setPanels(null); renderRoom();
  await loadRoom({scroll: true});
}
async function older() {
  if (!state.page.hasMore || state.loadingHistory) return;
  const token = state.generation, id = state.roomId, query = state.query;
  const oldHeight = $('messageScroll').scrollHeight;
  state.loadingHistory = true; $('loadOlder').disabled = true;
  try {
    const history = await api(`${roomPath(id)}/${query ? 'search' : 'history'}?${messageQuery(state.page.nextBeforeMessageId)}`);
    if (!currentRequest(token, id, query)) return;
    for (const message of history.data) if (!state.messages.has(message.id)) state.messages.set(message.id, message);
    state.page = history.page; renderMessages(); $('messageScroll').scrollTop = $('messageScroll').scrollHeight - oldHeight;
  } catch (error) {
    if (currentRequest(token, id, query)) { report(error); if (error.code === 'INVALID_CURSOR') await loadRoom(); }
  } finally {
    if (currentRequest(token, id, query)) { state.loadingHistory = false; $('loadOlder').disabled = false; if (roomDirty) scheduleRefresh(false); }
  }
}
function scheduleRefresh(full = true) {
  if (state.syncing) { state.dirty = true; return; }
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { (full ? resync() : loadRoom()).catch(report); }, 80);
}
async function resync() {
  if (syncRunning) { state.dirty = true; return; }
  const identity = state.identityGeneration;
  syncRunning = true; state.syncing = true; state.dirty = false; renderConnection(); renderComposer();
  try {
    if (getSession()) {
      const result = await api('/api/auth/me');
      if (identity !== state.identityGeneration) return;
      state.me = result.data; renderProfile();
    }
    await refreshLists();
    if (identity !== state.identityGeneration) return;
    await loadRoom();
  } catch (error) { if (identity === state.identityGeneration) report(error); }
  finally {
    syncRunning = false;
    if (identity === state.identityGeneration) {
      state.syncing = false; renderConnection(); renderComposer();
      if (state.dirty || roomDirty) scheduleRefresh();
    } else { state.syncing = false; if (getSession()) scheduleRefresh(); }
  }
}
function receiveEvent(event) {
  if (!event || typeof event.payload !== 'object' || !event.payload || event.type === 'CONNECTED') return;
  if (state.syncing) { state.dirty = true; return; }
  const {type, payload} = event;
  const id = payload.roomId || (type === 'ROOM_UPDATED' ? payload.id : null);
  if (type === 'USER_UPDATED') {
    if (payload.id === state.me?.id) { state.me = payload; renderProfile(); }
    for (const message of state.messages.values()) if (message.senderId === payload.id) message.sender = payload;
    renderMessages(); scheduleRefresh(); return;
  }
  if (type === 'ROOM_DELETED' && id === state.roomId) {
    state.generation++; roomAbort?.abort(); state.roomId = null; state.room = null; state.messages.clear(); state.members = []; state.page.hasMore = false;
    state.files = []; $('composerText').value = ''; renderRoom(); notice('Phòng đã bị xóa.');
  }
  if (type.startsWith('MESSAGE_')) {
    if (id !== state.roomId) { if (type === 'MESSAGE_CREATED') state.unread.add(id); renderRooms(); return; }
    if (state.loadingHistory) { roomDirty = true; return; }
    if (state.query) { scheduleRefresh(false); return; }
    if (type === 'MESSAGE_CREATED') upsertMessage(payload);
    if (type === 'MESSAGE_EDITED' && state.messages.has(payload.id)) upsertMessage(payload);
    if (type === 'MESSAGE_DELETED') state.messages.delete(payload.messageId);
    renderMessages(); return;
  }
  const targetId = payload.userId || payload.user?.id;
  if (id === state.roomId && targetId === state.me?.id) {
    const membership = state.room?.viewerMembership;
    if (membership && ['MEMBER_BANNED', 'MEMBER_KICKED', 'MEMBER_LEFT'].includes(type)) membership.isInRoom = false;
    if (membership && type === 'MEMBER_MUTED') membership.statusBits |= 1;
    if (membership && type === 'MEMBER_UNMUTED') membership.statusBits &= ~1;
    if (membership && type === 'MEMBER_PERMISSIONS_CHANGED') membership.permissionBits = payload.permissionBits;
    if (!canCompose()) { stopRecording(true); updateRecordingUI(); }
    renderComposer();
  }
  scheduleRefresh();
}
function beginRealtime() {
  connectRealtime({
    connect() { state.connected = true; renderConnection(); resync().catch(report); },
    disconnect() { state.connected = false; renderConnection(); renderComposer(); },
    event: receiveEvent,
    ended: endSession,
  });
}
function endSession(reason) {
  if (!getSession()) return;
  rememberDraft(); clearSession(); stopRealtime(); stopRecording(true); roomAbort?.abort();
  state.identityGeneration++; state.generation++; state.me = null; state.connected = false; state.syncing = false; state.sending = false;
  state.roomId = null; state.room = null; state.messages.clear(); state.members = []; state.mine = []; state.files = []; state.unknownSend = false; state.page.hasMore = false;
  state.drafts.clear(); $('composerText').value = ''; renderAll(); refreshLists().catch(report);
  notice(reason === 'logged_out' ? 'Phiên này đã đăng xuất.' : 'Phiên đăng nhập đã kết thúc. Hãy đăng nhập lại.', true);
  if (reason !== 'logged_out') authDialog(false);
}
window.addEventListener('messenger:session-ended', event => endSession(event.detail));
function authDialog(register = false) {
  openDialog({title: register ? 'Tạo tài khoản' : 'Chào mừng trở lại', description: register ? 'Tạo tài khoản để tham gia trò chuyện.' : 'Đăng nhập để kết nối với các phòng của bạn.', submit: register ? 'Đăng ký' : 'Đăng nhập',
    fields: [
      ...(register ? [{name: 'displayName', label: 'Tên hiển thị', required: true, autocomplete: 'name'}] : []),
      {name: 'username', label: 'Tên đăng nhập', required: true, autocomplete: 'username'},
      {name: 'password', label: 'Mật khẩu', type: 'password', required: true, autocomplete: register ? 'new-password' : 'current-password', help: register ? 'Ít nhất 6 ký tự, tối đa 72 byte UTF-8.' : ''},
    ], extras: [{label: register ? 'Đã có tài khoản? Đăng nhập' : 'Chưa có tài khoản? Đăng ký', run: () => authDialog(!register)}],
    async onSubmit(values) {
      if (register) await api('/api/auth/register', {method: 'POST', body: values});
      const result = await api('/api/auth/login', {method: 'POST', body: {username: values.username, password: values.password}});
      saveSession(result.data); state.me = result.data.user; state.identityGeneration++; renderProfile(); beginRealtime();
      await refreshLists(); renderComposer(); notice('Đăng nhập thành công.');
      if (inviteCode) setTimeout(() => inviteDialog(inviteCode), 0);
    },
  });
}
function requireLogin() { if (!state.me) { authDialog(); return false; } return true; }
async function mutate(path, method, body) {
  const result = await api(path, {method, ...(body === undefined ? {} : {body})});
  await resync(); return result.data;
}
function profileDialog() {
  if (!requireLogin()) return;
  openDialog({title: 'Hồ sơ của bạn', fields: [
    {name: 'displayName', label: 'Tên hiển thị', value: state.me.displayName, required: true},
    {name: 'presence', label: 'Trạng thái', type: 'select', value: state.me.presence, options: [{value: 'ONLINE', label: 'Trực tuyến'}, {value: 'AWAY', label: 'Vắng mặt'}, {value: 'BUSY', label: 'Bận'}, {value: 'OFFLINE', label: 'Ẩn trạng thái'}]},
    {name: 'statusText', label: 'Dòng trạng thái', value: state.me.statusText || ''},
  ], extras: [{label: 'Thay avatar', run: () => avatarDialog(false)}, {label: 'Xóa avatar', run: async () => { try { await mutate('/api/user/me/avatar', 'DELETE'); profileDialog(); } catch (error) { report(error); } }}],
  onSubmit: values => mutate('/api/user/me', 'PATCH', {...values, statusText: values.statusText || null})});
}
function avatarDialog(room) {
  const id = state.roomId;
  openDialog({title: room ? 'Avatar phòng' : 'Avatar của bạn', description: 'PNG, JPEG, WebP hoặc GIF · Tối đa 5 MiB.', submit: 'Tải avatar lên', fields: [{name: 'file', label: 'Chọn ảnh', type: 'file', required: true, accept: '.png,.jpg,.jpeg,.webp,.gif'}],
    async onSubmit({file}) { validateFiles([file]); const body = new FormData(); body.append('file', file); await mutate(room ? `${roomPath(id)}/avatar` : '/api/user/me/avatar', 'PUT', body); }});
}
function createRoomDialog() {
  if (!requireLogin()) return;
  openDialog({title: 'Tạo không gian mới', submit: 'Tạo phòng', fields: [
    {name: 'name', label: 'Tên phòng', required: true}, {name: 'motd', label: 'Lời giới thiệu (MOTD)', type: 'textarea'},
    {name: 'isPublic', label: 'Phòng công khai', type: 'checkbox', value: true, help: 'Bỏ chọn để tạo phòng riêng bằng mã mời.'},
    {name: 'inviteCode', label: 'Mã mời riêng (tùy chọn)', help: 'Chỉ nhập cho phòng riêng. Để trống để tự sinh mã.'},
  ], async onSubmit(values) {
    if (values.isPublic && values.inviteCode.trim()) throw new Error('Phòng công khai không dùng mã mời.');
    const result = await api('/api/chatrooms', {method: 'POST', body: values}); await refreshLists(); await selectRoom(result.data.id); notice('Đã tạo phòng.');
  }});
}
async function inviteDialog(initial = '') {
  if (!initial) return openDialog({title: 'Tham gia qua mã mời', submit: 'Xem trước', fields: [{name: 'code', label: 'Mã mời', required: true}], onSubmit: async ({code}) => { await showInvite(code.trim()); }});
  await showInvite(initial);
}
async function showInvite(code) {
  const result = await api(`/api/chatrooms/invite/${encodeURIComponent(code)}`); const room = result.data;
  inviteCode = code;
  openDialog({title: room.name, description: `${room.motd || 'Bạn được mời vào phòng riêng.'} · ${room.memberCount} thành viên`, submit: state.me ? 'Tham gia phòng' : 'Đăng nhập để tham gia',
    async onSubmit() {
      if (!state.me) { authDialog(); return; }
      try { await api(`/api/chatrooms/invite/${encodeURIComponent(code)}/join`, {method: 'POST'}); }
      catch (error) { if (error.code !== 'ALREADY_JOINED') throw error; }
      inviteCode = null; history.replaceState(null, '', '/'); await refreshLists(); await selectRoom(room.id);
    }});
}
function leaveDialog() {
  const id = state.roomId;
  openDialog({title: 'Rời phòng', description: 'Bạn có thể tham gia lại phòng công khai hoặc dùng mã mời còn hiệu lực.', submit: 'Rời phòng', fields: [{name: 'reason', label: 'Lý do (tùy chọn)', type: 'textarea'}, {name: 'silentLeave', label: 'Rời yên lặng', type: 'checkbox'}], async onSubmit(values) { await api(`${roomPath(id)}/leave`, {method: 'POST', body: values}); await resync(); }});
}
function roomSettingsDialog() {
  const id = state.roomId;
  openDialog({title: 'Cài đặt phòng', fields: [{name: 'name', label: 'Tên phòng', value: state.room.name, required: true}, {name: 'motd', label: 'Lời giới thiệu (MOTD)', type: 'textarea', value: state.room.motd}],
    extras: [{label: 'Thay avatar phòng', run: () => avatarDialog(true)}, {label: 'Xóa avatar phòng', run: async () => { try { await mutate(`${roomPath(id)}/avatar`, 'DELETE'); roomSettingsDialog(); } catch (error) { report(error); } }}],
    onSubmit: values => mutate(roomPath(id), 'PATCH', values)});
}
function roomInviteDialog() {
  const id = state.roomId;
  const code = state.room.inviteCode;
  const content = el('div', null, 'invite-display'); content.append(el('code', code || 'Chưa có mã mời'));
  if (code) { const link = el('a', `${location.origin}/?invite=${encodeURIComponent(code)}`); link.href = `/?invite=${encodeURIComponent(code)}`; link.target = '_blank'; link.rel = 'noopener noreferrer'; content.append(link); }
  openDialog({title: 'Mã mời & liên kết', description: 'Đổi mã làm liên kết cũ hết hiệu lực. Mã phân biệt chữ hoa/thường.', content, submit: 'Đổi mã mời', fields: [{name: 'inviteCode', label: 'Mã mới (để trống tự sinh)', help: '4–32 ký tự: A–Z, a–z, 0–9, _ và -.'}],
    async onSubmit(values) { await mutate(`${roomPath(id)}/invite-code`, 'POST', values); setTimeout(roomInviteDialog, 0); }});
}
function confirmDialog(title, description, submit, onSubmit) { openDialog({title, description, submit, onSubmit}); }
function moderationDialog(userId, fixedAction) {
  const id = state.roomId;
  const member = state.members.find(m => m.userId === userId);
  const banned = Boolean(member?.statusBits & 2), muted = Boolean(member?.statusBits & 1);
  const options = [];
  if (can(P.KICK) && member?.isInRoom) options.push({value: 'kick', label: 'Kick khỏi phòng'});
  if (can(P.BAN)) options.push({value: banned ? 'unban' : 'ban', label: banned ? 'Gỡ ban' : 'Ban khỏi phòng'});
  if (can(P.MUTE) && member?.isInRoom) options.push({value: muted ? 'unmute' : 'mute', label: muted ? 'Gỡ mute' : 'Mute: chặn gửi / sửa tin'});
  if (can(P.GRANT) && member?.isInRoom) options.push({value: 'permissions', label: 'Chỉnh quyền thành viên'});
  if (state.room.ownerId === state.me.id && member?.isInRoom) options.push({value: 'transfer', label: 'Chuyển quyền chủ phòng'});
  if (!options.length && !fixedAction) return notice('Không có thao tác phù hợp.');
  openDialog({title: `Quản lý ${member?.user.displayName || 'người dùng'}`, submit: 'Thực hiện', description: 'Mọi thao tác được kiểm tra quyền lại tại server.', fields: [
    ...(!userId ? [{name: 'userId', label: 'ID người dùng (UUID)', required: true}] : []),
    ...(!fixedAction ? [{name: 'action', label: 'Thao tác', type: 'select', options}] : []),
    {name: 'reason', label: 'Lý do (tùy chọn)', type: 'textarea'},
  ], async onSubmit(values) {
    const target = userId || values.userId.trim(); const command = fixedAction || values.action;
    if (command === 'permissions') { permissionsDialog(member); return; }
    if (command === 'transfer') { confirmDialog('Chuyển quyền chủ phòng?', 'Bạn sẽ trở thành thành viên thường với quyền gửi và sửa tin. Chủ mới sẽ có toàn bộ quyền.', 'Chuyển quyền', () => mutate(`${roomPath(id)}/transfer-ownership`, 'POST', {newOwnerId: target})); return; }
    await mutate(`${roomPath(id)}/members/${encodeURIComponent(target)}/${command}`, 'POST', {reason: values.reason});
  }});
}
function permissionsDialog(member) {
  const id = state.roomId; const owner = state.room.ownerId === state.me.id;
  openDialog({title: `Quyền của ${member.user.displayName}`, description: 'Bạn chỉ cấp được quyền mình đang có. Chỉ chủ phòng được cấp quyền quản lý quyền.', fields: permissionLabels.map(([bit, label]) => ({name: String(bit), label, type: 'checkbox', value: Boolean(member.permissionBits & bit), disabled: !owner && (bit === P.GRANT || !can(bit))})),
    onSubmit: values => mutate(`${roomPath(id)}/members/${member.userId}/permissions`, 'PUT', {permissionBits: permissionLabels.reduce((bits, [bit]) => values[bit] ? bits | bit : bits, 0)})});
}
function editMessageDialog(messageId) {
  const message = state.messages.get(messageId); if (!message) return;
  const id = state.roomId;
  openDialog({title: 'Sửa tin nhắn', description: 'Chỉ sửa tin của bạn. File bị bỏ sẽ được xóa sau khi lưu.', fields: [{name: 'content', label: 'Nội dung', type: 'textarea', value: message.content}, {name: 'keepAttachments', label: `Giữ ${message.attachments.length} tệp đính kèm hiện có`, type: 'checkbox', value: true}],
    onSubmit: values => mutate(`${roomPath(id)}/messages/${messageId}`, 'PATCH', values)});
}
async function previewAsset(url) {
  if (!safeAsset(url)) return;
  const response = await fetch(url, {method: 'HEAD'});
  if (!response.ok) throw new Error('Tệp không còn tồn tại.');
  const type = response.headers.get('Content-Type') || '';
  const content = el('div', null, 'asset-preview');
  let media;
  if (/^image\/(png|jpeg|webp|gif)(;|$)/i.test(type)) { media = el('img'); media.alt = 'Tệp ảnh đính kèm'; }
  else if (type.startsWith('audio/')) { media = el('audio'); media.controls = true; }
  else if (type.startsWith('video/')) { media = el('video'); media.controls = true; }
  if (media) { media.src = url; media.addEventListener('error', () => { content.append(el('p', 'Không xem được tệp này. Hãy dùng nút tải bên dưới.', 'muted')); }); content.append(media); }
  else content.append(el('p', 'Loại tệp này được cung cấp dưới dạng tải xuống.'));
  const link = el('a', '↧ Tải tệp'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; content.append(link);
  openDialog({title: 'Tệp đính kèm', content, submit: 'Đóng'});
  $('dialog').addEventListener('close', () => { if (media && 'pause' in media) { media.pause(); media.removeAttribute('src'); media.load(); } }, {once: true});
}
function updateRecordingUI() {
  $('recordButton').textContent = isRecording() ? '■' : '●'; $('recordButton').classList.toggle('recording', isRecording());
  $('recordButton').ariaLabel = isRecording() ? 'Dừng ghi âm' : 'Ghi âm tin nhắn'; $('cancelRecord').hidden = !isRecording();
}
async function toggleRecording() {
  if (recordingPending) return;
  if (isRecording()) { stopRecording(); updateRecordingUI(); return; }
  if (!canCompose()) return;
  if (state.files.length >= 5) throw new Error('Đã có 5 tệp, hãy bỏ bớt trước khi ghi âm.');
  const id = state.roomId, identity = state.identityGeneration;
  recordingPending = true;
  try {
    await startRecording(file => {
      if (file && id === state.roomId && identity === state.identityGeneration && canCompose()) {
        try { state.files = validateFiles([file], state.files); rememberDraft(); } catch (error) { report(error); }
      }
      updateRecordingUI(); renderComposer();
    });
    if (id !== state.roomId || identity !== state.identityGeneration || !canCompose()) stopRecording(true);
  } finally { recordingPending = false; updateRecordingUI(); }
}
async function sendMessage(event) {
  event.preventDefault();
  if (state.sending || !canCompose() || !state.connected || state.syncing || state.unknownSend) return;
  if (isRecording()) return notice('Dừng ghi âm trước khi gửi.', true);
  const content = $('composerText').value;
  if ([...content].length > 4000) return notice('Nội dung tối đa 4.000 ký tự.', true);
  if (!content.trim() && !state.files.length) return;
  const id = state.roomId, identity = state.identityGeneration, sessionId = getSession()?.sessionId;
  const isCurrentIdentity = () => identity === state.identityGeneration && sessionId === getSession()?.sessionId;
  const files = [...state.files]; state.sending = true; renderComposer();
  try {
    let message;
    if (files.length) {
      const uploadedFiles = await encodeFiles(files);
      const response = await api(`${roomPath(id)}/messages`, {method: 'POST', body: {content, uploadedFiles}}); message = response.data;
    } else message = await sendText(id, content);
    // Only UUID upserts: the ack and sender's broadcast may arrive in either order.
    if (isCurrentIdentity() && state.roomId === id) {
      if (!state.query) { upsertMessage(message); renderMessages({scroll: true}); } else scheduleRefresh(false);
      $('composerText').value = ''; state.files = []; state.unknownSend = false; state.drafts.delete(id);
    }
  } catch (error) {
    if (!isCurrentIdentity() || state.roomId !== id) return;
    report(error);
    if (['ACK_UNKNOWN', 'NETWORK_ERROR'].includes(error.code)) { state.unknownSend = true; await loadRoom(); }
    else if (error.status === 403) await loadRoom();
  } finally { if (isCurrentIdentity()) { state.sending = false; renderComposer(); $('composerText').focus(); } }
}
const commands = {
  'login': () => authDialog(), 'register': () => authDialog(true), 'profile': profileDialog,
  'logout': () => confirmDialog('Đăng xuất phiên này?', 'Các tab dùng chung phiên sẽ đăng xuất. Phiên đăng nhập khác vẫn hoạt động.', 'Đăng xuất', async () => { await api('/api/auth/logout', {method: 'POST'}); endSession('logged_out'); }),
  'create-room': createRoomDialog, 'invite': () => inviteDialog(), 'select-room': data => selectRoom(data.roomId),
  'rooms-panel': () => setPanels('rooms'), 'members-panel': () => setPanels('members'), 'close-panels': () => setPanels(null),
  'older': older, 'clear-search': async () => { state.query = ''; $('searchInput').value = ''; await loadRoom({scroll: true}); },
  'join-room': async () => { if (!requireLogin()) return; if (!state.room.isPublic) return inviteDialog(); await mutate(`${roomPath(state.roomId)}/join`, 'POST', {}); },
  'leave-room': leaveDialog, 'room-settings': roomSettingsDialog, 'room-invite': roomInviteDialog,
  'delete-room': () => { const id = state.roomId; confirmDialog('Xóa phòng vĩnh viễn?', 'Tin nhắn và tệp trong phòng sẽ bị xóa. Không thể hoàn tác.', 'Xóa phòng', async () => { await api(roomPath(id), {method: 'DELETE'}); await selectRoom(null); await refreshLists(); }); },
  'manage-member': data => moderationDialog(data.userId), 'ban-by-id': () => moderationDialog(null, 'ban'),
  'edit-message': data => editMessageDialog(data.messageId),
  'delete-message': data => { const id = state.roomId; confirmDialog('Xóa tin nhắn?', 'Tệp đính kèm cũng sẽ được xóa. Không thể hoàn tác.', 'Xóa tin', () => mutate(`${roomPath(id)}/messages/${data.messageId}`, 'DELETE')); },
  'preview-asset': data => previewAsset(data.url),
  'attach': () => $('attachmentInput').click(), 'remove-file': data => { state.files.splice(Number(data.index), 1); renderComposer(); },
  'record': toggleRecording, 'cancel-record': () => { stopRecording(true); updateRecordingUI(); },
  'resolve-unknown': () => { state.unknownSend = false; renderComposer(); },
};
document.addEventListener('click', event => {
  const target = event.target.closest('[data-action]');
  if (target && !target.disabled && commands[target.dataset.action]) Promise.resolve().then(() => commands[target.dataset.action](target.dataset)).catch(report);
});
$('composerForm').addEventListener('submit', sendMessage);
$('composerText').addEventListener('input', () => { renderComposer(); rememberDraft(); });
$('composerText').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); $('composerForm').requestSubmit(); } });
$('attachmentInput').addEventListener('change', event => { try { state.files = validateFiles(event.target.files, state.files); renderComposer(); rememberDraft(); } catch (error) { report(error); } finally { event.target.value = ''; } });
$('searchForm').addEventListener('submit', event => { event.preventDefault(); state.query = $('searchInput').value.trim(); loadRoom({scroll: true}).catch(report); });
window.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('dialog').open) setPanels(null); });
window.addEventListener('online', () => { if (state.me) scheduleRefresh(); else refreshLists().catch(report); });
renderAll();
(async () => {
  const bootSession = getSession()?.sessionId, bootIdentity = state.identityGeneration;
  if (bootSession) {
    try {
      const result = await api('/api/auth/me');
      if (bootIdentity !== state.identityGeneration || bootSession !== getSession()?.sessionId) return;
      state.me = result.data; renderProfile(); beginRealtime();
    } catch (error) {
      if (bootIdentity === state.identityGeneration && bootSession === getSession()?.sessionId) endSession(error.code);
    }
  }
  await refreshLists();
  if (inviteCode) await inviteDialog(inviteCode);
})().catch(report);
