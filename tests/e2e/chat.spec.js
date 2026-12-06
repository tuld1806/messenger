const {test, expect} = require('@playwright/test');

let sequence = 0;
const password = 'Browser-Password-123';
async function actor(request) {
  const username = `browser_${process.pid}_${++sequence}`;
  const registered = await request.post('/api/auth/register', {data: {username, password, displayName: `Browser ${sequence}`}});
  expect(registered.status()).toBe(201);
  const loggedIn = await request.post('/api/auth/login', {data: {username, password}});
  expect(loggedIn.status()).toBe(200);
  return {...(await loggedIn.json()).data, username};
}
const auth = user => ({Authorization: `Bearer ${user.sessionId}`});
async function room(request, owner, values = {}) {
  const response = await request.post('/api/chatrooms', {headers: auth(owner), data: {name: `Browser room ${sequence}`, ...values}});
  expect(response.status()).toBe(201);
  return (await response.json()).data;
}
async function join(request, user, target) {
  const response = await request.post(`/api/chatrooms/${target.id}/join`, {headers: auth(user), data: target.inviteCode ? {inviteCode: target.inviteCode} : {}});
  expect(response.status()).toBe(200);
}
async function message(request, owner, target, content) {
  const response = await request.post(`/api/chatrooms/${target.id}/messages`, {headers: auth(owner), data: {content}});
  expect(response.status()).toBe(201);
  return (await response.json()).data;
}
async function openAs(page, user) {
  await page.addInitScript(value => sessionStorage.setItem('messenger.session', JSON.stringify({sessionId: value.sessionId, expiresAt: value.expiresAt})), user);
  await page.goto('/');
  await expect(page.locator('#connectionStatus')).toContainText('Đã kết nối');
}
async function choose(page, target) {
  await page.locator(`[data-action="select-room"][data-room-id="${target.id}"]`).first().click();
  await expect(page.locator('#roomHeading h1')).toHaveText(target.name);
  await expect(page.locator('#historyStatus')).not.toHaveText('Đang tải…');
}
async function waitComposer(page, enabled = true) {
  if (enabled) { await expect(page.locator('#composerText')).toBeEnabled(); await expect(page.locator('#sendButton')).toBeEnabled(); }
  else await expect(page.locator('#composerText')).toBeDisabled();
}

test('guest public history and safe text, UI login, socket sender + two tabs dedupe UUID', async ({page, context, browser, request}) => {
  const owner = await actor(request), peer = await actor(request);
  const target = await room(request, owner, {name: 'Cộng đồng browser'});
  await join(request, peer, target);
  const unsafe = '<img src=x onerror="window.__injected = true"> & hello';
  await message(request, owner, target, unsafe);
  await page.goto('/'); await choose(page, target);
  await expect(page.locator('.message-content')).toHaveText(unsafe);
  expect(await page.evaluate(() => Boolean(window.__injected))).toBe(false);
  await expect(page.locator('#messages .message-content img')).toHaveCount(0);
  await waitComposer(page, false);
  await page.getByRole('button', {name: 'Đăng nhập', exact: true}).click();
  await page.locator('#field-username').fill(owner.username); await page.locator('#field-password').fill(password);
  await page.locator('#dialogSubmit').click(); await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#connectionStatus')).toContainText('Đã kết nối'); await waitComposer(page);
  const uiSession = await page.evaluate(() => JSON.parse(sessionStorage.getItem('messenger.session')));
  const secondTab = await context.newPage(); await openAs(secondTab, {...owner, ...uiSession}); await choose(secondTab, target);
  const peerContext = await browser.newContext(); const peerPage = await peerContext.newPage();
  try {
    await openAs(peerPage, peer); await choose(peerPage, target); await waitComposer(peerPage);
    await page.locator('#composerText').fill('Socket hello from browser'); await page.locator('#sendButton').click();
    for (const tab of [page, secondTab, peerPage]) await expect(tab.locator('.message-content').filter({hasText: 'Socket hello from browser'})).toHaveCount(1);
    await expect(page.locator('#composerText')).toHaveValue('');
    await page.screenshot({path: test.info().outputPath('desktop.png')});
    const history = await request.get(`/api/chatrooms/${target.id}/history`, {headers: auth(owner)});
    expect((await history.json()).data.filter(value => value.content === 'Socket hello from browser')).toHaveLength(1);
    // Every tab of the same session is revoked, while another user's session stays usable.
    expect((await request.post('/api/auth/logout', {headers: auth(uiSession)})).status()).toBe(200);
    for (const tab of [page, secondTab]) { await expect(tab.locator('#profileBar')).toContainText('Đăng nhập'); await expect(tab.locator('#composerText')).toBeDisabled(); }
    await waitComposer(peerPage);
  } finally { await peerContext.close(); }
});

test('permission/mute/ban events update composer and remove private history', async ({page, request}) => {
  const owner = await actor(request), peer = await actor(request);
  const target = await room(request, owner, {name: 'Private permission room', isPublic: false});
  await join(request, peer, target); await message(request, owner, target, 'private content for members');
  await openAs(page, peer); await choose(page, target); await waitComposer(page);
  const memberPath = `/api/chatrooms/${target.id}/members/${peer.user.id}`;
  let response = await request.put(`${memberPath}/permissions`, {headers: auth(owner), data: {permissionBits: 0}}); expect(response.status()).toBe(200);
  await waitComposer(page, false); await expect(page.locator('#composerHint')).toContainText('quyền gửi');
  await request.put(`${memberPath}/permissions`, {headers: auth(owner), data: {permissionBits: 3}}); await waitComposer(page);
  response = await request.post(`${memberPath}/mute`, {headers: auth(owner), data: {reason: 'Browser test'}}); expect(response.status()).toBe(200);
  await waitComposer(page, false); await expect(page.locator('#composerHint')).toContainText('mute');
  await request.post(`${memberPath}/unmute`, {headers: auth(owner), data: {}}); await waitComposer(page);
  response = await request.post(`${memberPath}/ban`, {headers: auth(owner), data: {}}); expect(response.status()).toBe(200);
  await waitComposer(page, false); await expect(page.locator('.message-content')).toHaveCount(0);
  await expect(page.locator('#myRoomList')).not.toContainText(target.name);
});

test('reconnect REST snapshot reflects missed create/edit/delete, keeps offline draft without resend', async ({page, request}) => {
  const owner = await actor(request); const target = await room(request, owner, {name: 'Reconnect browser room'});
  const edited = await message(request, owner, target, 'before edit'); const deleted = await message(request, owner, target, 'will be removed');
  await openAs(page, owner); await choose(page, target); await waitComposer(page);
  await page.context().setOffline(true); await expect(page.locator('#connectionStatus')).toContainText('Mất kết nối');
  await page.locator('#composerText').fill('offline draft must remain'); await page.locator('#composerText').press('Enter');
  await expect(page.locator('#composerText')).toHaveValue('offline draft must remain');
  await expect(page.locator('#sendButton')).toBeDisabled();
  expect((await request.patch(`/api/chatrooms/${target.id}/messages/${edited.id}`, {headers: auth(owner), data: {content: 'edited while disconnected', keepAttachments: true}})).status()).toBe(200);
  expect((await request.delete(`/api/chatrooms/${target.id}/messages/${deleted.id}`, {headers: auth(owner)})).status()).toBe(200);
  await message(request, owner, target, 'created while disconnected');
  await page.context().setOffline(false); await expect(page.locator('#connectionStatus')).toContainText('Đã kết nối', {timeout: 15000});
  await expect(page.locator('.message-content').filter({hasText: 'edited while disconnected'})).toHaveCount(1);
  await expect(page.locator('.message-content').filter({hasText: 'created while disconnected'})).toHaveCount(1);
  await expect(page.locator('.message-content').filter({hasText: 'will be removed'})).toHaveCount(0);
  await expect(page.locator('#composerText')).toHaveValue('offline draft must remain'); await waitComposer(page);
  const history = await request.get(`/api/chatrooms/${target.id}/history`, {headers: auth(owner)});
  expect((await history.json()).data.some(value => value.content === 'offline draft must remain')).toBe(false);
});

test('late room/search responses cannot replace selected room, mobile panels keep composer in viewport', async ({page, request}) => {
  const owner = await actor(request);
  const first = await room(request, owner, {name: 'Late first room'}), second = await room(request, owner, {name: 'Current second room'});
  await message(request, owner, first, 'message in first room'); await message(request, owner, second, 'message in second room');
  await openAs(page, owner);
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  await page.route(`**/api/chatrooms/${first.id}/overview`, async route => { await barrier; await route.continue().catch(() => {}); });
  await page.locator(`[data-action="select-room"][data-room-id="${first.id}"]`).first().click();
  await choose(page, second); release();
  await expect(page.locator('#roomHeading h1')).toHaveText(second.name);
  await expect(page.locator('.message-content')).toHaveText('message in second room');
  await expect(page.locator('.message-content').filter({hasText: 'message in first room'})).toHaveCount(0);
  let releaseSearch;
  const searchBarrier = new Promise(resolve => { releaseSearch = resolve; });
  await page.route(`**/api/chatrooms/${second.id}/search?**`, async route => { await searchBarrier; await route.continue().catch(() => {}); });
  await page.locator('#searchInput').fill('will not match'); await page.locator('#searchForm').getByRole('button', {name: 'Tìm kiếm', exact: true}).click();
  await page.locator('#searchInput').fill(''); await page.locator('#searchForm').getByRole('button', {name: 'Tìm kiếm', exact: true}).click();
  await expect(page.locator('.message-content')).toHaveText('message in second room'); releaseSearch();
  await expect(page.locator('.message-content')).toHaveText('message in second room');
  await page.setViewportSize({width: 390, height: 844});
  await page.getByRole('button', {name: 'Mở danh sách phòng', exact: true}).click(); await expect(page.locator('body')).toHaveClass(/show-rooms/);
  await page.getByRole('button', {name: 'Đóng danh sách phòng', exact: true}).click();
  await page.getByRole('button', {name: 'Thông tin và thành viên', exact: true}).click(); await expect(page.locator('body')).toHaveClass(/show-members/);
  await page.getByRole('button', {name: 'Đóng thông tin phòng', exact: true}).click();
  await expect.poll(async () => (await page.locator('#memberPanel').boundingBox()).x).toBeGreaterThanOrEqual(390);
  await waitComposer(page); const button = await page.locator('#sendButton').boundingBox();
  expect(button.x).toBeGreaterThanOrEqual(0); expect(button.x + button.width).toBeLessThanOrEqual(390); expect(button.y + button.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({path: test.info().outputPath('mobile.png')});
});

test('UI profile/avatar, private room creation/invite and HTTP file edit/delete work together', async ({page, browser, request}) => {
  const owner = await actor(request); await openAs(page, owner);
  await page.getByRole('button', {name: 'Chỉnh sửa hồ sơ', exact: true}).click();
  await page.locator('#field-displayName').fill('Tên mới từ browser'); await page.locator('#field-presence').selectOption('BUSY'); await page.locator('#field-statusText').fill('Đang kiểm tra giao diện');
  await page.locator('#dialogSubmit').click(); await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#profileBar')).toContainText('Tên mới từ browser');
  await page.getByRole('button', {name: 'Chỉnh sửa hồ sơ', exact: true}).click(); await page.getByRole('button', {name: 'Thay avatar', exact: true}).click();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=', 'base64');
  await page.locator('#field-file').setInputFiles({name: 'avatar.png', mimeType: 'image/png', buffer: png});
  await page.locator('#dialogSubmit').click(); await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#profileBar .avatar img')).toHaveCount(1);
  await page.getByRole('button', {name: '＋ Tạo phòng', exact: true}).click();
  await page.locator('#field-name').fill('Phòng riêng qua giao diện'); await page.locator('#field-motd').fill('MOTD từ browser'); await page.locator('#field-isPublic').uncheck();
  await page.locator('#dialogSubmit').click(); await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#roomHeading h1')).toHaveText('Phòng riêng qua giao diện'); await waitComposer(page);
  await page.getByRole('button', {name: 'Mã mời & liên kết', exact: true}).click();
  await expect(page.locator('.invite-display code')).not.toHaveText('Chưa có mã mời');
  await page.locator('#field-inviteCode').fill('browser_custom_code'); await page.locator('#dialogSubmit').click();
  await expect(page.locator('.invite-display code')).toHaveText('browser_custom_code'); await page.locator('#dialogClose').click();
  const peer = await actor(request); const guestContext = await browser.newContext(); const invited = await guestContext.newPage();
  try {
    await invited.goto('/?invite=browser_custom_code'); await expect(invited.locator('#dialogTitle')).toHaveText('Phòng riêng qua giao diện');
    await expect(invited.locator('#dialogSubmit')).toHaveText('Đăng nhập để tham gia'); await invited.locator('#dialogSubmit').click();
    await invited.locator('#field-username').fill(peer.username); await invited.locator('#field-password').fill(password); await invited.locator('#dialogSubmit').click();
    await expect(invited.locator('#dialogTitle')).toHaveText('Phòng riêng qua giao diện'); await invited.locator('#dialogSubmit').click();
    await expect(invited.locator('#dialog')).not.toBeVisible(); await expect(invited.locator('#roomHeading h1')).toHaveText('Phòng riêng qua giao diện'); await waitComposer(invited);
  } finally { await guestContext.close(); }
  await waitComposer(page);
  await page.locator('#attachmentInput').setInputFiles({name: 'browser.txt', mimeType: 'text/plain', buffer: Buffer.from('browser attachment payload')});
  await expect(page.locator('#fileQueue')).toContainText('browser.txt');
  await page.locator('#composerText').fill('HTTP file from browser'); await page.locator('#sendButton').click();
  await expect(page.locator('#messages .attachment')).toHaveCount(1); await expect(page.locator('#fileQueue .queued-file')).toHaveCount(0);
  await page.locator('[data-action="edit-message"]').click(); await page.locator('#field-content').fill('Edited and removed attachments'); await page.locator('#field-keepAttachments').uncheck();
  await page.locator('#dialogSubmit').click(); await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('.message-content')).toHaveText('Edited and removed attachments'); await expect(page.locator('#messages .attachment')).toHaveCount(0);
  await page.locator('[data-action="delete-message"]').click(); await page.locator('#dialogSubmit').click(); await expect(page.locator('#dialog')).not.toBeVisible();
  await expect(page.locator('#messages .message')).toHaveCount(0);
});

test('voice attachment records a browser audio device, stops tracks on finish/cancel and sends through HTTP', async ({request}) => {
  const {chromium} = require('@playwright/test');
  const voiceBrowser = await chromium.launch({args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']});
  const context = await voiceBrowser.newContext({permissions: ['microphone']});
  const page = await context.newPage();
  try {
    await page.addInitScript(() => {
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        const stream = await capture(constraints);
        window.__voiceTracks = stream.getTracks();
        return stream;
      };
      const start = MediaRecorder.prototype.start;
      MediaRecorder.prototype.start = function (...args) {
        window.__voiceDataBytes = 0;
        this.addEventListener('dataavailable', event => { window.__voiceDataBytes += event.data.size; });
        return start.apply(this, args);
      };
    });
    const owner = await actor(request), target = await room(request, owner, {name: 'Voice browser room'});
    // This browser is launched separately so use the explicit local E2E origin.
    await page.addInitScript(value => sessionStorage.setItem('messenger.session', JSON.stringify({sessionId: value.sessionId, expiresAt: value.expiresAt})), owner);
    await page.goto('http://127.0.0.1:3103/');
    await expect(page.locator('#connectionStatus')).toContainText('Đã kết nối'); await choose(page, target); await waitComposer(page);
    await page.getByRole('button', {name: 'Ghi âm tin nhắn', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Dừng ghi âm', exact: true})).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.__voiceDataBytes)).toBeGreaterThan(0);
    await page.getByRole('button', {name: 'Dừng ghi âm', exact: true}).click();
    await expect(page.locator('#fileQueue')).toContainText('voice.webm');
    expect(await page.evaluate(() => window.__voiceTracks.every(track => track.readyState === 'ended'))).toBe(true);
    await page.locator('#sendButton').click(); await expect(page.locator('#messages .attachment')).toHaveCount(1);
    await expect(page.locator('#fileQueue .queued-file')).toHaveCount(0);
    const history = await request.get(`/api/chatrooms/${target.id}/history`, {headers: auth(owner)});
    const sent = (await history.json()).data; expect(sent).toHaveLength(1); expect(sent[0].content).toBe(''); expect(sent[0].attachments).toHaveLength(1);
    const bytes = await request.get(sent[0].attachments[0]); expect(bytes.status()).toBe(200); expect((await bytes.body()).subarray(0, 4).toString('hex')).toBe('1a45dfa3');
    await page.getByRole('button', {name: 'Ghi âm tin nhắn', exact: true}).click();
    await expect(page.getByRole('button', {name: 'Dừng ghi âm', exact: true})).toBeVisible();
    await page.getByRole('button', {name: 'Hủy ghi âm', exact: true}).click();
    await expect(page.locator('#fileQueue .queued-file')).toHaveCount(0);
    expect(await page.evaluate(() => window.__voiceTracks.every(track => track.readyState === 'ended'))).toBe(true);
    await expect(page.getByRole('button', {name: 'Ghi âm tin nhắn', exact: true})).toBeVisible();
  } finally { await context.close(); await voiceBrowser.close(); }
});
