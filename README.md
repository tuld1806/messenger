# 💬 Real-Time Messenger Application

Ứng dụng nhắn tin thời gian thực (Real-time Chat Application) được phát triển bằng **Node.js, Express, Socket.IO, Prisma ORM và MySQL/MariaDB**. Hệ thống hỗ trợ đăng ký, đăng nhập, quản lý người dùng, tạo cuộc trò chuyện 1-1 và truyền nhận tin nhắn trực tiếp với độ trễ thấp.

---

## Tính năng chính

- **Xác thực & Bảo mật:** Đăng ký, đăng nhập tài khoản, mã hóa mật khẩu (`bcryptjs`) và xác thực API bằng **JWT (JSON Web Token)**.
- **Nhắn tin thời gian thực (Real-time Messaging):** Gửi và nhận tin nhắn tức thì thông qua kết nối WebSocket (**Socket.IO**).
- **Quản lý cuộc trò chuyện:** Quản lý danh sách hộp thoại chat (`ChatBox`), lưu vết tin nhắn cũ (`Message`), cập nhật trạng thái tin nhắn (đã đọc/chưa đọc).
- **Giao diện Web Client:** Giao diện web trực quan sẵn có trong thư mục `public/`.
- **Tài liệu API tự động (Swagger):** Tra cứu và kiểm thử các RESTful API dễ dàng tại `/api-docs`.
- **Kiểm thử tự động (Testing):** Tích hợp bộ unit test với **Jest** và **Supertest**.

---

## Công nghệ sử dụng (Tech Stack)

- **Backend:** Node.js (v18+), Express.js v5
- **Real-time Engine:** Socket.IO v4
- **Database & ORM:** MySQL / MariaDB, Prisma ORM v7
- **Authentication:** JSON Web Token (`jsonwebtoken`), `bcryptjs`
- **Documentation:** Swagger UI Express, Swagger JSDoc
- **Testing:** Jest, Supertest
- **Hạ tầng:** Docker Compose, Redis (BullMQ), MinIO (S3)
- **Resilience:** `express-rate-limit`, `opossum` (Circuit Breaker)
- **Development Tools:** Nodemon, Dotenv

---

## Cấu trúc thư mục dự án

```text
messenger/
├── prisma/                  # Prisma Schema, Migrations & Seed data
│   ├── schema.prisma        # Định nghĩa các model (User, ChatBox, Message)
│   └── seed.js              # Script khởi tạo dữ liệu mẫu
├── public/                  # Web Client Static (HTML, CSS, JS)
├── src/
│   ├── api/                 # Tầng API: Controllers, Routes, Middlewares
│   ├── config/              # Cấu hình Prisma, Swagger, ...
│   ├── core/                # Tầng nghiệp vụ: Repositories & Services
│   ├── socket/              # Socket.IO Event Handlers
│   ├── app.js               # Khởi tạo Express App & Dependency Injection
│   └── server.js            # Khởi tạo HTTP Server & Socket Server
├── tests/                   # Thư mục kiểm thử (Unit / Integration tests)
├── .env                     # Biến môi trường
├── package.json
└── README.md
```

---

## Cài đặt & Khởi chạy

### 1. Yêu cầu

- **Node.js** 18 trở lên
- **Docker Desktop** (để chạy MariaDB, Redis, MinIO bằng một lệnh)

### 2. Bật hạ tầng dev (MariaDB + Redis + MinIO)

```bash
docker compose -f docker-compose.dev.yml up -d
```

Kiểm tra cả 3 container đều `healthy`:

```bash
docker compose -f docker-compose.dev.yml ps
```

Nếu máy đã có MySQL/Redis khác chiếm cổng, đổi cổng bằng biến môi trường, ví dụ MariaDB sang 3307:

```bash
MARIADB_PORT=3307 docker compose -f docker-compose.dev.yml up -d
```

(khi đó sửa `DATABASE_URL` trong `.env` thành cổng 3307). Các biến đổi cổng khác: `REDIS_PORT`, `MINIO_API_PORT`, `MINIO_CONSOLE_PORT`.

> **Lưu ý MinIO:** image chính thức `minio/minio` đã bị gỡ khỏi Docker Hub nên lệnh pull sẽ báo `pull access denied`. Nhóm cần chốt một image thay thế trước khi chạy MinIO.

Dừng hạ tầng: `docker compose -f docker-compose.dev.yml down` (thêm `-v` để xoá sạch dữ liệu).

### 3. Cài thư viện

```bash
npm install
```

### 4. Cấu hình `.env`

Sao chép `.env.example` thành `.env` rồi điền giá trị. Với cấu hình mặc định của `docker-compose.dev.yml`:

```env
PORT=3000
DATABASE_URL="mysql://root:root@localhost:3306/messenger_db"
JWT_SECRET="doi_thanh_chuoi_bi_mat"
MINIO_ROOT_USER="minioadmin"
MINIO_ROOT_PASSWORD="minioadmin"
REDIS_HOST="127.0.0.1"
REDIS_PORT=6379
```

### 5. Tạo bảng và dữ liệu mẫu

```bash
npx prisma migrate deploy
npm run seed
```

### 6. Chạy ứng dụng

Mở 2 terminal:

```bash
npm run dev      # Web server + Socket.IO
```

```bash
npm run worker   # Worker rút tin nhắn từ hàng đợi để ghi vào DB
```

Sau khi chạy:

| Dịch vụ | Địa chỉ |
| :--- | :--- |
| Web Client | http://localhost:3000 |
| Swagger API | http://localhost:3000/api-docs |
| Health check | http://localhost:3000/api/health |
| MinIO Console | http://localhost:9001 (minioadmin / minioadmin) |
| MariaDB | localhost:3306 (root / root) |
| Redis | localhost:6379 |

### Tài khoản test

Tạo bởi `npm run seed`, mật khẩu đều là `123456`:

| Tài khoản | Tên hiển thị |
| :--- | :--- |
| `tuandl` | Đỗ Tấn Tuấn |
| `minhth` | Trần Hoàng Minh |
| `lanhuong` | Nguyễn Lan Hương |

Trên trang đăng nhập có sẵn nút đăng nhập nhanh cho 3 tài khoản này.

---

## Rate Limiting & Circuit Breaker

**Rate Limiting**

- Đăng nhập: mỗi IP sai tối đa 5 lần trong 15 phút, lần thứ 6 nhận lỗi 429. Đăng nhập đúng không bị tính. Chỉnh bằng `LOGIN_RATE_LIMIT_MAX`, `LOGIN_RATE_LIMIT_WINDOW_MS`.
- Gửi tin nhắn qua Socket: mỗi kết nối tối đa 5 tin/giây. Tin vượt mức bị bỏ, người gửi thấy cảnh báo "Bạn đang gửi tin nhắn quá nhanh, vui lòng chờ 1 giây".
- Khi chạy sau Nginx, đặt `TRUST_PROXY=1` để server lấy đúng IP người dùng, nếu không mọi người sẽ bị tính chung một IP.

**Circuit Breaker** (thư viện `opossum`)

Khi người nhận đang offline, server gửi push notification qua một dịch vụ giả lập. Dịch vụ này được bọc bởi Circuit Breaker: nếu từ 50% lời gọi trở lên bị lỗi hoặc quá 2 giây (tối thiểu 5 lời gọi), mạch chuyển sang OPEN và ngừng gọi trong 10 giây, nên chat vẫn chạy nhanh dù dịch vụ thông báo bị sập.

Demo (cần token đăng nhập, chỉ bật khi `NODE_ENV` khác `production`):

```bash
# 1. Cho dịch vụ thông báo lỗi 100%
curl -X POST localhost:3000/api/health/circuit-breaker/simulate -H "Authorization: Bearer <token>" -H "Content-Type: application/json" -d "{\"failureRate\":1}"
# 2. Bắn 10 thông báo thử, xem mạch chuyển từ CLOSED sang OPEN
curl -X POST localhost:3000/api/health/circuit-breaker/fire -H "Authorization: Bearer <token>" -H "Content-Type: application/json" -d "{\"count\":10}"
# 3. Xem trạng thái mạch
curl localhost:3000/api/health/circuit-breaker -H "Authorization: Bearer <token>"
```

Các thao tác này cũng làm được trên Swagger (`/api-docs`, mục Health).

---

## Kiểm thử (Testing)

```bash
npm test
```

Chạy các unit test trong `tests/unit` (Rate Limiter, Circuit Breaker). Các kịch bản test MinIO và Queue nằm trong `tests/test-*.js`, chạy bằng `node tests/<tên file>`.

---

## Danh sách REST API chính

| Phương thức | Endpoint | Mô tả | Yêu cầu Auth |
| :--- | :--- | :--- | :---: |
| **POST** | `/api/auth/register` | Đăng ký tài khoản mới | ❌ |
| **POST** | `/api/auth/login` | Đăng nhập hệ thống | ❌ |
| **GET** | `/api/users/search?q=` | Tìm người dùng | ✅ |
| **GET** | `/api/users/:id` | Xem thông tin một người dùng | ✅ |
| **GET** | `/api/messages/conversations` | Danh sách cuộc trò chuyện | ✅ |
| **POST** | `/api/messages/chatbox` | Tạo hoặc lấy phòng chat với một người | ✅ |
| **GET** | `/api/messages/history/:chatBoxId` | Lấy lịch sử tin nhắn trong cuộc trò chuyện | ✅ |
| **POST** | `/api/messages/send` | Gửi tin nhắn mới qua HTTP API | ✅ |
| **POST** | `/api/media/presigned-url` | Xin link upload ảnh/video thẳng lên MinIO | ✅ |
| **GET** | `/api/media/view-url` | Xin link xem ảnh/video | ✅ |
| **GET** | `/api/health` | Kiểm tra server còn sống | ❌ |
| **GET** | `/api/health/circuit-breaker` | Trạng thái Circuit Breaker | ✅ |

*Xem chi tiết toàn bộ danh sách API và tham số tại giao diện `/api-docs`.*

---

## Đóng góp

Mọi đóng góp (Issue, Pull Request) đều được hoan nghênh. Vui lòng tạo issue trước khi tạo PR để thảo luận về thay đổi.

---

## Giấy phép (License)

Dự án phát hành theo giấy phép [ISC](LICENSE).
