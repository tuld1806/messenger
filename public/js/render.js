import {state, PERMISSIONS as P, can, canCompose, activeMembership, sortedMessages} from './state.js';
export const $ = id => document.getElementById(id);
export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
export function action(label, name, data = {}, className = '') {
  const button = el('button', label, className);
  button.type = 'button'; button.dataset.action = name;
  Object.assign(button.dataset, data);
  return button;
}
export function safeAsset(value) { return typeof value === 'string' && /^\/api\/assets\/[0-9a-f-]{36}$/i.test(value) ? value : null; }
function avatar(user, className = '') {
  const box = el('span', user.displayName?.trim().slice(0, 1).toUpperCase() || '#', `avatar ${className}`);
  const url = safeAsset(user.avatarUrl);
  if (url) { const image = el('img'); image.src = url; image.alt = ''; image.loading = 'lazy'; image.addEventListener('error', () => image.remove()); box.append(image); }
  return box;
}
const presenceNames = {ONLINE: 'Trực tuyến', OFFLINE: 'Ngoại tuyến', AWAY: 'Vắng mặt', BUSY: 'Bận'};
export function renderProfile() {
  const box = $('profileBar'); box.replaceChildren();
  if (!state.me) { box.append(el('span', 'Khám phá cùng mọi người', 'muted'), action('Đăng nhập', 'login', {}, 'primary'), action('Đăng ký', 'register')); return; }
  const user = state.me;
  const info = el('div', null, 'profile-copy'); info.append(el('strong', user.displayName), el('small', `${presenceNames[user.presence]}${user.statusText ? ` · ${user.statusText}` : ''}`, `presence ${user.presence.toLowerCase()}`));
  box.append(avatar(user), info, action('⚙', 'profile', {}, 'icon'), action('↪', 'logout', {}, 'icon'));
  box.querySelector('[data-action="profile"]').ariaLabel = 'Chỉnh sửa hồ sơ';
  box.querySelector('[data-action="logout"]').ariaLabel = 'Đăng xuất';
}
export function renderRooms() {
  function list(container, rooms, empty) {
    container.replaceChildren();
    if (!rooms.length) container.append(el('p', empty, 'sidebar-empty'));
    for (const room of rooms) {
      const button = action('', 'select-room', {roomId: room.id}, `room-item${state.roomId === room.id ? ' selected' : ''}`);
      button.append(el('span', room.isPublic ? '#' : '◇', 'room-symbol'), el('span', room.name, 'room-name'), el('small', String(room.memberCount), 'room-count'));
      button.setAttribute('aria-current', state.roomId === room.id ? 'page' : 'false');
      if (state.unread.has(room.id)) button.append(el('span', '•', 'unread-dot'));
      container.append(button);
    }
  }
  list($('myRoomList'), state.mine, state.me ? 'Chưa tham gia phòng nào.' : 'Đăng nhập để lưu phòng của bạn.');
  list($('roomList'), state.publicRooms, 'Chưa có phòng công khai.');
  $('myRoomCount').textContent = state.mine.length || '';
}
export function renderHeader() {
  const room = state.room;
  const heading = $('roomHeading'); heading.replaceChildren();
  heading.append(el('span', '#', 'hash'));
  const info = el('div'); info.append(el('h1', room?.name || 'Chào mừng đến Messenger'), el('p', room?.motd || (room ? 'Một nơi để kết nối và chia sẻ.' : 'Chọn phòng công khai hoặc tạo không gian riêng.'))); heading.append(info);
  $('searchBar').hidden = !room;
  $('membersToggle').hidden = !room;
  $('clearSearch').hidden = !state.query;
  $('searchInput').value = state.query;
}
export function renderConnection() {
  const bar = $('connectionStatus');
  bar.classList.toggle('disconnected', Boolean(state.me && !state.connected));
  bar.classList.toggle('syncing', state.syncing);
  bar.textContent = !state.me ? 'Bạn đang xem với tư cách khách · Đăng nhập để trò chuyện'
    : state.syncing ? 'Đang đồng bộ lại dữ liệu…'
      : state.connected ? '● Đã kết nối · Các thay đổi được cập nhật trực tiếp' : 'Mất kết nối realtime · Bản nháp được giữ, không tự gửi lại';
}
export function renderRoomInfo() {
  const box = $('roomInfo'); box.replaceChildren();
  const room = state.room;
  if (!room) { box.append(el('div', '#', 'room-emblem'), el('h3', 'Mọi cuộc trò chuyện đều bắt đầu từ đây'), el('p', 'Tham gia một phòng công khai hoặc tạo phòng riêng với mã mời.', 'muted')); $('memberList').replaceChildren(); return; }
  box.append(avatar({displayName: room.name, avatarUrl: room.avatarUrl}, 'room-avatar'), el('h3', room.name), el('p', room.isPublic ? 'PHÒNG CÔNG KHAI' : 'PHÒNG RIÊNG TƯ', 'eyebrow'), el('p', room.motd || 'Chưa có lời giới thiệu.', 'room-motd'), el('p', `${room.memberCount} thành viên`, 'muted'));
  const actions = el('div', null, 'room-actions');
  if (!activeMembership()) actions.append(action(state.me ? 'Tham gia phòng' : 'Đăng nhập để tham gia', 'join-room', {}, 'primary'));
  else if (room.ownerId !== state.me?.id) actions.append(action('Rời phòng', 'leave-room', {}, 'danger-text'));
  if (can(P.MANAGE)) {
    actions.append(action('Cài đặt phòng', 'room-settings'));
    if (!room.isPublic) actions.append(action('Mã mời & liên kết', 'room-invite'));
  }
  if (room.ownerId === state.me?.id) actions.append(action('Xóa phòng', 'delete-room', {}, 'danger-text'));
  box.append(actions);
}
export function renderMembers() {
  const list = $('memberList'); list.replaceChildren();
  if (!state.room) return;
  const active = state.members.filter(m => m.isInRoom && !(m.statusBits & 2));
  list.append(el('h2', `THÀNH VIÊN — ${state.room.memberCount}`));
  const rows = activeMembership() ? state.members : (state.room.members || []).map(user => ({user, userId: user.id, permissionBits: 0, statusBits: 0, isInRoom: true}));
  if (!rows.length) list.append(el('p', 'Chưa có thành viên để hiển thị.', 'muted'));
  for (const member of rows) {
    const row = el('div', null, 'member-row'); row.dataset.userId = member.userId;
    const info = el('div', null, 'member-copy'); const name = el('strong', member.user.displayName);
    if (member.userId === state.room.ownerId) name.append(el('span', ' ♛', 'owner-badge'));
    info.append(name, el('small', member.statusBits & 2 ? 'Đã bị ban' : member.statusBits & 1 ? 'Đang bị mute' : presenceNames[member.user.presence], `presence ${member.user.presence.toLowerCase()}`));
    row.append(avatar(member.user), info);
    const own = member.userId === state.me?.id;
    const ownerTarget = member.userId === state.room.ownerId;
    const manager = can(P.KICK) || can(P.BAN) || can(P.MUTE) || can(P.GRANT) || state.room.ownerId === state.me?.id;
    if (!own && !ownerTarget && manager) { const button = action('⋯', 'manage-member', {userId: member.userId}, 'icon'); button.ariaLabel = `Quản lý ${member.user.displayName}`; row.append(button); }
    list.append(row);
  }
  if (can(P.BAN)) list.append(action('Ban theo ID người dùng', 'ban-by-id', {}, 'subtle wide'));
  if (state.room.memberCount > active.length && !activeMembership()) list.append(el('p', 'Tham gia phòng để xem đầy đủ danh sách.', 'muted'));
}
export function renderMessages({scroll = false} = {}) {
  const list = $('messages'); const scroller = $('messageScroll');
  const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 140;
  $('loadOlder').hidden = !state.roomId || !state.page.hasMore;
  list.replaceChildren();
  if (!state.roomId) {
    const welcome = el('div', null, 'welcome'); welcome.append(el('span', '#', 'welcome-icon'), el('p', 'MỘT NƠI ĐỂ KẾT NỐI', 'eyebrow'), el('h2', 'Cuộc trò chuyện tiếp theo\nbắt đầu từ đây.'), el('p', 'Khám phá phòng công khai ở bên trái hoặc tạo một không gian riêng cho nhóm của bạn.', 'muted'), action('Khám phá phòng', 'rooms-panel', {}, 'primary')); list.append(welcome); return;
  }
  const messages = sortedMessages();
  if (!messages.length) list.append(el('div', state.query ? 'Không tìm thấy tin nhắn phù hợp.' : 'Chưa có tin nhắn. Hãy bắt đầu cuộc trò chuyện!', 'empty-state'));
  let previousDay;
  for (const message of messages) {
    const day = new Date(message.sentAt).toLocaleDateString('vi-VN');
    if (day !== previousDay) { list.append(el('div', day, 'date-separator')); previousDay = day; }
    const article = el('article', null, 'message'); article.dataset.messageId = message.id;
    const body = el('div', null, 'message-body'); const meta = el('div', null, 'message-meta');
    const time = el('time', new Date(message.sentAt).toLocaleTimeString('vi-VN', {hour: '2-digit', minute: '2-digit'})); time.dateTime = new Date(message.sentAt).toISOString();
    meta.append(el('strong', message.sender.displayName), time); body.append(meta, el('p', message.content, 'message-content'));
    for (const url of message.attachments) {
      const asset = safeAsset(url); if (!asset) continue;
      const attachment = el('div', null, 'attachment'); const link = el('a', '↧ Tải tệp đính kèm'); link.href = asset; link.target = '_blank'; link.rel = 'noopener noreferrer';
      attachment.append(el('span', '▤', 'attachment-icon'), link, action('Xem trước', 'preview-asset', {url: asset}, 'subtle')); body.append(attachment);
    }
    const tools = el('div', null, 'message-tools');
    const own = state.me?.id === message.senderId;
    if (own && can(P.EDIT) && !(activeMembership()?.statusBits & 1)) tools.append(action('Sửa', 'edit-message', {messageId: message.id}, 'subtle'));
    if (activeMembership() && (own || can(P.DELETE))) tools.append(action('Xóa', 'delete-message', {messageId: message.id}, 'subtle danger-text'));
    article.append(avatar(message.sender), body, tools); list.append(article);
  }
  $('loadOlder').hidden = !state.page.hasMore;
  $('loadOlder').disabled = state.loadingHistory;
  if (scroll || nearBottom) scroller.scrollTop = scroller.scrollHeight;
}
export function renderComposer() {
  const usable = canCompose();
  const online = state.connected && !state.syncing;
  const disabled = !usable || state.sending;
  $('composerText').disabled = disabled;
  $('sendButton').disabled = disabled || !online || state.unknownSend;
  $('sendButton').textContent = state.sending ? 'Đang gửi…' : 'Gửi ↗';
  $('attachButton').disabled = disabled;
  $('recordButton').disabled = disabled;
  $('composerText').placeholder = state.room ? `Nhắn vào # ${state.room.name}` : 'Chọn một phòng…';
  $('composerHint').textContent = !state.room ? 'Chọn một phòng để bắt đầu.'
    : !state.me ? 'Đăng nhập để tham gia và gửi tin nhắn.'
      : !activeMembership() ? 'Tham gia phòng để gửi tin nhắn.'
        : activeMembership().statusBits & 1 ? 'Bạn đang bị mute trong phòng này.'
          : !can(P.SEND) ? 'Bạn chưa được cấp quyền gửi tin nhắn.'
            : state.unknownSend ? 'Kết quả gửi chưa rõ. Kiểm tra lịch sử rồi chọn xác nhận bên dưới.'
              : !online ? 'Đang chờ kết nối · Bản nháp sẽ không tự gửi.' : 'Enter để gửi · Shift + Enter để xuống dòng · Tối đa 5 tệp × 5 MiB';
  $('characterCount').textContent = `${[...$('composerText').value].length} / 4000`;
  const queue = $('fileQueue'); queue.replaceChildren();
  state.files.forEach((file, index) => { const item = el('div', null, 'queued-file'); item.append(el('span', `${file.name} · ${(file.size / 1024).toFixed(1)} KiB`), action('×', 'remove-file', {index: String(index)}, 'icon')); queue.append(item); });
  if (state.unknownSend) queue.append(action('Tôi đã kiểm tra lịch sử · Cho phép gửi bản nháp', 'resolve-unknown', {}, 'warning-button'));
}
let noticeTimer;
export function notice(message, error = false) {
  const box = $('notice'); box.textContent = message; box.hidden = false; box.classList.toggle('notice-error', error);
  clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { box.hidden = true; }, error ? 12000 : 5000);
}
let dialogVersion = 0;
export function openDialog({title, description = '', fields = [], submit = 'Lưu', onSubmit, extras = [], content}) {
  const dialog = $('dialog'); if (dialog.open) dialog.close();
  const version = ++dialogVersion; const returnFocus = document.activeElement;
  $('dialogTitle').textContent = title; $('dialogDescription').textContent = description;
  $('dialogError').hidden = true; $('dialogError').textContent = ''; $('dialogSubmit').textContent = submit; $('dialogSubmit').disabled = false;
  const root = $('dialogFields'); root.replaceChildren();
  for (const field of fields) {
    const group = el('div', null, field.type === 'checkbox' ? 'field checkbox-field' : 'field');
    const label = el('label', field.label); const id = `field-${field.name}`; label.htmlFor = id;
    const input = el(field.type === 'textarea' ? 'textarea' : field.type === 'select' ? 'select' : 'input'); input.id = id; input.name = field.name;
    if (field.type === 'select') for (const option of field.options) { const node = el('option', option.label); node.value = option.value; input.append(node); }
    else if (field.type !== 'textarea') input.type = field.type || 'text';
    if (field.type === 'checkbox') input.checked = Boolean(field.value); else if (field.type !== 'file') input.value = field.value ?? '';
    if (field.required) input.required = true;
    if (field.accept) input.accept = field.accept;
    if (field.autocomplete) input.autocomplete = field.autocomplete;
    if (field.placeholder) input.placeholder = field.placeholder;
    if (field.disabled) input.disabled = true;
    if (field.type === 'textarea') input.rows = 4;
    group.append(label, input); if (field.help) group.append(el('small', field.help, 'muted')); root.append(group);
  }
  if (content) root.append(content);
  const extraRoot = $('dialogExtras'); extraRoot.replaceChildren();
  for (const extra of extras) { const button = el('button', extra.label, extra.className || 'subtle'); button.type = 'button'; button.addEventListener('click', extra.run); extraRoot.append(button); }
  $('dialogForm').onsubmit = async event => {
    event.preventDefault(); if ($('dialogSubmit').disabled) return;
    const values = {};
    for (const field of fields) { const input = document.getElementById(`field-${field.name}`); values[field.name] = field.type === 'checkbox' ? input.checked : field.type === 'file' ? input.files[0] : input.value; }
    $('dialogSubmit').disabled = true; $('dialogError').hidden = true;
    try { await onSubmit?.(values); if (version === dialogVersion) dialog.close(); }
    catch (error) { if (version === dialogVersion && dialog.open) { $('dialogError').textContent = error.message || 'Không thể hoàn tất yêu cầu.'; $('dialogError').hidden = false; } }
    finally { if (version === dialogVersion) $('dialogSubmit').disabled = false; }
  };
  dialog.onclose = () => { if (returnFocus?.isConnected) returnFocus.focus(); else $('composerText').focus(); };
  dialog.showModal();
  setTimeout(() => root.querySelector('input:not([type="checkbox"]),textarea,select')?.focus(), 0);
}
$('dialogClose').addEventListener('click', () => $('dialog').close());
$('dialogCancel').addEventListener('click', () => $('dialog').close());
export function setPanels(name) {
  document.body.classList.toggle('show-rooms', name === 'rooms'); document.body.classList.toggle('show-members', name === 'members'); $('panelBackdrop').hidden = !name;
}
export function renderAll() { renderProfile(); renderRooms(); renderHeader(); renderRoomInfo(); renderMembers(); renderMessages(); renderComposer(); renderConnection(); }
