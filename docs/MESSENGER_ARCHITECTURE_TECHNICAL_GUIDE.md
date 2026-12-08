# Messenger — tài liệu kiến trúc và logic codebase

## 0. Mục đích và phạm vi

Tài liệu này mô tả codebase Messenger hiện hành từ góc nhìn của người cần đọc, sửa hoặc kiểm thử hệ thống. Nguồn chuẩn là mã nguồn hiện tại:

- Core application: `src/`, `public/`, `prisma/`.
- `baseline`: `src/server.js`, PostgreSQL và filesystem cục bộ.
- `combined`: `extensions/cloud/`, bổ sung Redis Token Bucket và MinIO/S3 Valet Key.
- Harness và artifact: `load/comparison/`, `artifact/`.

Tài liệu không dùng `docs/refactor/`. Codebase hiện tại không có Queue/BullMQ, Circuit Breaker, asynchronous message persistence hoặc durable outbox cho realtime. Combined vẫn ghi message đồng bộ vào PostgreSQL.

---

## 1. Bức tranh tổng thể

Messenger là ứng dụng chat phòng gồm:

1. Đăng ký, đăng nhập và session Bearer.
2. Phòng public/private, invite code, membership và moderation.
3. Gửi, sửa, xóa, tìm kiếm và phân trang message.
4. Realtime qua Socket.IO.
5. Attachment/avatar theo hai luồng:
   - Baseline: file đi qua Node.js, lưu filesystem.
   - Combined: message file đi trực tiếp tới MinIO/S3 bằng Valet Key.
6. Rate Limiting bằng Redis cho gửi tin và cấp upload ticket trong combined.

### 1.1. Hai variant runtime

| Variant | Entrypoint | Thành phần thêm | Message attachment | Quota |
|---|---|---|---|---|
| `baseline` | `src/server.js` → `startServer()` | Không | Base64 qua application server | Không có Redis quota |
| `combined` | `extensions/cloud/server.js` → `startCloudServer()` | Redis, MinIO/S3, cloud schema | Multipart POST trực tiếp storage | Redis Token Bucket |

Combined giữ lại core service và chỉ bọc các điểm cần mở rộng:

```text
base dependencies
    ↓
HybridAssetService
    ↓
MessageService gốc
    ↓
ValetMessageService
    ↓
RateLimitedMessageService
```

### 1.2. Sơ đồ thành phần

```mermaid
flowchart TB
    Browser[Browser UI\nHTML/CSS/ES modules]
    Express[Express\nrequest id, CORS, JSON limits]
    Auth[Auth middleware\nBearer session]
    Services[Core services\nAuth, Room, Message, Asset]
    Repos[Repositories\nPrisma transaction client]
    PG[(PostgreSQL 16)]
    Socket[Socket.IO\ntext commands + events]
    FS[(Local filesystem)]
    Redis[(Redis\nToken Bucket)]
    S3[(MinIO / S3\nprivate bucket)]
    Cloud[Combined wrappers\nRateLimit + Valet]

    Browser -->|HTTP REST| Express
    Browser -->|Socket.IO| Socket
    Express --> Auth --> Services
    Socket --> Auth
    Socket --> Services
    Services --> Repos --> PG
    Services --> FS
    Express --> Cloud
    Cloud --> Redis
    Cloud --> S3
    Cloud --> Services
    Services -->|publish after commit| Socket
```

---

## 2. Bản đồ repository và quy ước tầng

```text
src/
  app.js                         Express composition
  server.js                      HTTP server + lifecycle
  dependencies.js                Composition root + dependency injection
  config/                        environment, Prisma, Swagger
  api/routes/                    HTTP method/path/auth
  api/controllers/               HTTP adapter → service
  api/middlewares/               auth và error normalization
  core/constants.js              limits, permissions, events
  core/dto.js                    object whitelist trả ra ngoài
  core/validation.js             validation dùng chung
  core/roomValidation.js         room/invite validation
  core/messageValidation.js      message/query validation
  core/roomPolicy.js             permission/membership policy
  core/roomEvents.js             event và audience
  core/transactions.js           retry transaction
  core/repositories/             query qua Prisma
  core/services/                 nghiệp vụ và transaction orchestration
  realtime/                      Socket.IO và dispatcher

public/js/                       frontend state, REST, session, realtime, upload
prisma/                          schema, migration, seed
extensions/cloud/                combined server, rate, storage, Valet, GC
load/comparison/                 comparison harness và public report
artifact/                        artifact phân tích metric
```

Nguyên tắc phụ thuộc:

- Route biết controller và middleware, không biết Prisma.
- Controller đọc `req`, gọi service và trả envelope HTTP.
- Service quyết định validation nghiệp vụ, transaction, permission và event.
- Repository nhận Prisma client hoặc transaction client.
- DTO kiểm soát field được lộ ra ngoài.
- Dispatcher nhận event đã được service quyết định; client không chọn audience.
- Cloud extension tái sử dụng core, không nhân bản room/message policy.

`src/dependencies.js` tạo database, repository, service, realtime dispatcher, transaction runner, publisher, cleanup, clock và ID generator. Dependency injection cho phép test thay database, clock, publisher, cleanup hoặc ID generator bằng fake/spy.

---

## 3. Runtime, configuration và lifecycle

### 3.1. Runtime

| Thành phần | Vai trò |
|---|---|
| Node.js 24 | CommonJS application runtime |
| Express 5 | HTTP routing/middleware |
| Prisma 7 + adapter-pg | PostgreSQL access |
| PostgreSQL 16 | durable state, transaction, lock |
| Socket.IO 4 | realtime command/event |
| Filesystem | baseline asset/avatar |
| Redis | combined quota state |
| MinIO/S3 | combined private object storage |

PostgreSQL pool có `max=10`, connection timeout 5 giây và idle timeout 30 giây.

### 3.2. Core environment

| Biến | Ý nghĩa | Mặc định/giới hạn |
|---|---|---|
| `NODE_ENV` | development/test/production | development |
| `DATABASE_URL` | PostgreSQL URL bắt buộc | phải có host và database |
| `PORT` | HTTP port | 3000, 1..65535 |
| `SESSION_TTL_SECONDS` | tuổi session | 86400, tối đa 31536000 |
| `UPLOAD_ROOT` | root filesystem asset | `./storage` |
| `CORS_ORIGINS` | exact origins, CSV | rỗng nếu không cấu hình |

`src/config/env.js` reject URL sai scheme, số sai, origin không hợp lệ, chuỗi có NUL hoặc `NODE_ENV` không được hỗ trợ.

### 3.3. Cloud environment

Combined cần `CLOUD_SCOPE`, `REDIS_URL`, `S3_INTERNAL_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID` và `S3_SECRET_ACCESS_KEY`.

- `CLOUD_SCOPE` có dạng `[a-z0-9_-]{1,80}`.
- Internal endpoint dùng cho Node.js HEAD/COPY.
- Public endpoint dùng cho browser và signed URL.
- Bucket phải private.
- Không ghi credential hoặc signed URL vào log/public artifact.

### 3.4. Startup/shutdown

Startup:

1. Tạo dependencies.
2. Kết nối Prisma.
3. Tạo Express app.
4. Tạo HTTP server.
5. Gắn Socket.IO.
6. Listen trên port.

Shutdown:

1. Dừng realtime.
2. Đóng HTTP/idle connections; timeout 10 giây có fallback.
3. Đóng Redis/S3 nếu combined.
4. Disconnect Prisma và PostgreSQL pool.

Import module không tự đăng ký signal handler; chỉ entrypoint chạy trực tiếp mới đăng ký `SIGINT`/`SIGTERM`.

---

## 4. Data model và quy ước dữ liệu

### 4.1. Model

| Model | Vai trò | Khóa/chỉ mục |
|---|---|---|
| `User` | danh tính/profile | UUID, unique username |
| `UserCredential` | bcrypt hash | 1-1 User |
| `Session` | Bearer session | session ID, user/expiry indexes |
| `ChatRoom` | phòng public/private | owner FK, unique invite |
| `RoomMembership` | user trong room | composite PK `(roomId,userId)` |
| `ChatMessage` | message | `(roomId,sentAt,id)` index |
| `ChatMessageAttachment` | thứ tự attachment | `(messageId,attachmentOrder)` |
| `AttachmentAsset` | metadata file | UUID, path, size |
| `cloud_extensions.uploads` | upload ticket | scope, state, expiry, keys |

### 4.2. ID, timestamp và number safety

- ID nghiệp vụ là UUID string.
- Timestamp là `BIGINT` epoch milliseconds.
- Prisma có thể trả timestamp dạng JavaScript `BigInt`.
- `toSafeNumber()` chỉ chuyển khi nằm trong safe integer range.
- Không trả BigInt trực tiếp trong JSON.

Ký hiệu dùng trong tài liệu:

```text
U      user
S      session
R      room
M      membership
MSG    message
A      attachment asset
T      cloud upload ticket
```

### 4.3. Cloud ticket state

```text
ISSUED → READY → ATTACHED
   └──────────→ EXPIRED
```

Ticket có owner, room, namespace, staging key, object key, expected/actual size, ETag, media type, expiry và message đã attach. Mọi cloud query lọc theo `scope` để cô lập deployment/run.

---

## 5. HTTP lifecycle và error contract

### 5.1. Middleware order

`src/app.js`:

1. Tắt `x-powered-by`.
2. Gán `X-Request-Id`.
3. Kiểm origin exact.
4. CORS.
5. JSON parser 64 KiB cho request thường.
6. JSON parser 40 MiB cho `POST /api/chatrooms/:id/messages` để tương thích base64.
7. Health, Swagger và OpenAPI.
8. Asset/avatar/message/auth/user/room routers.
9. Static `public/`.
10. 404 và error middleware.

Combined mount cloud upload/asset routes trước core app.

### 5.2. Authentication middleware

- `authenticate`: bắt buộc Bearer session hợp lệ.
- `optionalAuthenticate`: không có token thì guest; token sai vẫn là 401, không hạ xuống guest.
- Service recheck session trong transaction sau khi chờ lock; middleware không phải nguồn authorization cuối cùng.

### 5.3. Error envelope

```json
{
  "error": {
    "code": "PERMISSION_DENIED",
    "message": "You do not have permission for this action."
  }
}
```

`AppError` có `code`, `message`, `status`. Error middleware map body quá lớn thành 413, JSON parse lỗi thành 400, lỗi không dự kiến thành 500 và không trả stack/SQL/path/credential.

### 5.4. Endpoint reference

#### Auth/user

| Method | Path | Auth | Ý nghĩa |
|---|---|---|---|
| POST | `/api/auth/register` | none | User + Credential |
| POST | `/api/auth/login` | none | tạo session |
| POST | `/api/auth/logout` | required | xóa session |
| GET | `/api/auth/me` | required | user hiện tại |
| PATCH | `/api/user/me` | required | sửa profile |
| GET | `/api/user/:id` | optional | xem profile |

#### Room/membership

| Method | Path | Ý nghĩa |
|---|---|---|
| POST | `/api/chatrooms` | tạo room |
| GET | `/api/chatrooms/listing` | public listing |
| GET | `/api/chatrooms/mine` | room đang tham gia |
| GET | `/api/chatrooms/:id/overview` | overview |
| GET | `/api/chatrooms/invite/:code` | preview invite |
| POST | `/api/chatrooms/:id/join` | join |
| POST | `/api/chatrooms/invite/:code/join` | join bằng invite |
| POST | `/api/chatrooms/:id/leave` | leave |
| PATCH | `/api/chatrooms/:id` | sửa name/motd |
| DELETE | `/api/chatrooms/:id` | xóa room |
| POST | `/api/chatrooms/:id/invite-code` | reset invite |
| GET | `/api/chatrooms/:id/members` | list member |
| POST | `/api/chatrooms/:id/members/:userId/:action` | moderation |
| PUT | `/api/chatrooms/:id/members/:userId/permissions` | permission bits |
| POST | `/api/chatrooms/:id/transfer-ownership` | chuyển owner |

#### Message/asset

| Method | Path | Ý nghĩa |
|---|---|---|
| GET | `/api/chatrooms/:roomId/history` | cursor history |
| GET | `/api/chatrooms/:roomId/search` | search content |
| POST | `/api/chatrooms/:roomId/messages` | gửi message |
| PATCH | `/api/chatrooms/:roomId/messages/:messageId` | sửa |
| DELETE | `/api/chatrooms/:roomId/messages/:messageId` | xóa |
| GET | `/api/assets/:assetId` | đọc/redirect asset |
| PUT/DELETE | `/api/user/me/avatar` | avatar user |
| PUT/DELETE | `/api/chatrooms/:id/avatar` | avatar room |

---

## 6. Authentication, session và presence

### 6.1. Register

`AuthService.register()` validate username/password/display name, normalize username lowercase, hash bcrypt cost 10, rồi tạo User và Credential trong một transaction. Unique conflict thành `USERNAME_TAKEN` 409. Hash không bao giờ nằm trong DTO.

### 6.2. Login

Login tìm User/Credential, compare bcrypt, tạo session UUID, đặt `expiresAt = now + 86400s` mặc định, khóa User và trong transaction tạo Session + cập nhật presence `ONLINE`.

### 6.3. Expiry/logout

`withLockedSession()`:

1. Khóa User.
2. Đọc lại Session trong transaction.
3. Nếu hết hạn: xóa session, đặt `OFFLINE` nếu không còn session active.
4. Sau commit gọi disconnect hook và publish `USER_UPDATED`.

Logout xóa đúng session, chỉ đặt offline khi đó là session cuối.

### 6.4. Presence

```text
ONLINE, OFFLINE, AWAY, BUSY
```

DTO ép presence thành `OFFLINE` khi user không còn session active, dù cột database có thể còn giá trị khác.

---

## 7. Room, membership và permission

### 7.1. Permission bitmask

| Bit | Hằng số | Ý nghĩa |
|---:|---|---|
| 1 | `SEND_MESSAGES` | gửi tin |
| 2 | `EDIT_MESSAGES` | sửa tin |
| 4 | `DELETE_MESSAGES` | xóa tin người khác |
| 8 | `KICK_MEMBERS` | kick |
| 16 | `BAN_MEMBERS` | ban/unban |
| 32 | `MANAGE_ROOM` | quản lý room |
| 64 | `MUTE_MEMBERS` | mute/unmute |
| 128 | `GRANT_PERMISSIONS` | cấp quyền |
| 255 | `ALL` | toàn bộ |
| 3 | `DEFAULT_MEMBER` | send + edit |

`can(bits, required)` là `(bits & required) === required`. Permission có thể cộng bằng OR.

### 7.2. Status

| Bit | Trạng thái | Tác động |
|---:|---|---|
| 0 | `NONE` | active |
| 1 | `MUTED` | không gửi tin |
| 2 | `BANNED` | không active, private read bị chặn |

Permission và status là hai trục riêng: có `SEND_MESSAGES` nhưng `MUTED` vẫn không gửi được.

### 7.3. Policy

`roomPolicy.js` tập trung:

- `requireActiveMember`: `isInRoom=true`, không banned.
- `requirePermission`: active + đủ bit.
- `requireOwner`: chỉ owner.
- `requireRoomRead`: public cho guest; private cần active member.
- `requireTarget`: không tự target, không target owner, non-owner không quản trị admin khác.
- `requireGrant`: non-owner không cấp bit vượt quá quyền của mình.

UI chỉ là hỗ trợ; backend luôn kiểm lại.

### 7.4. Invite và moderation

Public room không có invite code. Private code ASCII 4..32 ký tự `[A-Za-z0-9_-]`, unique ở DB. Preview không tự join. Moderation action là `kick`, `ban`, `unban`, `mute`, `unmute`.

Owner transfer yêu cầu owner hiện tại, target active member khác; target nhận `ALL`, owner cũ nhận `DEFAULT_MEMBER`, tất cả trong một transaction.

---

## 8. Transaction, lock và after-commit effect

### 8.1. Transaction retry

Retry tối đa 3 lần cho `P2034`, PostgreSQL `40001` và `40P01`. Hết retry thành `TRANSACTION_RETRY_EXHAUSTED` 503. Không retry validation/permission/storage/business conflict.

### 8.2. Lock order

`roomSupport.mutate()`:

1. Snapshot session.
2. Lock room.
3. Lock user.
4. Đọc lại session.
5. Recheck expiry và ownership.
6. Đọc membership.
7. Chạy callback nghiệp vụ.

Lock room trước giúp mutation cùng room có thứ tự ổn định.

### 8.3. Publish sau commit

Service callback trả `{value, events, cleanupDescriptor}`. Sau commit, `publishRoomEffects()` mới publish event và cleanup bytes. Publish/cleanup lỗi chỉ log; không biến kết quả DB đã commit thành rollback. Đây là after-commit effect, không phải durable outbox.

### 8.4. Invariant

- Permission kiểm tra trong transaction.
- Room lock trước mutation.
- Event chỉ sau commit.
- File I/O không được lặp nguy hiểm khi transaction retry.
- Cleanup dựa trên snapshot và reference.

---

## 9. Message lifecycle và baseline asset

### 9.1. Validation

- Content tối đa 4000 code points.
- Tối đa 5 attachment/message.
- Message phải có text hoặc attachment.
- Body không có unknown keys.
- Base64 canonical, sau decode tối đa 5 MiB.
- Filename không có path separator, NUL, CR/LF, tối đa 255 code points.

### 9.2. Gửi baseline

```mermaid
sequenceDiagram
    participant C as Client
    participant H as HTTP controller
    participant S as MessageService
    participant F as AssetService
    participant DB as PostgreSQL
    participant P as Publisher

    C->>H: POST /api/chatrooms/:roomId/messages
    H->>S: send(sessionId, roomId, input)
    S->>F: decode base64 + write temporary file
    S->>DB: lock + persist asset/message/attachments
    DB-->>S: commit
    S->>P: MESSAGE_CREATED after commit
    S-->>H: MessageDTO
    H-->>C: {data: MessageDTO}
```

`AssetService` ghi bytes vào `UPLOAD_ROOT` với mode `0600`, persist metadata trong DB và cố gắng discard file nếu transaction thất bại.

### 9.3. Message policy

Gửi message cần session hợp lệ, room tồn tại, active membership, `SEND_MESSAGES` và không `MUTED`. Edit/delete kiểm tra sender/permission. Asset cũ chỉ cleanup nếu không còn reference.

### 9.4. History/search

Cursor dựa trên `(sentAt,id)`, ordering `sentAt DESC, id DESC`; không dùng offset. UUID là tie-breaker khi timestamp trùng. Query search là substring case-insensitive. Repository đọc `limit + 1` để xác định `hasMore`.

---

## 10. Realtime protocol

### 10.1. Handshake

Client mở Socket.IO với `{auth:{sessionId}}`. Server authenticate, join `user:<id>` và `session:<id>`, emit `CONNECTED`, rồi arm expiry timer. Buffer tối đa 32 KiB.

### 10.2. Text command/ACK

```json
{"roomId":"uuid","content":"hello"}
```

ACK thành công:

```json
{"ok":true,"data":{"id":"..."}}
```

ACK lỗi:

```json
{"ok":false,"error":{"code":"...","message":"...","status":429}}
```

Có `uploadedFiles` trong Socket command → `USE_HTTP_FOR_ATTACHMENTS`. Attachment dùng HTTP.

### 10.3. Event và audience

Event nội bộ:

```js
{
  type: 'MESSAGE_CREATED',
  payload: { /* public DTO */ },
  audience: { kind: 'room', roomId, extraUserIds: [] }
}
```

Audience gồm `users`, `room`, `userPeers`. Dispatcher tự resolve recipient từ DB, lọc active/non-banned và kiểm expiry persisted trước khi emit.

### 10.4. Reconnect

Connection state recovery bị tắt. Socket không replay command. REST là nguồn resync; frontend tải lại room/history, dedupe theo UUID và không tự gửi lại command có ACK không xác định.

```mermaid
sequenceDiagram
    participant S as Service
    participant DB as PostgreSQL
    participant D as Dispatcher
    participant IO as Socket.IO
    participant C as Client

    S->>DB: mutate + commit
    S->>D: publish(type, payload, audience)
    D->>DB: resolve recipients + session expiry
    D->>IO: emit realtime:event
    IO-->>C: {type, payload}
```

---

## 11. Core asset và avatar

### 11.1. Local AssetService

AssetService decode base64 canonical, giới hạn 5 MiB, sniff magic bytes + extension, ghi UUID.extension, persist metadata và trả `/api/assets/<uuid>`. Media type hỗ trợ PNG, JPEG, GIF, WebP, WAV, MP3, OGG/Opus, WebM, MP4/M4A/MOV; không khớp thì `application/octet-stream`.

### 11.2. Avatar

Avatar nhận multipart hoặc raw body có `X-File-Name`, tối đa 5 MiB. User avatar yêu cầu session; room avatar yêu cầu `MANAGE_ROOM`. Cleanup physical file chạy sau commit.

### 11.3. Asset URL

DTO chỉ chứa URL capability `/api/assets/<uuid>`, không trả filesystem path.

---

## 12. Rate Limiting trong combined

### 12.1. Token Bucket

Token Bucket có:

- `ratePerSecond`: tốc độ nạp token.
- `burst`: sức chứa.
- Mỗi operation tiêu `cost=1`.
- Đủ token → cho phép và trừ.
- Thiếu token → từ chối và trả retry-after.

### 12.2. Policy

| Kind | Scope | Rate | Burst |
|---|---|---:|---:|
| `message` | user | 5/s | 10 |
| `message` | room | 80/s | 160 |
| `upload-ticket` | user | 2 batch/s | 4 |

User quota message dùng chung cho HTTP, Socket.IO và nhiều session. Upload-ticket quota chỉ giới hạn việc xin ticket.

### 12.3. Atomic all-or-none

Lua script dùng Redis `TIME`, đọc tất cả bucket, kiểm tra đủ token rồi mới trừ token cho toàn bộ bucket. Nếu user đủ nhưng room thiếu thì không bucket nào bị trừ dở dang. Key khái niệm:

```text
cloud:<scope>:quota:message:user:<userId>
cloud:<scope>:quota:message:room:<roomId>
cloud:<scope>:quota:upload-ticket:user:<userId>
```

### 12.4. Fail-closed

- Vượt quota → `429 RATE_LIMITED`.
- Redis timeout/lỗi/response sai → `503 RATE_LIMIT_UNAVAILABLE`.
- Không retry Redis quota để tránh double-consume.
- Request bị từ chối không ghi DB và không phát event.

### 12.5. Message path

```mermaid
sequenceDiagram
    participant C as HTTP/Socket client
    participant RL as RateLimitedMessageService
    participant A as AuthService
    participant Q as Redis Token Bucket
    participant V as ValetMessageService
    participant DB as PostgreSQL

    C->>RL: send(session, room, input)
    RL->>A: authenticate
    RL->>Q: consume(user + room)
    alt allowed
        Q-->>RL: allowed
        RL->>V: delegate
        V->>DB: core transaction
        V-->>C: MessageDTO
    else quota exceeded
        Q-->>RL: denied
        RL-->>C: 429 RATE_LIMITED
    else Redis failure
        Q-->>RL: timeout/error
        RL-->>C: 503 RATE_LIMIT_UNAVAILABLE
    end
```

Rate limit bọc send; history/search/edit/delete delegate core.

---

## 13. Valet Key và object storage

### 13.1. Control plane và data plane

- Control plane: ticket, auth, quota, policy, complete, attach.
- Data plane: bytes file từ browser tới MinIO/S3.

Valet Key là capability URL/policy có scope và expiry; Node.js không proxy file message.

### 13.2. Issue ticket

`POST /api/cloud/uploads`:

1. Auth Bearer.
2. JSON body tối đa 64 KiB.
3. Batch 1..5 file.
4. Filename hợp lệ, tối đa 255 code points.
5. Size 1..5 MiB/file.
6. Consume upload-ticket quota.
7. Tạo ticket `ISSUED`, expiry 15 phút.
8. Tạo presigned multipart POST policy sống 120 giây.
9. Lưu ticket DB.
10. Trả `uploadId`, `fields`, `url`, `expiresAt`, `ticketExpiresAt`.

Policy ràng buộc exact object key và exact content length. Browser gửi các form fields và file ở cuối.

### 13.3. Upload trực tiếp

```mermaid
sequenceDiagram
    participant B as Browser
    participant N as Node.js
    participant R as Redis
    participant DB as PostgreSQL
    participant S as MinIO/S3

    B->>N: POST /api/cloud/uploads metadata
    N->>R: consume upload-ticket quota
    N->>DB: validate session/room/member
    N-->>B: ticket + presigned multipart POST
    B->>S: multipart POST file bytes
    S-->>B: response
```

### 13.4. Complete ticket

`POST /api/cloud/uploads/:uploadId/complete`:

1. Xác thực owner.
2. `FOR UPDATE NOWAIT` ticket.
3. Recheck session, room, membership, mute và expiry.
4. `READY`/`ATTACHED` → trả cùng `valet:<uuid>`; thao tác idempotent.
5. `ISSUED` → HEAD staging, so size, conditional `CopyObject` bằng ETag, HEAD object đích, đọc tối đa 512 byte prefix, mark READY.
6. Lock conflict → `409 UPLOAD_BUSY`.
7. Thiếu object → `409 UPLOAD_MISSING`.
8. Storage lỗi → `503 STORAGE_UNAVAILABLE`.

```mermaid
stateDiagram-v2
    [*] --> ISSUED: issue
    ISSUED --> READY: direct POST + complete
    ISSUED --> EXPIRED: expires/GC
    READY --> ATTACHED: message transaction
    READY --> READY: repeat complete
    ATTACHED --> ATTACHED: repeat complete
```

### 13.5. Attach vào message

Client gửi:

```json
{
  "content": "ảnh đây",
  "uploadedFiles": [{"attachment":"valet:<uuid>","fileName":"photo.png"}]
}
```

`ValetMessageService` chỉ nhận toàn bộ refs là Valet, reject mixed base64/Valet, validate UUID/name/duplicate, lock tickets theo thứ tự UUID, kiểm scope/owner/room/READY/expiry, rồi trong cùng transaction:

1. Tạo cloud `AttachmentAsset`.
2. Tạo message và attachment rows.
3. Đổi ticket thành `ATTACHED`.
4. Commit.
5. Publish `MESSAGE_CREATED`.

Không có Valet ref → delegate base64 core flow.

### 13.6. Download/private bucket

Bucket private. Cloud asset GET tạo signed GET URL tối đa 60 giây, redirect 302, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. HEAD trả metadata. Browser dùng public endpoint; Node dùng internal endpoint.

### 13.7. Garbage collection

GC duyệt `scopes/<scope>/staging/` và `scopes/<scope>/objects/`, mặc định grace 5 phút và dry-run. Nó lock/re-read ticket, bảo vệ ticket còn hạn, kiểm DB references và chỉ xóa deterministic key không còn dùng. GC được gọi bởi CLI/cron, không tự mở timer trong app.

---

## 14. Frontend architecture

| Module | Trách nhiệm |
|---|---|
| `app.js` | bootstrap UI, command dispatch, load room |
| `api.js` | REST fetch, Bearer, ApiError |
| `session.js` | sessionStorage |
| `state.js` | room/message/member/draft/reconnect state |
| `realtime.js` | Socket.IO connect, ACK, disconnect |
| `uploads.js` | file validation, base64, recording |
| `render.js` | DOM rendering/safe text |
| cloud `uploads.js` | issue/direct POST/complete Valet |

`session.js` chỉ khôi phục session ID string và expiry safe integer. `api.js` tự thêm Authorization, dùng `cache:no-store`, map HTTP error và phát `messenger:session-ended` khi session invalid.

`state.generation`, `listGeneration`, `identityGeneration` bỏ response cũ sau khi đổi room/session. Socket timeout không tự gửi lại message; frontend giữ draft và yêu cầu kiểm tra lịch sử.

Combined uploader:

1. Issue ticket.
2. `fetch(ticket.url, {method:'POST', body: FormData})` trực tiếp storage.
3. Complete.
4. Gửi các `valet:<id>` refs qua HTTP message.

Upload hủy khi pagehide, session ended, room/session generation đổi hoặc quá deadline 30 giây.

---

## 15. Testing, validation và artifact

### 15.1. Test layers

| Layer | Nội dung |
|---|---|
| Unit | validation, DTO, policy, quota, storage key, service |
| Integration | PostgreSQL transaction, Redis, MinIO/S3, upload lifecycle |
| Chromium | direct upload, CORS, preview, recording, draft, reconnect |
| Smoke | health/auth/room/upload/complete/send/download/cleanup |
| Comparison harness | schedule, evidence, report, sanitation |

### 15.2. Cloud validation

Theo `extensions/cloud/VALIDATION.md`:

- Extension unit/HTTP: 55 pass.
- Integration với PostgreSQL, Redis, MinIO thật: 23 pass.
- Chromium: 6 pass.
- Baseline regression: 174 unit, 241 integration, 6 Chromium.

Các test bao phủ direct upload 1/5 MiB, batch 5 file, SHA-256 tải lại, CORS, expiry, private download, draft khi 429, reconnect, edit/delete và cleanup. Đây là số test chức năng, không phải throughput/p95/bandwidth benchmark.

### 15.3. Comparison harness

`load/comparison` định nghĩa profile `chat-upload-spam-short`: 50 active users, 5 rooms, normal/uploader/spammer, các phase normal/upload/stress/recovery và thứ tự `baseline → combined → combined → baseline`. Public evidence gồm attempts, deliveries, upload stages, workflows, worker metrics và phase times. Thiếu runtime/evidence không được biến thành benchmark thành công.

### 15.4. Model artifact

`artifact/kaggle-model-comparison/` chứa `metrics.csv`, `summary.json`, `training_history.csv`, `report.md` và `manifest.json`. Đây là artifact metric model theo seed, không phải runtime evidence trực tiếp của Rate Limiting/Valet Key. Khi sử dụng phải giữ đúng đơn vị, protocol và tên variant.

---

## 16. Invariants và checklist

### 16.1. Security

- Không trả password hash, session token, storage credential hoặc signed URL trong public evidence.
- Private room cần active membership.
- Banned member không active.
- Owner không bị target moderation.
- Permission chỉ trong 0..255.
- Filename không thoát storage namespace.
- Object key chứa scope và UUID đã validate.
- Bucket private, signed URL ngắn hạn.

### 16.2. Consistency

- Event chỉ sau DB commit.
- 429 không tạo message/attachment.
- Redis failure fail-closed 503.
- Complete READY/ATTACHED trả cùng reference.
- Valet attach + ticket state là một transaction.
- Mixed base64/Valet bị reject.
- Ticket chỉ attach đúng owner/room/scope.
- Cleanup không xóa asset còn reference.

### 16.3. Cách trace request

1. Tìm route.
2. Xem auth middleware.
3. Mở controller.
4. Đọc validator.
5. Xác định transaction/lock boundary.
6. Đọc policy được gọi.
7. Theo repository/Prisma.
8. Xem event/cleanup sau commit.
9. Kiểm DTO output.
10. Kiểm frontend retry/draft/reconnect.

### 16.4. Trace text message combined

```text
POST /api/chatrooms/:roomId/messages
  → authenticate
  → MessageController.send
  → RateLimitedMessageService.send
  → RedisTokenBucket.consume(user + room)
  → ValetMessageService.send
  → MessageService.send
  → roomSupport.mutate(room lock → user/session recheck → membership)
  → MessageRepository.create
  → PostgreSQL commit
  → RealtimeDispatcher.publish(MESSAGE_CREATED)
  → {data: MessageDTO}
```

### 16.5. Trace file message Valet

```text
POST /api/cloud/uploads
  → auth
  → UploadService.issue
  → upload-ticket quota
  → presigned multipart POST
  → browser POST bytes trực tiếp MinIO/S3
  → POST /api/cloud/uploads/:id/complete
  → ticket FOR UPDATE NOWAIT
  → HEAD + ETag conditional copy + prefix sniff
  → READY
  → POST message với valet:<uuid>
  → ValetMessageService transaction
  → Asset + Message + Attachment + ATTACHED
  → MESSAGE_CREATED sau commit
```

---

## 17. Thuật ngữ và ký hiệu

| Thuật ngữ | Nghĩa trong codebase |
|---|---|
| Actor | user thực hiện request |
| Active membership | `isInRoom=true`, không banned |
| Bearer session | session ID trong Authorization hoặc Socket handshake |
| DTO | object whitelist trả cho client |
| Repository | lớp query/persist |
| Service | lớp nghiệp vụ/policy/transaction |
| Controller | adapter HTTP |
| Publisher | adapter phát domain/realtime event |
| Audience | quy tắc chọn recipient |
| After-commit effect | publish/cleanup sau transaction commit |
| Control plane | ticket, auth, quota, complete, attach |
| Data plane | bytes file tới storage |
| Valet Key | capability upload có scope/expiry |
| Presigned POST | multipart policy đã ký |
| Upload ticket | row theo dõi quyền và lifecycle upload |
| Staging object | object tạm |
| Conditional copy | copy chỉ khi ETag nguồn còn đúng |
| Token Bucket | thuật toán rate + burst |
| Fail-closed | dependency quota lỗi thì từ chối |
| Idempotent | gọi lại cho cùng kết quả |
| Scope | namespace quota/storage |
| Cursor pagination | phân trang theo `(sentAt,id)` |
| Resync | tải lại state qua REST |
| Compensation | dọn file tạm khi DB fail |
| GC | garbage collection object không còn reference |
| No-op publisher | publisher không phát realtime thật |

Ký hiệu thường gặp:

```text
UUID          định danh public dạng UUID
BIGINT ms     epoch milliseconds trong DB
P             ROOM_PERMISSIONS
S             MEMBER_STATUS
T             upload ticket
READY         object đã complete, có thể attach
ATTACHED      ticket đã gắn message
429           quota exceeded
503           dependency unavailable/retry exhausted
302           redirect tới signed download URL
```

---

## 18. Những điều codebase hiện tại không làm

Danh sách này là ranh giới kiến trúc, không phải danh sách tính năng dự kiến. Khi code, chỉ coi một thành phần là có thật nếu nó tồn tại trong các module đã được mô tả ở các chương trước.

1. Không có BullMQ hoặc queue ghi message.
2. Không có Circuit Breaker implementation.
3. Combined vẫn ghi message đồng bộ vào PostgreSQL.
4. Realtime chưa phải distributed durable event bus.
5. Socket.IO không có durable replay/exactly-once.
6. Redis quota hiện hỗ trợ single Redis instance.
7. Valet Key áp dụng cho message attachment; avatar vẫn local flow.
8. Số test chức năng không chứng minh throughput/p95.
9. Historical load artifact không tự chứng minh tác động của combined.
10. Không tuyên bố bandwidth saving hoặc performance gain nếu chưa có baseline/combined cùng workload, topology và protocol.

---

## 19. Quy trình sửa code an toàn

Trước khi thay đổi behavior:

1. Xác định variant bị ảnh hưởng.
2. Kiểm tra contract HTTP/Socket/DTO.
3. Giữ validation strict và reject unknown keys.
4. Giữ lock order của room và ticket.
5. Không đưa non-idempotent file/network I/O vào vùng retry.
6. Nếu thêm event, thêm constant/audience dùng chung.
7. Nếu thêm cloud resource, cập nhật close/shutdown/scope isolation.
8. Nếu đổi upload, kiểm size, expiry, ETag, sniff, private download và GC.
9. Nếu đổi realtime, kiểm handshake expiry, disconnect và REST resync.
10. Chạy test phù hợp và kiểm lại error envelope/public artifact.

Một thay đổi hoàn chỉnh phải trả lời được:

- Request đi qua những lớp nào?
- State nào được ghi trong transaction nào?
- Ai được phép nhận event hoặc đọc object?
- Dependency lỗi giữa chừng thì trả gì và state còn nhất quán không?
