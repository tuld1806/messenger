# Messenger — baseline và Rate Limiting + Valet Key

Base gồm bốn giai đoạn refactor với **Node.js 24.23.0 / Express 5.2.1 / Prisma 7.10.1 / PostgreSQL 16**, tài khoản, session lưu database và hồ sơ người dùng. Schema có đủ tám bảng theo `ktpm-chatroom`.

Phòng public/private, invite, moderation và permissions được nối với nhắn tin HTTP/Socket.IO, file/avatar trên filesystem và giao diện HTML/CSS/JS modules phong cách Discord. Mở `/` để sử dụng hoặc `/api-docs` để thử API.

Bản cải tiến nằm trong `extensions/cloud/`, bổ sung **Rate Limiting bằng Redis** và **Valet Key cho attachment**: trình duyệt gửi byte tệp trực tiếp tới object storage, ứng dụng nhận metadata và tham chiếu. Hai pattern cùng bật trong variant `combined`; variant `baseline` dùng ứng dụng gốc. Source baseline trong `src/`, `public/`, `prisma/` và package/Docker/Compose gốc được giữ nguyên.

## Trạng thái và đường chạy

| Phần | Trạng thái | Tài liệu |
| --- | --- | --- |
| Baseline | Có ứng dụng và kiểm thử chức năng | Các mục baseline bên dưới |
| Combined: Rate Limiting + Valet | Đã triển khai, kiểm thử native | [Extension](extensions/cloud/README.md), [kết quả xác minh](extensions/cloud/VALIDATION.md) |
| Dùng thử combined trên local | Cấu hình thủ công sau khi có Node/PostgreSQL/Redis/MinIO | [Hướng dẫn local](extensions/cloud/LOCAL_QUICKSTART.md) |
| Bootstrap máy mới/local/Kaggle | Đã có bootstrap native sở hữu runtime, hỗ trợ Linux/amd64; lifecycle PostgreSQL đầy đủ **NOT RUN** vì chưa có binary PostgreSQL 16 đã ghim | [Bootstrap](tools/native/README.md), [bàn giao](docs/BAN_GIAO_LOCAL_KAGGLE.md) |
| Bộ công cụ so sánh K0–K5 | Đã có mã trong `load/comparison/`, báo cáo và comparator; kiểm thử tooling đã chạy | [Hướng dẫn bộ tải](load/README.md), [hợp đồng](load/comparison/contract.md) |
| Notebook Kaggle | Có một notebook nguồn; còn `SOURCE_COMMIT` placeholder nên phải export bằng SHA đã công bố | [Notebook](load/kaggle/messenger_patterns_comparison.ipynb), [hướng dẫn bộ tải](load/README.md) |

Toàn bộ mã nguồn, bootstrap, bộ công cụ K0–K5 và notebook nằm trong **một repo** `tuld1806/messenger`. Notebook nguồn hiện giữ `SOURCE_COMMIT` bằng 40 số 0; sau khi commit chứa mã đã được công bố, phải dùng `load/comparison/export-notebook.py` để tạo file bàn giao với SHA 40 ký tự. Chỉ file đã export mới đủ thông tin để clone đúng commit trên Kaggle.

`/tmp` trên máy phát triển chỉ là nơi đã dùng để kiểm thử. Người nhận repo không cần có sẵn các thư mục đó. Bootstrap tạo runtime riêng từ phiên bản/checksum được khai báo trong repo; không dùng daemon, database, credential hay file env cũ. Bootstrap native hiện chỉ nhắm Linux/amd64 (Ubuntu/WSL2 trên kiến trúc tương thích).

Lộ trình baseline: [docs/refactor](docs/refactor/00_TU_KHOA_VA_QUY_TAC.md). Thiết kế cải tiến: [Rate Limiting + Valet và phép đo](docs/superpowers/specs/2026-12-07-rate-limiting-valet-kaggle-design.md). Không chuyển dữ liệu hoặc áp migration mới lên MySQL cũ.

## Chạy baseline tại máy

Cần Node.js **24.23.0** (`nvm install` rồi `nvm use` nếu đã cài nvm) và PostgreSQL **16**. Ví dụ dưới dùng Docker Compose cho database; nếu PostgreSQL đã chạy native, tạo database/user tương ứng rồi bỏ lệnh Compose. Các lệnh dùng terminal Bash trên Linux/Ubuntu/WSL2, từ thư mục gốc repo. Chỉ clone được phần cải tiến sau khi commit chứa các file đó đã được đẩy lên remote.

```bash
git clone https://github.com/tuld1806/messenger.git
cd messenger
```

Thao tác dưới đây dùng database phát triển mới `messenger_dev`:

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

## Chạy baseline và database bằng Docker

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


## Kiểm thử chức năng

Hai suite `tests/unit/load.test.js` và `tests/unit/loadCleanup.test.js` còn import công cụ trong `load/` đã bị xóa trước triển khai cải tiến. Vì vậy, `npm test`/`npm run test:unit` toàn repo hiện chưa phải lệnh nghiệm thu đạt. Lệnh dưới kiểm unit của ứng dụng, loại rõ hai suite bộ tải đó; việc migrate chúng thuộc kế hoạch xây bộ tải mới.

```bash
node node_modules/jest/bin/jest.js --runInBand tests/unit \
  --testPathIgnorePatterns 'tests/unit/load(Cleanup)?\.test\.js'

# Dùng DB test độc lập, tuyệt đối không trỏ tới messenger_dev.
# Tạo DB bằng user PostgreSQL được chỉ định, ví dụ cho Compose development:
docker compose exec db sh -c 'createdb -U "$POSTGRES_USER" messenger_test'
TEST_DATABASE_URL='postgresql://messenger:<password>@127.0.0.1:5432/messenger_test' \
TEST_UPLOAD_ROOT='./.test-storage/phase3' \
npm run test:integration
```

Integration tests bắt buộc `TEST_DATABASE_URL` có tên database kết thúc `_test`, `TEST_UPLOAD_ROOT` riêng, và chỉ reset dữ liệu trong database đó. Helper tự áp migration; không dùng `.env` làm URL test dự phòng. Bộ test dùng PostgreSQL thật cho constraints, rollback và cạnh tranh transaction. Chạy unit ứng dụng, integration và Chromium E2E bằng các lệnh tường minh trong mục này; không coi việc loại suite load là toàn bộ `npm test` đạt.

Browser tests dùng database `_test` riêng với server test cổng 3103; helper áp migration và reset đúng database chỉ định:

```bash
npx playwright install chromium
TEST_DATABASE_URL='postgresql://messenger:<password>@127.0.0.1:5432/messenger_e2e_test' \
TEST_UPLOAD_ROOT='./.test-storage/phase3-e2e' npm run test:e2e
```

Không chạy các bộ integration reset cùng một DB đồng thời. Chạy integration và E2E song song chỉ khi hai URL trỏ database độc lập.

Seed chỉ nhận `SEED_DATABASE_URL` có tên database kết thúc `_dev`, từ chối `NODE_ENV=production`, upsert user/credential trong transaction và chạy lại không tạo bản sao. Seed không tạo phòng hoặc session, không reset database và không đổi mật khẩu demo đã tồn tại.

Kiểm thử extension và môi trường Redis/MinIO được mô tả trong [README extension](extensions/cloud/README.md#kiểm-thử-chức-năng). Lệnh `npm --prefix extensions/cloud test` hiện gồm kiểm cấu hình Compose nên cần **Docker Compose CLI**, không cần chạy daemon cho hai test cấu hình. Lane native không phụ thuộc CLI Docker còn nằm trong kế hoạch bàn giao. Các kết quả đã chạy và giới hạn xác minh được ghi trong [VALIDATION.md](extensions/cloud/VALIDATION.md).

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
extensions/cloud/          Rate Limiting + Valet, SQL và kiểm thử riêng
docs/                      Thiết kế, kế hoạch, bàn giao và báo cáo
```

`tools/native/`, `load/comparison/` và `load/kaggle/messenger_patterns_comparison.ipynb` là các đường dẫn đã có trong cây hiện tại. Không dùng các script npm `load:*` cũ; đường chạy mới nằm trong [hướng dẫn bộ tải](load/README.md).

## Kiểm thử tải Kaggle

Kịch bản đã chốt so sánh đúng **hai phiên bản**: B = baseline, RV = combined (Rate Limiting + Valet cùng bật). Dùng **50 người trong 5 phòng**, với chat thường, upload tệp và spam; mỗi lượt đo **150 giây**, chạy bốn lượt **B → RV → RV → B**. Tổng thời gian mục tiêu khoảng **17–20 phút sau khi cài môi trường**, chưa tính tải/cài toolchain, và cần ghi thời gian thực tế.

Mã notebook và bộ tải đã có: notebook clone commit đã ghim, gọi bootstrap native, precheck chat/tệp, chạy bốn lượt, kiểm correctness/chất lượng và xuất báo cáo/CSV/JSON/biểu đồ/ZIP. Tuy nhiên, bootstrap chưa có binary PostgreSQL 16 đã ghim để chạy đầy đủ lifecycle; `NATIVE_POSTGRES_BIN` phải được cung cấp cùng binary `initdb` tương ứng. Vì chưa có binary này và chưa có tài khoản/quyền Kaggle để chạy phiên mới, lifecycle PostgreSQL và benchmark Kaggle đều **NOT RUN**. Không có số liệu benchmark thành công trong repo.

Xem [quy trình bàn giao và tiêu chí nghiệm thu](docs/BAN_GIAO_LOCAL_KAGGLE.md), [kế hoạch K0–K5](docs/superpowers/plans/2026-12-07-kaggle-pattern-comparison.md) và [báo cáo baseline lịch sử](docs/refactor/04_KIEM_THU_TAI_VA_BAN_GIAO.md#ket-qua-giai-doan-4). Kết quả cũ trong `messenger-load-result/` không phải bằng chứng đo combined. Lượt chưa chạy phải ghi `NOT RUN`; kiểm thử chức năng local không thay cho số liệu tải Kaggle.

## Dữ liệu và giới hạn baseline

Backup gồm PostgreSQL (`pg_dump` với URL đích chỉ định) **và** toàn bộ `UPLOAD_ROOT`; giữ cùng thời điểm nhất quán bằng cách dừng mutation/app trong khi backup. Restore vào database/root mới, áp dụng đúng phiên bản schema rồi kiểm file/history trước khi sử dụng. Không dùng cleanup tải để reset development. Database thử có thể tạo mới bằng `createdb`, nhưng luôn chọn URL hậu tố `_test` hoặc `_load` đúng công cụ.

Baseline dùng một app instance, broadcast trong process và filesystem cục bộ. URL attachment là công khai, kể cả file thuộc phòng private. Socket.IO chưa có durable replay hoặc cam kết exactly-once; reconnect cần tải lại REST. Combined bổ sung quota và lưu attachment trong object storage nhưng vẫn dùng luồng realtime gốc; xem [giới hạn và hành vi extension](extensions/cloud/README.md).
