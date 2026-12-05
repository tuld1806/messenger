const { attachSocketRateLimiter } = require('../../src/socket/socketRateLimiter');

function createFakeSocket() {
  const socket = { emitted: [], middleware: null };
  socket.use = (fn) => { socket.middleware = fn; };
  socket.emit = (event, payload) => socket.emitted.push({ event, payload });
  return socket;
}

function send(socket, event = 'send_message') {
  let passed = false;
  let ackPayload = null;
  socket.middleware([event, { content: 'hi' }, (res) => { ackPayload = res; }], () => { passed = true; });
  return { passed, ackPayload };
}

describe('Socket Rate Limiter (5 tin nhắn/giây/socket)', () => {
  beforeEach(() => jest.useFakeTimers({ now: 0 }));
  afterEach(() => jest.useRealTimers());

  test('cho qua 5 tin đầu, chặn tin thứ 6 trong cùng 1 giây', () => {
    const socket = createFakeSocket();
    attachSocketRateLimiter(socket);

    for (let i = 0; i < 5; i++) expect(send(socket).passed).toBe(true);

    const blocked = send(socket);
    expect(blocked.passed).toBe(false);
    expect(blocked.ackPayload).toMatchObject({ success: false, code: 'RATE_LIMITED' });
    expect(socket.emitted[0].event).toBe('rate_limited');
  });

  test('sau 1 giây được gửi tiếp', () => {
    const socket = createFakeSocket();
    attachSocketRateLimiter(socket);
    for (let i = 0; i < 6; i++) send(socket);

    jest.advanceTimersByTime(1000);
    expect(send(socket).passed).toBe(true);
  });

  test('không ảnh hưởng các event khác như typing', () => {
    const socket = createFakeSocket();
    attachSocketRateLimiter(socket);
    for (let i = 0; i < 10; i++) send(socket);
    expect(send(socket, 'typing').passed).toBe(true);
  });

  test('mỗi socket có bộ đếm riêng', () => {
    const a = createFakeSocket();
    const b = createFakeSocket();
    attachSocketRateLimiter(a);
    attachSocketRateLimiter(b);
    for (let i = 0; i < 6; i++) send(a);
    expect(send(b).passed).toBe(true);
  });
});
