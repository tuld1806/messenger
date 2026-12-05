// ─────────────────── STATE ───────────────────
const API = '';          // same origin
let token = localStorage.getItem('messenger_token') || null;
let me = JSON.parse(localStorage.getItem('messenger_user') || 'null');
let socket = null;
let currentChatBoxId = null;
let currentPartnerId = null;
let onlineUserIds = new Set();
let typingTimer = null;

// ─────────────────── AUTH FLOW ───────────────────
let isLoginMode = true;

document.getElementById('authToggleLink').addEventListener('click', e => {
  e.preventDefault();
  isLoginMode = !isLoginMode;
  document.getElementById('authSubmitBtn').textContent = isLoginMode ? 'Đăng nhập' : 'Đăng ký';
  document.getElementById('authToggleText').textContent = isLoginMode ? 'Chưa có tài khoản?' : 'Đã có tài khoản?';
  document.getElementById('authToggleLink').textContent = isLoginMode ? ' Đăng ký' : ' Đăng nhập';
  document.getElementById('inputName').style.display = isLoginMode ? 'none' : 'block';
  document.getElementById('authSubtitle').textContent = isLoginMode ? 'Đăng nhập để bắt đầu trò chuyện' : 'Tạo tài khoản mới';
  clearAuthError();
});

document.getElementById('authForm').addEventListener('submit', async e => {
  e.preventDefault();
  clearAuthError();
  const username = document.getElementById('inputUsername').value.trim();
  const password = document.getElementById('inputPassword').value;
  const name = document.getElementById('inputName').value.trim();

  const endpoint = isLoginMode ? '/api/auth/login' : '/api/auth/register';
  const body = isLoginMode ? { username, password } : { username, password, name };

  try {
    const res = await fetch(`${API}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.message);
    saveSession(data.data.user, data.data.token);
    initApp();
  } catch (err) {
    showAuthError(err.message);
  }
});

function quickLogin(username, password) {
  document.getElementById('inputUsername').value = username;
  document.getElementById('inputPassword').value = password;
  isLoginMode = true;
  document.getElementById('authSubmitBtn').textContent = 'Đăng nhập';
  document.getElementById('authForm').requestSubmit();
}

function saveSession(user, tk) {
  me = user;
  token = tk;
  localStorage.setItem('messenger_token', tk);
  localStorage.setItem('messenger_user', JSON.stringify(user));
}

function clearSession() {
  me = null; token = null;
  localStorage.removeItem('messenger_token');
  localStorage.removeItem('messenger_user');
}

function showAuthError(msg) {
  const el = document.getElementById('authError');
  el.textContent = msg;
  el.style.display = 'block';
}
function clearAuthError() {
  document.getElementById('authError').style.display = 'none';
}

// ─────────────────── INIT APP ───────────────────
function initApp() {
  if (!me || !token) return;

  document.getElementById('authOverlay').style.display = 'none';
  document.getElementById('appContainer').style.display = 'flex';

  // Populate my info
  document.getElementById('myName').textContent = me.name || me.username;
  document.getElementById('myAvatar').src = me.avatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${me.username}`;

  connectSocket();
  loadConversations();

  document.getElementById('logoutBtn').addEventListener('click', logout);
  document.getElementById('sendBtn').addEventListener('click', sendMessage);
  document.getElementById('attachBtn').addEventListener('click', () => document.getElementById('fileInput').click());
  document.getElementById('fileInput').addEventListener('change', onFilesSelected);
  document.getElementById('messageInput').addEventListener('keypress', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });

  // Typing events
  document.getElementById('messageInput').addEventListener('input', () => {
    if (socket && currentChatBoxId) {
      socket.emit('typing', { chatBoxId: currentChatBoxId });
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => {
        socket.emit('stop_typing', { chatBoxId: currentChatBoxId });
      }, 1500);
    }
  });

  // User search
  document.getElementById('searchInput').addEventListener('input', debounce(onSearch, 300));
}

function logout() {
  if (socket) socket.disconnect();
  clearSession();
  location.reload();
}

// ─────────────────── SOCKET.IO ───────────────────
function connectSocket() {
  socket = io({ auth: { token } });

  socket.on('connect', () => console.log('[Socket] Connected:', socket.id));
  socket.on('connect_error', err => console.error('[Socket] Error:', err.message));

  socket.on('user_status', ({ userId, status }) => {
    if (status === 'online') onlineUserIds.add(userId);
    else onlineUserIds.delete(userId);
    updateOnlineUI(userId, status);
  });

  // receive_message: gửi tới cả phòng chat; message_persisted: Worker đã lưu xong vào DB.
  // Hai sự kiện có thể tới cùng lúc, upsertMessage đảm bảo không hiện trùng.
  const onIncomingMessage = result => {
    if (!result || !result.message) return;
    if (result.chatBoxId === currentChatBoxId) {
      upsertMessage(result.message);
    }
    refreshConversationPreview(result);
  };
  socket.on('receive_message', onIncomingMessage);
  socket.on('message_persisted', onIncomingMessage);

  // Server chặn vì gửi quá 5 tin nhắn/giây (Rate Limiter)
  socket.on('rate_limited', payload => {
    showToast(payload?.message || 'Bạn đang gửi tin nhắn quá nhanh, vui lòng chờ 1 giây.', 'warning');
  });

  socket.on('disconnect', reason => {
    if (reason !== 'io client disconnect') showToast('Mất kết nối tới máy chủ, đang kết nối lại…', 'warning', 5000);
  });
  socket.io.on('reconnect', () => {
    showToast('Đã kết nối lại.', 'info', 2000);
    if (currentChatBoxId) socket.emit('join_chat', { chatBoxId: currentChatBoxId });
    loadConversations();
  });

  socket.on('conversation_updated', result => {
    refreshConversationPreview(result);
  });

  socket.on('typing', ({ chatBoxId, username }) => {
    if (chatBoxId === currentChatBoxId) showTyping(`${username} đang gõ…`);
  });

  socket.on('stop_typing', ({ chatBoxId }) => {
    if (chatBoxId === currentChatBoxId) hideTyping();
  });
}

// ─────────────────── CONVERSATIONS ───────────────────
async function loadConversations() {
  try {
    const res = await apiFetch('/api/messages/conversations');
    const convs = res.data;
    renderConversations(convs);
  } catch (e) {
    console.error(e);
  }
}

function renderConversations(convs) {
  const list = document.getElementById('conversationList');
  if (!convs.length) {
    list.innerHTML = '<p style="text-align:center;color:#475569;padding:24px;font-size:13px;">Chưa có cuộc trò chuyện nào</p>';
    return;
  }
  list.innerHTML = convs.map(c => convItemHTML(c)).join('');
  list.querySelectorAll('.conv-item').forEach(el => {
    el.addEventListener('click', () => openChat(
      parseInt(el.dataset.chatboxId),
      parseInt(el.dataset.partnerId),
      el.dataset.partnerName,
      el.dataset.partnerAvatar
    ));
  });
}

function convItemHTML(c) {
  const partner = c.partner;
  const lastMsg = c.lastMessage;
  const isOnline = onlineUserIds.has(partner.id);
  const timeStr = lastMsg ? formatTime(lastMsg.createdAt) : '';
  const lastText = lastMsg
    ? (lastMsg.content || (lastMsg.attachments?.length ? `[${lastMsg.attachments.length} tệp đính kèm]` : ''))
    : '';
  const isMine = lastMsg && (lastMsg.sender?.id === me.id || lastMsg.senderId === me.id);
  const preview = lastMsg ? (isMine ? `Bạn: ${lastText}` : lastText) : 'Bắt đầu trò chuyện';

  return `
    <div class="conv-item" id="conv-${c.chatBoxId}"
      data-chatbox-id="${c.chatBoxId}"
      data-partner-id="${partner.id}"
      data-partner-name="${partner.name || partner.username}"
      data-partner-avatar="${partner.avatar || ''}">
      <div class="avatar-wrapper">
        <img class="user-avatar" src="${partner.avatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${partner.username}`}" style="width:46px;height:46px;" />
        <span class="status-dot ${isOnline ? 'online' : ''}" id="status-${partner.id}"></span>
      </div>
      <div class="conv-details">
        <div class="conv-name-row">
          <span class="conv-name">${partner.name || partner.username}</span>
          <span class="conv-time">${timeStr}</span>
        </div>
        <div class="conv-last-msg">${escHtml(preview)}</div>
      </div>
    </div>`;
}

function refreshConversationPreview(result) {
  loadConversations();
}

// ─────────────────── OPEN CHAT ───────────────────
async function openChat(chatBoxId, partnerId, partnerName, partnerAvatar) {
  currentChatBoxId = chatBoxId;
  currentPartnerId = partnerId;

  // Leave previous room
  if (socket) socket.emit('leave_chat', { chatBoxId: -1 });

  // Update active conv in sidebar
  document.querySelectorAll('.conv-item').forEach(el => el.classList.remove('active'));
  const convEl = document.getElementById(`conv-${chatBoxId}`);
  if (convEl) convEl.classList.add('active');

  // Show partner info
  document.getElementById('partnerName').textContent = partnerName;
  document.getElementById('partnerAvatar').src = partnerAvatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${partnerName}`;
  const isOnline = onlineUserIds.has(partnerId);
  document.getElementById('partnerStatus').className = `status-dot ${isOnline ? 'online' : ''}`;
  document.getElementById('partnerOnlineStatus').textContent = isOnline ? '● Trực tuyến' : 'Ngoại tuyến';
  document.getElementById('partnerOnlineStatus').style.color = isOnline ? '#10b981' : '#64748b';

  // Show chat panel
  document.getElementById('emptyChatState').style.display = 'none';
  document.getElementById('chatPanel').style.display = 'flex';

  // Join socket room
  if (socket) socket.emit('join_chat', { chatBoxId });

  // Load messages
  try {
    const res = await apiFetch(`/api/messages/history/${chatBoxId}`);
    const messages = res.data.messages;
    renderMessages(messages);
  } catch (e) {
    console.error(e);
  }

  document.getElementById('messageInput').focus();
}

function renderMessages(messages) {
  const body = document.getElementById('messagesBody');
  body.innerHTML = messages.map(m => msgHTML(m)).join('');
  body.scrollTop = body.scrollHeight;
}

function msgKey(m) {
  return m.clientMessageId || (m.id ? `id_${m.id}` : '');
}

function msgHTML(m) {
  const isSent = m.senderId === me.id || m.sender?.id === me.id;
  const key = msgKey(m);
  const pending = m.status === 'queued' || m.status === 'sending';
  const attachments = Array.isArray(m.attachments) ? m.attachments : [];
  const mediaHTML = attachments.length
    ? `<div class="message-media count-${Math.min(attachments.length, 4)}">${attachments.map(attachmentHTML).join('')}</div>`
    : '';
  const textHTML = m.content ? `<div class="message-text">${escHtml(m.content)}</div>` : '';
  const statusText = m.status === 'sending' ? 'Đang gửi…' : m.status === 'queued' ? 'Đã gửi · đang lưu' : '';

  return `
    <div class="message-bubble ${isSent ? 'sent' : 'received'} ${pending ? 'pending' : ''} ${attachments.length ? 'has-media' : ''}"
      data-msg-key="${escHtml(key)}">
      ${mediaHTML}
      ${textHTML}
      <div class="message-time">${formatTime(m.createdAt)}${statusText ? ` · ${statusText}` : ''}</div>
    </div>`;
}

function attachmentHTML(a) {
  const src = a.viewUrl || a.localUrl || '';
  const name = escHtml(a.fileName || 'tệp đính kèm');
  if (!src) return `<div class="media-missing">${name}</div>`;
  if (String(a.mimeType || '').startsWith('video/')) {
    return `<video class="media-item" src="${escHtml(src)}" controls preload="metadata"></video>`;
  }
  return `<a class="media-link" href="${escHtml(src)}" target="_blank" rel="noopener">
      <img class="media-item" src="${escHtml(src)}" alt="${name}" loading="lazy" />
    </a>`;
}

// Hiển thị hoặc cập nhật một tin nhắn (theo clientMessageId) để không bị trùng
// khi vừa nhận callback vừa nhận receive_message từ server.
function upsertMessage(msg, shouldScroll = true) {
  const body = document.getElementById('messagesBody');
  const key = msgKey(msg);
  const existing = key ? body.querySelector(`[data-msg-key="${CSS.escape(key)}"]`) : null;

  if (existing) {
    // Giữ ảnh xem trước cục bộ nếu server chưa có link xem
    const localByKey = {};
    existing.querySelectorAll('img.media-item, video.media-item').forEach((el, i) => { localByKey[i] = el.src; });
    if (Array.isArray(msg.attachments)) {
      msg = { ...msg, attachments: msg.attachments.map((a, i) => (a.viewUrl ? a : { ...a, localUrl: localByKey[i] })) };
    }
    existing.outerHTML = msgHTML(msg);
    return;
  }

  body.insertAdjacentHTML('beforeend', msgHTML(msg));
  if (shouldScroll) body.scrollTop = body.scrollHeight;
}

// ─────────────────── SEND MESSAGE ───────────────────
const MAX_FILES = 4;
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB, khớp với StorageService
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime'];
let pendingFiles = []; // [{ file, localUrl }]
let isSending = false;

function newClientMessageId() {
  const rand = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)).slice(0, 8);
  return `msg_${Date.now()}_${rand}`;
}

function onFilesSelected(e) {
  const files = Array.from(e.target.files || []);
  e.target.value = ''; // cho phép chọn lại đúng file đó

  const errors = [];
  for (const file of files) {
    if (pendingFiles.length >= MAX_FILES) {
      errors.push(`Mỗi tin nhắn chỉ được gửi tối đa ${MAX_FILES} tệp.`);
      break;
    }
    if (!ALLOWED_TYPES.includes(file.type)) {
      errors.push(`"${file.name}": chỉ gửi được ảnh (JPG, PNG, GIF, WEBP) hoặc video (MP4, WEBM, MOV).`);
      continue;
    }
    if (file.size > MAX_FILE_SIZE) {
      errors.push(`"${file.name}" quá lớn (${formatSize(file.size)}), tối đa 5MB mỗi tệp.`);
      continue;
    }
    pendingFiles.push({ file, localUrl: URL.createObjectURL(file) });
  }
  if (errors.length) showToast(errors.join('\n'), 'error', 5000);
  renderAttachmentPreview();
}

function removePendingFile(index) {
  const [removed] = pendingFiles.splice(index, 1);
  if (removed) URL.revokeObjectURL(removed.localUrl);
  renderAttachmentPreview();
}

function clearPendingFiles({ revoke = true } = {}) {
  if (revoke) pendingFiles.forEach(p => URL.revokeObjectURL(p.localUrl));
  pendingFiles = [];
  renderAttachmentPreview();
}

function renderAttachmentPreview() {
  const box = document.getElementById('attachmentPreview');
  if (!pendingFiles.length) {
    box.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.style.display = 'flex';
  box.innerHTML = pendingFiles.map((p, i) => `
    <div class="preview-item" title="${escHtml(p.file.name)} · ${formatSize(p.file.size)}">
      ${p.file.type.startsWith('video/')
        ? `<video src="${p.localUrl}" muted></video>`
        : `<img src="${p.localUrl}" alt="" />`}
      <button type="button" class="preview-remove" data-index="${i}" title="Bỏ tệp này">×</button>
    </div>`).join('');
  box.querySelectorAll('.preview-remove').forEach(btn => {
    btn.addEventListener('click', () => removePendingFile(parseInt(btn.dataset.index)));
  });
}

// Bước 1: xin Pre-signed URL từ server. Bước 2: PUT thẳng file lên MinIO (không đi qua Node.js).
async function uploadPendingFiles(chatBoxId, files) {
  const res = await apiFetch('/api/media/presigned-url', {
    method: 'POST',
    body: JSON.stringify({
      chatBoxId,
      files: files.map((p, i) => ({ fileName: p.file.name, mimeType: p.file.type, fileSize: p.file.size, sortOrder: i })),
    }),
  });

  const slots = res.data.files;
  const invalid = slots.filter(s => !s.valid);
  if (invalid.length) {
    throw new Error(invalid.map(s => `${s.fileName}: ${s.error}`).join('\n'));
  }

  await Promise.all(slots.map(async slot => {
    const { file } = files[slot.sortOrder];
    const put = await fetch(slot.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': slot.mimeType },
      body: file,
    });
    if (!put.ok) throw new Error(`Tải "${file.name}" lên kho lưu trữ thất bại (HTTP ${put.status}).`);
  }));

  return slots.map(s => ({
    objectKey: s.objectKey,
    fileName: s.fileName,
    mimeType: s.mimeType,
    fileSize: s.fileSize,
    sortOrder: s.sortOrder,
    localUrl: files[s.sortOrder].localUrl,
  }));
}

async function sendMessage() {
  const input = document.getElementById('messageInput');
  const content = input.value.trim();
  if ((!content && !pendingFiles.length) || !currentChatBoxId || isSending) return;

  const chatBoxId = currentChatBoxId;
  const files = pendingFiles.slice();
  const clientMessageId = newClientMessageId();
  input.value = '';
  socket.emit('stop_typing', { chatBoxId });

  let attachments = [];
  if (files.length) {
    isSending = true;
    setSendingState(true);
    clearPendingFiles({ revoke: false });
    upsertMessage({
      clientMessageId, chatBoxId, senderId: me.id, content, status: 'sending',
      createdAt: new Date().toISOString(),
      attachments: files.map(p => ({ fileName: p.file.name, mimeType: p.file.type, localUrl: p.localUrl })),
    });
    try {
      attachments = await uploadPendingFiles(chatBoxId, files);
    } catch (err) {
      removeMessage(clientMessageId);
      pendingFiles = files; // trả lại tệp để người dùng thử lại
      renderAttachmentPreview();
      input.value = content;
      showToast(err.message || 'Không gửi được tệp.', 'error');
      isSending = false;
      setSendingState(false);
      return;
    }
  }

  const payload = {
    chatBoxId,
    content,
    clientMessageId,
    attachments: attachments.map(({ localUrl, ...a }) => a),
  };

  socket.emit('send_message', payload, result => {
    isSending = false;
    setSendingState(false);

    if (!result || !result.success) {
      removeMessage(clientMessageId);
      if (files.length) { pendingFiles = files; renderAttachmentPreview(); }
      if (!input.value) input.value = content;
      // Lỗi RATE_LIMITED đã được báo qua sự kiện 'rate_limited'
      if (result?.code !== 'RATE_LIMITED') showToast(result?.message || 'Gửi tin nhắn thất bại.', 'error');
      return;
    }

    const msg = result.data.message;
    if (chatBoxId === currentChatBoxId) {
      // Gắn ảnh xem trước cục bộ khi tin còn đang chờ Worker lưu
      if (Array.isArray(msg.attachments)) {
        msg.attachments = msg.attachments.map((a, i) => (a.viewUrl ? a : { ...a, localUrl: attachments[i]?.localUrl }));
      }
      upsertMessage(msg);
    }
  });
}

function removeMessage(key) {
  const el = document.querySelector(`[data-msg-key="${CSS.escape(key)}"]`);
  if (el) el.remove();
}

function setSendingState(sending) {
  document.getElementById('sendBtn').disabled = sending;
  document.getElementById('attachBtn').disabled = sending;
}

// ─────────────────── TOAST ───────────────────
let toastTimer = null;
function showToast(message, type = 'info', duration = 3500) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, duration);
}

// ─────────────────── USER SEARCH ───────────────────
async function onSearch(e) {
  const query = e.target.value.trim();
  if (!query) { loadConversations(); return; }

  try {
    const res = await apiFetch(`/api/users/search?q=${encodeURIComponent(query)}`);
    const users = res.data;
    renderUserSearchResults(users);
  } catch (e) {
    console.error(e);
  }
}

function renderUserSearchResults(users) {
  const list = document.getElementById('conversationList');
  if (!users.length) {
    list.innerHTML = '<p style="text-align:center;color:#475569;padding:24px;font-size:13px;">Không tìm thấy người dùng</p>';
    return;
  }
  list.innerHTML = users.map(u => `
    <div class="conv-item user-result" data-user-id="${u.id}" data-user-name="${u.name || u.username}" data-user-avatar="${u.avatar || ''}">
      <div class="avatar-wrapper">
        <img class="user-avatar" src="${u.avatar || `https://api.dicebear.com/7.x/bottts/svg?seed=${u.username}`}" style="width:46px;height:46px;" />
        <span class="status-dot ${onlineUserIds.has(u.id) ? 'online' : ''}"></span>
      </div>
      <div class="conv-details">
        <div class="conv-name-row">
          <span class="conv-name">${u.name || u.username}</span>
        </div>
        <div class="conv-last-msg" style="color:#3b82f6">@${u.username}</div>
      </div>
    </div>`).join('');

  list.querySelectorAll('.user-result').forEach(el => {
    el.addEventListener('click', async () => {
      const uid = parseInt(el.dataset.userId);
      const name = el.dataset.userName;
      const avatar = el.dataset.userAvatar;
      // Get or create chatbox
      try {
        const res = await apiFetch('/api/messages/chatbox', {
          method: 'POST',
          body: JSON.stringify({ recipientId: uid }),
        });
        const chatBox = res.data;
        document.getElementById('searchInput').value = '';
        await loadConversations();
        openChat(chatBox.id, uid, name, avatar);
      } catch (e) { console.error(e); }
    });
  });
}

// ─────────────────── ONLINE STATUS UI ───────────────────
function updateOnlineUI(userId, status) {
  const dot = document.getElementById(`status-${userId}`);
  if (dot) dot.className = `status-dot ${status === 'online' ? 'online' : ''}`;
  if (userId === currentPartnerId) {
    document.getElementById('partnerStatus').className = `status-dot ${status === 'online' ? 'online' : ''}`;
    document.getElementById('partnerOnlineStatus').textContent = status === 'online' ? '● Trực tuyến' : 'Ngoại tuyến';
    document.getElementById('partnerOnlineStatus').style.color = status === 'online' ? '#10b981' : '#64748b';
  }
}

// ─────────────────── TYPING ───────────────────
function showTyping(text) {
  const el = document.getElementById('typingIndicator');
  el.textContent = text;
  el.style.display = 'block';
}
function hideTyping() {
  document.getElementById('typingIndicator').style.display = 'none';
}

// ─────────────────── HELPERS ───────────────────
async function apiFetch(url, options = {}) {
  const res = await fetch(`${API}${url}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
      ...(options.headers || {}),
    },
  });
  const data = await res.json();
  if (!data.success) throw new Error(data.message || 'API Error');
  return data;
}

function formatTime(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  if (isToday) return d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
}

function escHtml(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function debounce(fn, delay) {
  let t;
  return function (...args) {
    clearTimeout(t);
    t = setTimeout(() => fn.apply(this, args), delay);
  };
}

// ─────────────────── BOOT ───────────────────
if (me && token) {
  initApp();
}
