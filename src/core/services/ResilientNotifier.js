const CircuitBreaker = require('opossum');

/**
 * Bọc NotificationService bằng Circuit Breaker (thư viện opossum).
 *
 * - CLOSED   : gọi dịch vụ bình thường.
 * - OPEN     : khi >= 50% lời gọi lỗi/timeout (tính trong cửa sổ 10s, tối thiểu 5 lời gọi),
 *              ngắt mạch, KHÔNG gọi dịch vụ nữa mà trả về fallback ngay -> chat không bị kéo chậm.
 * - HALF_OPEN: sau 10s cho thử 1 lời gọi; thành công thì đóng mạch lại, lỗi thì mở tiếp.
 *
 * Mọi tuỳ chọn có thể ghi đè qua tham số `options` (dùng cho test).
 */
const DEFAULT_OPTIONS = {
  timeout: Number(process.env.CB_TIMEOUT_MS) || 2000,
  errorThresholdPercentage: Number(process.env.CB_ERROR_THRESHOLD) || 50,
  resetTimeout: Number(process.env.CB_RESET_TIMEOUT_MS) || 10000,
  rollingCountTimeout: 10000,
  rollingCountBuckets: 10,
  volumeThreshold: Number(process.env.CB_VOLUME_THRESHOLD) || 5,
};

class ResilientNotifier {
  constructor(notificationService, options = {}, logger = console) {
    this.notificationService = notificationService;
    this.logger = logger;
    this.lastStateChangeAt = new Date().toISOString();

    this.breaker = new CircuitBreaker(
      (payload) => this.notificationService.sendPush(payload),
      { ...DEFAULT_OPTIONS, ...options, name: 'notification-service' }
    );

    // Khi mạch mở hoặc dịch vụ lỗi: bỏ qua thông báo, không làm hỏng luồng chat
    this.breaker.fallback((payload, err) => ({
      delivered: false,
      fallback: true,
      userId: payload?.userId,
      reason: this.breaker.opened ? 'circuit_open' : err?.message || 'error',
    }));

    const logState = (state) => () => {
      this.lastStateChangeAt = new Date().toISOString();
      this.logger.warn?.(`[CircuitBreaker] notification-service -> ${state}`);
    };
    this.breaker.on('open', logState('OPEN'));
    this.breaker.on('halfOpen', logState('HALF_OPEN'));
    this.breaker.on('close', logState('CLOSED'));
  }

  /** Gửi thông báo qua Circuit Breaker. Không bao giờ throw. */
  async notify(payload) {
    try {
      return await this.breaker.fire(payload);
    } catch (err) {
      return { delivered: false, fallback: true, userId: payload?.userId, reason: err.message };
    }
  }

  getState() {
    if (this.breaker.opened) return 'OPEN';
    if (this.breaker.halfOpen) return 'HALF_OPEN';
    return 'CLOSED';
  }

  getStatus() {
    const s = this.breaker.stats;
    return {
      name: this.breaker.name,
      state: this.getState(),
      lastStateChangeAt: this.lastStateChangeAt,
      options: {
        timeoutMs: this.breaker.options.timeout,
        errorThresholdPercentage: this.breaker.options.errorThresholdPercentage,
        resetTimeoutMs: this.breaker.options.resetTimeout,
        volumeThreshold: this.breaker.options.volumeThreshold,
      },
      stats: {
        fires: s.fires,
        successes: s.successes,
        failures: s.failures,
        timeouts: s.timeouts,
        rejects: s.rejects,
        fallbacks: s.fallbacks,
      },
      service: this.notificationService.getConfig(),
    };
  }

  shutdown() {
    this.breaker.shutdown();
  }
}

module.exports = ResilientNotifier;
