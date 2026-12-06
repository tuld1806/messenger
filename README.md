# Messenger — base Node.js

Base đã triển khai giai đoạn 1–2 với **Node.js 24.23.0 / Express 5.2.1 / Prisma 7.10.1 / PostgreSQL 16**, tài khoản, session lưu database và hồ sơ người dùng. Schema có đủ tám bảng theo `ktpm-chatroom`.

Giai đoạn 2 bổ sung phòng public/private, mã mời, thành viên, moderation và phân quyền bitmask. Tin nhắn, file/avatar, Socket.IO và giao diện mới thuộc giai đoạn 3; Locust thuộc giai đoạn 4. Frontend chat đôi cũ trong `public/` được giữ để tham khảo nhưng không phục vụ qua backend mới vì phụ thuộc API JWT đã bỏ. `/` hiện trả 404; dùng `/api-docs` để thử API.

Lộ trình và tên chuẩn: [docs/refactor](docs/refactor/00_TU_KHOA_VA_QUY_TAC.md). Các tài liệu cloud ngoài thư mục này là cải tiến về sau. Không chuyển dữ liệu hoặc áp migration mới lên MySQL cũ.

## Chạy backend tại máy

Cần Node.js 24 (có thể dùng `nvm use`) và Docker Compose để chạy PostgreSQL 16. Thao tác dưới đây dùng database phát triển mới `messenger_dev`.

```bash
cp .env.example .env
# Sửa POSTGRES_PASSWORD và DATABASE_URL trong .env cho khớp nhau.
# Node chạy trên host: URL dùng 127.0.0.1:5432.
docker compose up -d db
npm ci
npm run db:generate
npm run db:deploy
# Seed không tự đọc .env: chỉ nhận URL đích được chỉ định rõ.
SEED_DATABASE_URL='postgresql://messenger:<password>@127.0.0.1:5432/messenger_dev' npm run seed
npm start
```

Thay `<password>` bằng mật khẩu development đã đặt; các ký tự đặc biệt trong URL cần percent-encode. Không đưa URL/token thật vào Git. `.env` cũ dùng MySQL phải được thay trước khi chạy; backend từ chối URL khác PostgreSQL.

- Health: `http://localhost:3000/api/health` → text `OK`, chỉ kiểm HTTP.
- Swagger UI: `http://localhost:3000/api-docs`.
- OpenAPI JSON: `http://localhost:3000/api-docs.json`.
- Demo sau seed: xem tài khoản/mật khẩu development trong [prisma/seed.js](prisma/seed.js); không seed môi trường production.

Tạo migration tiếp theo trên database development bằng `npm run db:migrate -- --name <ten>`. Startup không tự migrate. `db:deploy` có thể chạy lại và chỉ áp migration còn thiếu; không dùng `db push` thay migration.

## Chạy cả app và database bằng Docker

`.env.example` dành cho Node chạy trên host. Với app ở container, chỉ rõ `DATABASE_URL` có hostname `db` thay vì `127.0.0.1`, cùng database/user/password của dịch vụ PostgreSQL:

```bash
# POSTGRES_* được đọc từ .env. DATABASE_URL dưới đây ghi đè URL host trong .env.
export DATABASE_URL='postgresql://messenger:<password>@db:5432/messenger_dev'
docker compose up -d db
docker compose build app
docker compose run --rm app npm run db:deploy
docker compose up -d app
```

Volume PostgreSQL giữ dữ liệu giữa các lần chạy. `docker compose down` dừng dịch vụ; chỉ xóa volume nếu chủ động muốn hủy database development. Tách lệnh migrate khỏi khởi động app. `SIGINT`/`SIGTERM` dừng nhận HTTP và đóng Prisma cùng pool PostgreSQL.

## Cấu hình

| Biến | Hành vi |
| --- | --- |
| `DATABASE_URL` | Bắt buộc URL PostgreSQL, không có credential fallback |
| `NODE_ENV` | `development` (mặc định), `test`, `production` |
| `PORT` | Mặc định 3000, integer 1..65535 |
| `SESSION_TTL_SECONDS` | Mặc định 86400, integer 1..31536000; có thể giảm để kiểm hết hạn |
| `UPLOAD_ROOT` | Mặc định `./storage`; giai đoạn 1–2 chưa upload hoặc phục vụ file |
| `CORS_ORIGINS` | CSV origin http(s) chính xác, ví dụ `http://localhost:5500`; mặc định cùng origin |
| `POSTGRES_DB/USER/PASSWORD` | Cấu hình Compose, không thay thế `DATABASE_URL` trong Node |

## API giai đoạn 1

| Method | Endpoint | Xác thực / kết quả |
| --- | --- | --- |
| GET | `/api/health` | Public; text `OK` |
| POST | `/api/auth/register` | `{username,password,displayName?}` → 201 user; không tự đăng nhập |
| POST | `/api/auth/login` | `{username,password}` → `{sessionId,expiresAt,user}` |
| POST | `/api/auth/logout` | Bearer; thu hồi đúng session, trả `{}` |
| GET | `/api/auth/me` | Bearer; user hiện tại |
| GET | `/api/user/:id` | Hồ sơ public; token nếu gửi phải hợp lệ |
| PATCH | `/api/user/me` | Bearer; ít nhất một trường `displayName`, `presence`, `statusText` |

Thành công dùng `{data: ...}`, lỗi dùng `{error:{code,message}}`. `UserDTO` gồm `id,username,displayName,avatarUrl,presence,statusText`; không lộ hash, đường dẫn file hoặc session khác. Presence là `ONLINE/OFFLINE/AWAY/BUSY`, effective `OFFLINE` khi không còn phiên hợp lệ. `statusText: null` hoặc chuỗi trống xóa trạng thái.

Username được kiểm raw tối đa 32 code point rồi trim/lowercase, khớp `[a-z0-9_.]{3,32}`. Mật khẩu không trim, tối thiểu 6 code point và tối đa 72 byte UTF-8; bcrypt cost 10. Display name raw tối đa 64 code point rồi trim, không rỗng; status raw tối đa 128 code point. Từ chối trường dư/sai kiểu, NUL trong text lưu database và UTF-16 không hợp lệ; mật khẩu giữ NUL hợp lệ. JSON request tối đa 64 KiB.

Client gửi `Authorization: Bearer <sessionId>`. Đây là UUID v4 opaque lưu PostgreSQL, không phải JWT. Mỗi login tạo phiên độc lập; logout/hết hạn một phiên không vô hiệu hóa các phiên khác. Chưa có kết nối socket trong giai đoạn 1–2; hook thu hồi/expiry đã sẵn sàng để nối ở giai đoạn 3.

## API phòng và thành viên — giai đoạn 2

Mọi mutation dùng session Bearer. Listing, public overview và invite preview cho phép guest; nếu gửi token thì token phải hợp lệ. Xem đủ request/response tại `/api-docs` và [hợp đồng GĐ2](docs/refactor/02_PHONG_CHAT_VA_PHAN_QUYEN.md#5-rest-api-cần-triển-khai).

| Method | Endpoint dưới `/api/chatrooms` | Hành vi |
| --- | --- | --- |
| POST | `/` | `{name,motd?,isPublic?,inviteCode?}` → 201 phòng + inviteLink |
| GET | `/listing`, `/mine` | Public listing / các phòng đang tham gia; limit mặc định 50, tối đa 100 |
| GET | `/:id/overview` | Public guest hoặc private member; tối đa 50 user, memberCount đầy đủ |
| PATCH / DELETE | `/:id` | Manager sửa name/motd; chỉ owner xóa phòng |
| GET / POST | `/invite/:code`, `/invite/:code/join` | Preview metadata / join bằng mã hiện tại |
| POST | `/:id/join`, `/:id/leave` | Join public/private / leave với silentLeave và reason tùy chọn |
| POST | `/:id/invite-code` | Manager private room reset mã; mã cũ mất hiệu lực |
| GET | `/:id/members` | Active member; người có BAN_MEMBERS được thấy thêm bản ghi ban |
| POST | `/:id/members/:userId/:action` | kick, ban, unban, mute, unmute; reason tùy chọn |
| PUT | `/:id/members/:userId/permissions` | Thay toàn bộ permissionBits 0..255 theo quyền cấp phép |
| POST | `/:id/transfer-ownership` | Owner chuyển cho newOwnerId đang active |

Private room tự sinh mã nếu thiếu; `inviteLink` dạng `/?invite=<code>` dành cho UI giai đoạn 3. Mã chỉ xuất hiện với active manager; preview và event chung luôn ẩn mã. Public/private được chọn khi tạo và không thay qua PATCH.

Chủ phòng có ALL=255, thành viên mới có SEND_MESSAGES + EDIT_MESSAGES=3. Owner phải chuyển chủ trước khi leave. Ban giữ membership inactive, unban xóa record để user tự join lại; kick/leave xóa record. Chỉ owner được cấp admin, chuyển chủ hoặc xóa phòng. Mọi mutation phòng hiện hữu khóa row phòng, rồi kiểm lại session/quyền trong cùng transaction.

Publisher và cleanup adapter hiện là no-op: API hoạt động nhưng chưa có realtime hoặc xử lý file vật lý. Event được chuẩn bị sau commit; lỗi adapter không đổi kết quả đã commit và được log an toàn. Base chưa có outbox/replay.

## Kiểm thử

```bash
npm run test:unit

# Dùng DB test độc lập, tuyệt đối không trỏ tới messenger_dev.
# Tạo DB bằng user PostgreSQL được chỉ định, ví dụ cho Compose development:
docker compose exec db sh -c 'createdb -U "$POSTGRES_USER" messenger_test'
TEST_DATABASE_URL='postgresql://messenger:<password>@127.0.0.1:5432/messenger_test' \
TEST_UPLOAD_ROOT='./.test-storage/phase2' \
npm run test:integration
```

Integration tests bắt buộc `TEST_DATABASE_URL` có tên database kết thúc `_test`, `TEST_UPLOAD_ROOT` riêng, và chỉ reset dữ liệu trong database đó. Helper tự áp migration; không dùng `.env` làm URL test dự phòng. Bộ test dùng PostgreSQL thật cho constraints, rollback và cạnh tranh transaction. `npm test` chạy cả unit và integration, do đó cũng cần hai biến test.

Seed chỉ nhận `SEED_DATABASE_URL` có tên database kết thúc `_dev`, từ chối `NODE_ENV=production`, upsert user/credential trong transaction và chạy lại không tạo bản sao. Seed không tạo phòng hoặc session, không reset database và không đổi mật khẩu demo đã tồn tại.

## Cấu trúc

```text
src/app.js                 Express factory, không mở cổng/pool
src/dependencies.js        Composition root và dependency injection
src/server.js              Connect/listen/shutdown
src/config/                Config, Prisma factory, OpenAPI
src/api/                   HTTP adapters và middleware
src/core/                  Service, repository, validation, DTO, transaction
prisma/                    Schema PostgreSQL, migration, seed
tests/                    Unit + PostgreSQL integration
```
