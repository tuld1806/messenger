const express = require('express');
const authMiddleware = require('../middlewares/authMiddleware');

/**
 * Route kiểm tra sức khoẻ hệ thống và trạng thái Circuit Breaker.
 * Các route giả lập sự cố (/simulate, /fire) chỉ bật khi NODE_ENV khác 'production'.
 */
function createHealthRouter({ notifier }) {
  const router = express.Router();

  /**
   * @openapi
   * /api/health:
   *   get:
   *     summary: Kiểm tra server còn sống
   *     tags: [Health]
   *     responses:
   *       200:
   *         description: Server hoạt động bình thường
   */
  router.get('/', (req, res) => {
    res.json({
      success: true,
      data: {
        status: 'ok',
        uptimeSeconds: Math.round(process.uptime()),
        instance: process.env.INSTANCE_NAME || `pid-${process.pid}`,
      },
    });
  });

  /**
   * @openapi
   * /api/health/circuit-breaker:
   *   get:
   *     summary: Xem trạng thái Circuit Breaker của dịch vụ thông báo
   *     tags: [Health]
   *     security:
   *       - bearerAuth: []
   *     responses:
   *       200:
   *         description: Trạng thái CLOSED / OPEN / HALF_OPEN và thống kê lời gọi
   */
  router.get('/circuit-breaker', authMiddleware, (req, res) => {
    res.json({ success: true, data: notifier.getStatus() });
  });

  if (process.env.NODE_ENV !== 'production') {
    /**
     * @openapi
     * /api/health/circuit-breaker/simulate:
     *   post:
     *     summary: (Demo) Giả lập dịch vụ thông báo bị lỗi hoặc chậm
     *     tags: [Health]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               failureRate:
     *                 type: number
     *                 example: 1
     *               latencyMs:
     *                 type: number
     *                 example: 100
     *     responses:
     *       200:
     *         description: Cấu hình mới của dịch vụ giả lập
     */
    router.post('/circuit-breaker/simulate', authMiddleware, (req, res, next) => {
      try {
        const { failureRate, latencyMs } = req.body || {};
        const config = notifier.notificationService.configure({ failureRate, latencyMs });
        res.json({ success: true, data: config });
      } catch (err) {
        err.statusCode = 400;
        next(err);
      }
    });

    /**
     * @openapi
     * /api/health/circuit-breaker/fire:
     *   post:
     *     summary: (Demo) Bắn N thông báo thử để quan sát mạch mở/đóng
     *     tags: [Health]
     *     security:
     *       - bearerAuth: []
     *     requestBody:
     *       content:
     *         application/json:
     *           schema:
     *             type: object
     *             properties:
     *               count:
     *                 type: integer
     *                 example: 10
     *     responses:
     *       200:
     *         description: Kết quả từng lời gọi và trạng thái mạch sau cùng
     */
    router.post('/circuit-breaker/fire', authMiddleware, async (req, res) => {
      const count = Math.min(Math.max(parseInt(req.body?.count, 10) || 10, 1), 50);
      const results = [];
      for (let i = 0; i < count; i++) {
        const r = await notifier.notify({ userId: req.user.id, title: 'Test', body: `Thông báo thử #${i + 1}` });
        results.push({ i: i + 1, delivered: r.delivered, reason: r.reason || null, stateAfter: notifier.getState() });
      }
      res.json({ success: true, data: { results, status: notifier.getStatus() } });
    });
  }

  return router;
}

module.exports = createHealthRouter;
