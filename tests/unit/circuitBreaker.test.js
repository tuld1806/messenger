const NotificationService = require('../../src/core/services/NotificationService');
const ResilientNotifier = require('../../src/core/services/ResilientNotifier');

const silentLogger = { warn: () => {} };
const fastOptions = { timeout: 200, resetTimeout: 300, volumeThreshold: 5, errorThresholdPercentage: 50 };

describe('Circuit Breaker cho dịch vụ thông báo', () => {
  let notifier;
  afterEach(() => notifier && notifier.shutdown());

  test('dịch vụ bình thường: mạch CLOSED, thông báo gửi được', async () => {
    notifier = new ResilientNotifier(new NotificationService({ latencyMs: 0, failureRate: 0 }), fastOptions, silentLogger);
    const res = await notifier.notify({ userId: 1, title: 't', body: 'b' });
    expect(res.delivered).toBe(true);
    expect(notifier.getState()).toBe('CLOSED');
  });

  test('dịch vụ sập: mạch chuyển OPEN và trả fallback ngay, không gọi dịch vụ nữa', async () => {
    const service = new NotificationService({ latencyMs: 0, failureRate: 1 });
    const spy = jest.spyOn(service, 'sendPush');
    notifier = new ResilientNotifier(service, fastOptions, silentLogger);

    for (let i = 0; i < 5; i++) {
      const r = await notifier.notify({ userId: 1 });
      expect(r.delivered).toBe(false); // lỗi nhưng không throw
    }
    expect(notifier.getState()).toBe('OPEN');

    const callsBefore = spy.mock.calls.length;
    const r = await notifier.notify({ userId: 1 });
    expect(r).toMatchObject({ delivered: false, fallback: true, reason: 'circuit_open' });
    expect(spy.mock.calls.length).toBe(callsBefore);
  });

  test('dịch vụ quá chậm bị tính là timeout', async () => {
    notifier = new ResilientNotifier(new NotificationService({ latencyMs: 500, failureRate: 0 }), fastOptions, silentLogger);
    const r = await notifier.notify({ userId: 1 });
    expect(r.delivered).toBe(false);
    expect(notifier.getStatus().stats.timeouts).toBe(1);
  });

  test('sau resetTimeout, dịch vụ hồi phục thì mạch đóng lại (HALF_OPEN -> CLOSED)', async () => {
    const service = new NotificationService({ latencyMs: 0, failureRate: 1 });
    notifier = new ResilientNotifier(service, fastOptions, silentLogger);
    for (let i = 0; i < 5; i++) await notifier.notify({ userId: 1 });
    expect(notifier.getState()).toBe('OPEN');

    service.configure({ failureRate: 0 });
    await new Promise((r) => setTimeout(r, 350));
    expect(notifier.getState()).toBe('HALF_OPEN');

    const r = await notifier.notify({ userId: 1 });
    expect(r.delivered).toBe(true);
    expect(notifier.getState()).toBe('CLOSED');
  });

  test('configure kiểm tra giá trị đầu vào', () => {
    const service = new NotificationService();
    expect(() => service.configure({ failureRate: 2 })).toThrow();
    expect(() => service.configure({ latencyMs: -1 })).toThrow();
    expect(service.configure({ failureRate: 0.5 }).failureRate).toBe(0.5);
  });
});
