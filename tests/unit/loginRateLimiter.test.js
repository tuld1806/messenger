const express = require('express');
const request = require('supertest');

function buildApp(loginHandler) {
  jest.resetModules(); // mỗi app có bộ đếm riêng
  const createAuthRouter = require('../../src/api/routes/authRoutes');
  const app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRouter({
    register: (req, res) => res.end(),
    getMe: (req, res) => res.end(),
    login: loginHandler,
  }));
  return app;
}

describe('Login Rate Limiter (chống brute-force)', () => {
  test('sai mật khẩu 5 lần thì lần thứ 6 bị chặn 429', async () => {
    const app = buildApp((req, res) => res.status(400).json({ success: false }));
    for (let i = 0; i < 5; i++) {
      await request(app).post('/api/auth/login').send({}).expect(400);
    }
    const res = await request(app).post('/api/auth/login').send({}).expect(429);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/quá nhiều lần/);
  });

  test('đăng nhập thành công không bị tính vào hạn mức', async () => {
    const app = buildApp((req, res) => res.json({ success: true }));
    for (let i = 0; i < 10; i++) {
      await request(app).post('/api/auth/login').send({}).expect(200);
    }
  });
});
