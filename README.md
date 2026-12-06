# Messenger — base Node.js

Base gồm bốn giai đoạn refactor với **Node.js 24.23.0 / Express 5.2.1 / Prisma 7.10.1 / PostgreSQL 16**, tài khoản, session lưu database và hồ sơ người dùng. Schema có đủ tám bảng theo `ktpm-chatroom`.

Phòng public/private, invite, moderation và permissions được nối với nhắn tin HTTP/Socket.IO, file/avatar trên filesystem và giao diện HTML/CSS/JS modules phong cách Discord. Mở `/` để sử dụng hoặc `/api-docs` để thử API. Bộ kiểm thử tải Locust và notebook Kaggle được hướng dẫn trong [load/README.md](load/README.md); trạng thái từng lượt được ghi trong báo cáo giai đoạn 4.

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

- Giao diện: `http://localhost:3000/` (đăng ký/đăng nhập hoặc đọc phòng public dưới quyền guest).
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

Volume PostgreSQL giữ dữ liệu giữa các lần chạy. `docker compose down` dừng dịch vụ; chỉ xóa volume nếu chủ động muốn hủy database development. Tách lệnh migrate khỏi khởi động app. `SIGINT`/`SIGTERM` dừng nhận HTTP và đóng socket, timer, HTTP/streams và Prisma cùng pool PostgreSQL.

## Cấu hình

| Biến | Hành vi |
| --- | --- |
| `DATABASE_URL` | Bắt buộc URL PostgreSQL, không có credential fallback |
| `NODE_ENV` | `development` (mặc định), `test`, `production` |
| `PORT` | Mặc định 3000, integer 1..65535 |
| `SESSION_TTL_SECONDS` | Mặc định 86400, integer 1..31536000; có thể giảm để kiểm hết hạn |
| `UPLOAD_ROOT` | Mặc định `./storage`; nơi lưu file UUID, cần giữ volume qua restart |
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

Username được kiểm raw tối đa 32 code point rồi trim/lowercase, khớp `[a-z0-9_.]{3,32}`. Mật khẩu không trim, tối thiểu 6 code point và tối đa 72 byte UTF-8; bcrypt cost 10. Display name raw tối đa 64 code point rồi trim, không rỗng; status raw tối đa 128 code point. Từ chối trường dư/sai kiểu, NUL trong text lưu database và UTF-16 không hợp lệ; mật khẩu giữ NUL hợp lệ. JSON thông thường tối đa 64 KiB; riêng POST messages tối đa 40 MiB.

Client gửi `Authorization: Bearer <sessionId>`. Đây là UUID v4 opaque lưu PostgreSQL, không phải JWT. Mỗi login tạo phiên độc lập; logout/hết hạn một phiên không vô hiệu hóa các phiên khác. Socket handshake dùng `auth: {sessionId}`. Logout/hết hạn đóng mọi tab dùng phiên đó và giữ phiên độc lập khác; disconnect mạng không thu hồi phiên.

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

Private room tự sinh mã nếu thiếu; `inviteLink` dạng `/?invite=<code>` mở màn hình preview/join trong UI. Mã chỉ xuất hiện với active manager; preview và event chung luôn ẩn mã. Public/private được chọn khi tạo và không thay qua PATCH.

Chủ phòng có ALL=255, thành viên mới có SEND_MESSAGES + EDIT_MESSAGES=3. Owner phải chuyển chủ trước khi leave. Ban giữ membership inactive, unban xóa record để user tự join lại; kick/leave xóa record. Chỉ owner được cấp admin, chuyển chủ hoặc xóa phòng. Mọi mutation phòng hiện hữu khóa row phòng, rồi kiểm lại session/quyền trong cùng transaction.

Publisher truy vấn active membership sau commit rồi phát tới personal user rooms; người bị kick/ban/leave nhận sự kiện liên quan, sau đó không nhận tin mới. Cleanup xóa metadata trong transaction và bytes sau commit. Lỗi publish/xóa bytes được log an toàn, không biến kết quả đã commit thành lỗi. Base chưa có outbox/replay.

## Tin nhắn, file và realtime — giai đoạn 3

| Method | Endpoint | Hành vi |
| --- | --- | --- |
| GET | `/api/chatrooms/:roomId/history` | limit 1..100, beforeMessageId scope cùng room; `{data,page}` cũ → mới |
| GET | `/api/chatrooms/:roomId/search` | q bắt buộc, tối đa 4000 code points; substring không phân biệt hoa/thường, `%`/`_` literal |
| POST | `/api/chatrooms/:roomId/messages` | `{content?,uploadedFiles?:[{attachment,fileName?}]}`; trả 201 MessageDTO |
| PATCH / DELETE | `/api/chatrooms/:roomId/messages/:messageId` | Sửa tin mình với EDIT; xóa tin mình không cần DELETE, tin người khác cần DELETE |
| GET | `/api/assets/:assetId` | Public URL trả file, nosniff; media không xác minh được ép download |
| PUT / DELETE | `/api/user/me/avatar`, `/api/chatrooms/:id/avatar` | Multipart field `file` hoặc raw bytes + X-File-Name; xóa/thay avatar |
| GET | `/api/user/:id/avatar`, `/api/chatrooms/:id/avatar` | Bytes avatar hiện tại; room áp read policy |

Content tối đa 4000 Unicode code points trước trim; phải còn text hoặc file. Tối đa 5 attachments × 5 MiB/file, base64 chuẩn không có tiền tố data URL. Avatar nhận PNG/JPEG/WebP/GIF với signature khớp extension. **File URL công khai kể cả attachment trong phòng private** theo phạm vi base; không có endpoint liệt kê assets. HTTP dùng request ID và không log password/session/base64.

Edit nhận `{content?,keepAttachments?:boolean}`; mặc định bỏ attachments như reference, `sentAt` giữ nguyên. UI có lựa chọn giữ file rõ ràng. Muted chặn gửi/sửa, vẫn cho tác giả xóa tin của mình. History/search đọc public guest hoặc private active member; token đã gửi phải hợp lệ.

Socket text command `message:send {roomId,content}` trả ack `{ok:true,data}` hoặc `{ok:false,error:{code,message,status}}`. File gửi qua HTTP; socket trả `USE_HTTP_FOR_ATTACHMENTS` nếu gửi uploadedFiles. Server phát `realtime:event {type,payload}` đủ 16 types theo [hợp đồng GĐ3](docs/refactor/03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md#63-event-envelope-và-16-event-types); `session:ended {reason}` là control riêng. Socket giới hạn 32 KiB, HTTP message 40 MiB.

UI lưu phiên trong sessionStorage, render text an toàn, dedupe UUID giữa ack/HTTP và broadcast, giữ bản nháp khi lỗi. Reconnect tải lại snapshot REST gồm sửa/xóa đã lỡ, reset cursor; không tự gửi lại lệnh, không buffer gửi offline. Ack timeout hiển thị kết quả chưa xác định và yêu cầu người dùng kiểm tra lịch sử. UI desktop ba vùng, mobile có drawer, hỗ trợ thu âm attachment khi browser/microphone cho phép.


## Kiểm thử

```bash
npm run test:unit

# Dùng DB test độc lập, tuyệt đối không trỏ tới messenger_dev.
# Tạo DB bằng user PostgreSQL được chỉ định, ví dụ cho Compose development:
docker compose exec db sh -c 'createdb -U "$POSTGRES_USER" messenger_test'
TEST_DATABASE_URL='postgresql://messenger:<password>@127.0.0.1:5432/messenger_test' \
TEST_UPLOAD_ROOT='./.test-storage/phase3' \
npm run test:integration
```

Integration tests bắt buộc `TEST_DATABASE_URL` có tên database kết thúc `_test`, `TEST_UPLOAD_ROOT` riêng, và chỉ reset dữ liệu trong database đó. Helper tự áp migration; không dùng `.env` làm URL test dự phòng. Bộ test dùng PostgreSQL thật cho constraints, rollback và cạnh tranh transaction. `npm test` chạy tuần tự unit, integration và Chromium E2E, dừng khi một bộ lỗi; do đó cần hai biến test và Chromium đã cài. Server E2E dùng cùng DB test sau khi integration kết thúc.

Browser tests dùng database `_test` riêng với server test cổng 3103; helper áp migration và reset đúng database chỉ định:

```bash
npx playwright install chromium
TEST_DATABASE_URL='postgresql://messenger:<password>@127.0.0.1:5432/messenger_e2e_test' \
TEST_UPLOAD_ROOT='./.test-storage/phase3-e2e' npm run test:e2e
```

Không chạy các bộ integration reset cùng một DB đồng thời. Chạy integration và E2E song song chỉ khi hai URL trỏ database độc lập.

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
src/realtime/              Socket.IO adapter và audience dispatcher
public/                    HTML/CSS/JS modules
tests/                     Unit + PostgreSQL integration/system + Playwright
load/                      Locust, script cô lập dữ liệu thử và notebook Kaggle
```

## Kiểm thử tải và giới hạn base

Xem [hướng dẫn tải local/Kaggle](load/README.md) và [báo cáo giai đoạn 4](docs/refactor/04_KIEM_THU_TAI_VA_BAN_GIAO.md#ket-qua-giai-doan-4). Dùng database hậu tố `_load`, role và file root riêng; runner không lấy `.env` development. Notebook clone `tuld1806/messenger` tại commit đã push được chỉ định rõ. Lượt Kaggle chưa thực thi được ghi `NOT RUN`; chưa có SLO hiệu năng.

Backup gồm PostgreSQL (`pg_dump` với URL đích chỉ định) **và** toàn bộ `UPLOAD_ROOT`; giữ cùng thời điểm nhất quán bằng cách dừng mutation/app trong khi backup. Restore vào database/root mới, áp dụng đúng phiên bản schema rồi kiểm file/history trước khi sử dụng. Không dùng cleanup tải để reset development. Database thử có thể tạo mới bằng `createdb`, nhưng luôn chọn URL hậu tố `_test` hoặc `_load` đúng công cụ.

Base dùng một app instance, broadcast trong process và filesystem cục bộ. URL attachment là công khai, kể cả file thuộc phòng private. Socket.IO chưa có durable replay hoặc cam kết exactly-once; reconnect cần tải lại REST. Các phương án cloud ngoài `docs/refactor` vẫn là cải tiến về sau.
