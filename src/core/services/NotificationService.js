/**
 * Dịch vụ gửi Push Notification GIẢ LẬP.
 *
 * Trong thực tế đây là một dịch vụ bên ngoài (Firebase Cloud Messaging, OneSignal...),
 * có thể chậm hoặc sập bất cứ lúc nào. Ở đây ta mô phỏng độ trễ và tỉ lệ lỗi để
 * minh hoạ Circuit Breaker. Cấu hình bằng biến môi trường hoặc gọi configure() lúc chạy:
 *   NOTIFICATION_LATENCY_MS     độ trễ mỗi lần gọi (mặc định 100ms)
 *   NOTIFICATION_FAILURE_RATE   tỉ lệ lỗi 0..1 (mặc định 0 = luôn thành công)
 */
class NotificationService {
  constructor({
    latencyMs = Number(process.env.NOTIFICATION_LATENCY_MS) || 100,
    failureRate = Number(process.env.NOTIFICATION_FAILURE_RATE) || 0,
    random = Math.random,
  } = {}) {
    this.latencyMs = latencyMs;
    this.failureRate = failureRate;
    this.random = random;
    this.sentCount = 0;
  }

  configure({ latencyMs, failureRate } = {}) {
    if (latencyMs !== undefined) {
      const value = Number(latencyMs);
      if (!Number.isFinite(value) || value < 0) throw new Error('latencyMs phải là số >= 0');
      this.latencyMs = value;
    }
    if (failureRate !== undefined) {
      const value = Number(failureRate);
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('failureRate phải nằm trong khoảng 0..1');
      this.failureRate = value;
    }
    return this.getConfig();
  }

  getConfig() {
    return { latencyMs: this.latencyMs, failureRate: this.failureRate, sentCount: this.sentCount };
  }

  /**
   * Gửi thông báo tới một người dùng.
   * @returns {Promise<{ delivered: true, userId, sentAt }>}
   */
  async sendPush({ userId, title, body }) {
    if (!userId) throw new Error('Thiếu userId người nhận');

    await new Promise((resolve) => setTimeout(resolve, this.latencyMs));

    if (this.random() < this.failureRate) {
      const err = new Error('Notification provider unavailable (503)');
      err.statusCode = 503;
      throw err;
    }

    this.sentCount += 1;
    return { delivered: true, userId, title, body, sentAt: new Date().toISOString() };
  }
}

module.exports = NotificationService;
