# Bảng tra cứu tích lũy và quy tắc refactor

**Trạng thái:** đã nghiệm thu giai đoạn 1–3 ngày 2026-12-06; mã giai đoạn 4 sẵn sàng bàn giao, chờ kiểm chứng tải Kaggle. Theo yêu cầu hiện hành, ưu tiên commit/push và chạy Kaggle; không chờ đủ ma trận local. Các mục trong bảng ghi quyết định thiết kế, không xác nhận tính năng hoặc kiểm thử đã hoàn thành.

## 1. Mục đích và cách đọc

Bảng này là nơi tra cứu tên chuẩn và hợp đồng của base Messenger. Bảng phát triển theo tiến độ: khi bắt đầu một giai đoạn, bổ sung những mục cần dùng của giai đoạn đó **trước khi viết mã**. Không điền sẵn toàn bộ tên module, DTO, API hoặc sự kiện của các giai đoạn chưa bắt đầu.

Bảng hiện đăng ký quyết định chung và hợp đồng cần dùng của giai đoạn 1–4. Các quyết định nghiệp vụ/API đã ghi trong tài liệu giai đoạn vẫn là đầu vào thiết kế cần tuân theo; chưa có hàng tra cứu không có nghĩa được tự đổi yêu cầu đó. Việc mở giai đoạn là rà soát, bổ sung và chuẩn hóa bảng từ tài liệu đã có, không thiết kế lại từ đầu.

Mục tiêu là thống nhất tên, hợp đồng và hành vi qua các lần triển khai. Không yêu cầu mỗi lần sinh cùng văn bản mã. UUID/session token trong ứng dụng vẫn cần nguồn ngẫu nhiên phù hợp, thời gian thực vẫn được lấy đúng chức năng; chỉ fixture, clock và thứ tự kiểm thử cần kiểm soát để tái lập kết quả.

Tài liệu này không phải giai đoạn thứ năm. [AGENTS.md](../../AGENTS.md) quy định cách agent sử dụng bảng và các quy tắc bên dưới.

## 2. Tiến độ và phạm vi bổ sung

Tiến độ triển khai được theo dõi riêng với việc đăng ký thuật ngữ. Chỉ đổi trạng thái khi thực sự bắt đầu hoặc nghiệm thu giai đoạn; cập nhật tài liệu không tự động thay trạng thái.

| Giai đoạn | Trạng thái triển khai | Nội dung phải đăng ký khi bắt đầu | Bằng chứng khi kết thúc |
| --- | --- | --- | --- |
| [GĐ1 — Nền tảng/database/xác thực](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) | `HOAN_THANH` | Mapping tám bảng và model/field; module auth/profile/nền tảng; DTO/mã lỗi; cấu hình, script và hợp đồng dùng chung | [128 test, migration/seed/diff và Docker smoke](01_NEN_TANG_DATABASE_VA_XAC_THUC.md#ket-qua-giai-doan-1); giới hạn audit ghi rõ trong báo cáo |
| [GĐ2 — Phòng/thành viên/quyền](02_PHONG_CHAT_VA_PHAN_QUYEN.md) | `HOAN_THANH` | Module, DTO/API phòng và membership; quyền/trạng thái; invite; lỗi, sự kiện và audience phòng/thành viên | [258 test tổng, PostgreSQL concurrency và Docker smoke](02_PHONG_CHAT_VA_PHAN_QUYEN.md#ket-qua-giai-doan-2) |
| [GĐ3 — Tin nhắn/file/realtime/UI](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md) | `HOAN_THANH` | Module/DTO/API tin nhắn; cursor, file/avatar và giới hạn; socket command/event/control; tên module UI chính | [412 test, 6 Chromium scenarios, Docker smoke](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md#ket-qua-giai-doan-3) |
| [GĐ4 — Kiểm thử tải/bàn giao](04_KIEM_THU_TAI_VA_BAN_GIAO.md) | `DANG_THUC_HIEN` | Scenario/fixture Locust, CLI/script, metric, artifact và trạng thái báo cáo | [448 test Node.js, 6 Chromium, 24 Python và 3 smoke đạt](04_KIEM_THU_TAI_VA_BAN_GIAO.md#ket-qua-giai-doan-4); local baseline dừng theo yêu cầu, chờ Kaggle |

Trạng thái triển khai sử dụng `CHUA_BAT_DAU`, `DANG_THUC_HIEN`, `HOAN_THANH`. Chỉ đánh dấu `HOAN_THANH` khi đạt tiêu chí nghiệm thu của giai đoạn và dẫn tới kết quả kiểm chứng thực tế. Khi có trở ngại, ghi nội dung và phần chưa kiểm chứng trong bằng chứng; không chuyển thành hoàn thành vì đã viết đủ tài liệu.

<a id="bang-tra-cuu"></a>

## 3. Bảng tra cứu hiện hành

### 3.1. Quy ước đăng ký

- Một mục có ID ổn định `TERM-001`, `TERM-002`, tăng dần. Luôn lấy số lớn nhất đã đăng ký cộng một khi thêm, kể cả mục ngừng dùng; không dựa vào số hàng còn hoạt động.
- Cột giai đoạn là thời điểm đăng ký lần đầu: `Chung`, `GĐ1`, `GĐ2`, `GĐ3`, `GĐ4`. Giai đoạn sau dùng lại mục cũ, không tạo bản sao để đánh dấu đã đọc.
- Mỗi hàng ghi từ khóa tiếng Việt/thuật ngữ kỹ thuật, tên chuẩn hoặc giá trị chính xác, tầng sử dụng/mapping và nguồn quyết định. Khi có alias legacy, ghi ngoại lệ ngay trong ý nghĩa/mapping.
- Với identifier kỹ thuật, phân biệt rõ tên model, field JavaScript, trường DTO, tên bảng/cột SQL, event và config. Một khái niệm có mapping khác tên giữa các tầng là hợp lệ; không dùng nhiều tên tùy ý trong cùng tầng.
- Khi chốt một DTO/event/API, ghi hoặc dẫn tới shape chính xác, kiểu dữ liệu, nullable/default, status và điều kiện dùng; tên một mình chưa đủ làm hợp đồng.
- Chỉ đăng ký tên và hợp đồng quan trọng: module chính, model/schema, DTO/API/event/error, constants, cấu hình và scripts. Không bắt đăng ký mọi biến cục bộ, helper private hoặc toàn bộ chữ ký phương thức.
- Đổi tên giữ nguyên ID và cập nhật lịch sử. Mục ngừng dùng giữ hàng với nhãn `NGUNG_DUNG` và mục thay thế nếu có; không xóa hoặc tái sử dụng ID.

### 3.2. Các mục đã đăng ký

| ID | Giai đoạn bổ sung | Từ khóa/khái niệm | Tên chuẩn hoặc quyết định | Ý nghĩa/mapping | Nguồn quyết định |
| --- | --- | --- | --- | --- | --- |
| `TERM-001` | Chung | Backend, runtime, module system | Node.js 24.23.0, JavaScript CommonJS, Express 5.2.1 | Backend giữ Node.js; module trình duyệt theo TERM-005. Runtime `.nvmrc`; dependency chính pin exact và `package-lock.json` ở GĐ1 | [GĐ1, mục 4](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) |
| `TERM-002` | Chung | Database, ORM | PostgreSQL 16, Prisma 7.10.1 | Database mới theo mô hình `ktpm-chatroom`; mapping đủ tám bảng đăng ký khi mở GĐ1 | [GĐ1, mục 5–6](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) |
| `TERM-003` | Chung | Realtime, giao tiếp trực tiếp | Socket.IO | Chốt transport này cho base Node.js; tên command/event/payload được bổ sung theo GĐ2–3 | [GĐ3, mục 6](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md) |
| `TERM-004` | Chung | Xác thực, phiên đăng nhập | Session PostgreSQL, hạn 24 giờ | Thu hồi đúng phiên; không giữ JWT làm xác thực của base mới. Token/DTO/config được đăng ký khi mở GĐ1 | [GĐ1, mục 8](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) |
| `TERM-005` | Chung | Frontend, giao diện web | HTML/CSS/JavaScript modules | JavaScript ES modules ở trình duyệt, không tự chuyển sang React hoặc framework khác | [GĐ3, mục 7](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md) |
| `TERM-006` | Chung | Discord, phòng chat | Phong cách và bố cục Discord; nghiệp vụ phòng chat tham chiếu | Không thêm mô hình server/channel hay cuộc gọi; ghi âm gửi như attachment đã có trong tham chiếu thuộc GĐ3 | [GĐ3, mục 7](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md) |
| `TERM-007` | Chung | Tệp, lưu trữ, URL | Filesystem cục bộ; URL tải file công khai | Giữ cách tải theo URL của tham chiếu, kể cả attachment phòng private; metadata và đường dẫn không đồng nghĩa nhau | [GĐ3, mục 5](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md) |
| `TERM-008` | Chung | Mã nguồn tham chiếu | `ktpm-chatroom` | Giữ nguyên, tiếp tục Git ignore; đọc implementation làm căn cứ, không sao chép ngôn ngữ Java sang backend | [GĐ1, mục 1–2](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) |
| `TERM-009` | Chung | Kiểm thử tải, baseline | Locust, 50/100 user; ưu tiên Kaggle, local đầy đủ tùy chọn | Ba smoke local đã hậu kiểm; theo yêu cầu hiện hành dừng ma trận local để commit/push rồi chạy Kaggle. Chưa có baseline đầy đủ hoặc SLO; giữ từng lượt DONE/FAILED/NOT RUN | User hiện hành; [GĐ4, mục 5–11](04_KIEM_THU_TAI_VA_BAN_GIAO.md) |
| `TERM-010` | Chung | Dữ liệu và API cũ | Không yêu cầu chuyển dữ liệu hoặc tương thích API cũ | Được xây lại trên PostgreSQL mới; không cần alias runtime cho ChatBox/JWT/API cũ | [GĐ1, mục 1 và 6](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) |
| `TERM-011` | Chung | Base và cải tiến tương lai | Một tiến trình Node.js, PostgreSQL, filesystem | Redis, queue, CQRS, object storage, microservices và durable event replay chưa thuộc đợt refactor | [GĐ1, mục 1](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) |
| `TERM-012` | Chung | Lộ trình, giai đoạn | Bốn giai đoạn; bảng tra cứu tích lũy | Bắt đầu giai đoạn mới thì bổ sung bảng này, giữ các mục đã chốt; tài liệu 00 là tài liệu dùng chung | Quy trình trong tài liệu này và [lộ trình GĐ1](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) |

### 3.3. Hợp đồng giai đoạn 1

Các mapping cột, khóa, nullable, default, FK, check và index chi tiết giữ đúng [GĐ1 mục 5](01_NEN_TANG_DATABASE_VA_XAC_THUC.md). Tên dưới đây là hợp đồng triển khai hiện hành; không bổ sung API nghiệp vụ phòng/tin nhắn trong giai đoạn này.

| ID | Giai đoạn bổ sung | Từ khóa/khái niệm | Tên chuẩn hoặc quyết định | Ý nghĩa/mapping | Nguồn quyết định |
| --- | --- | --- | --- | --- | --- |
| `TERM-013` | GĐ1 | User, tài khoản | `User` → `users` | `id→uuid`, `username`, `displayName→display_name`, `avatarPath→avatar_path`, `presence`, `statusText→status_text`; UUID sinh ở ứng dụng | GĐ1 mục 5 |
| `TERM-014` | GĐ1 | Credential | `UserCredential` → `user_credentials` | `userId→user_uuid` PK/FK, `passwordHash→password_hash`; bcryptjs cost 10, không xuất DTO | GĐ1 mục 5, 8 |
| `TERM-015` | GĐ1 | Session | `Session` → `sessions` | `id→session_id`, `userId→user_uuid`, `createdAt→created_at`, `expiresAt→expires_at`; ID opaque UUID v4; thời gian BigInt epoch ms | GĐ1 mục 5, 8 |
| `TERM-016` | GĐ1 | Room, schema | `ChatRoom` → `chat_rooms` | `id→uuid`, `ownerId→owner_uuid`, `name`, `motd`, `avatarPath→avatar_path`, `createdAt→created_at`, `isPublic→is_public`, `inviteCode→invite_code`; chỉ tạo schema | GĐ1 mục 5 |
| `TERM-017` | GĐ1 | Membership, schema | `RoomMembership` → `room_memberships` | PK `(roomId→room_uuid,userId→user_uuid)`; `joinedAt→joined_at`, `permissionBits→permission_bits`, `statusBits→status_bits`, `isInRoom→is_in_room`; chỉ tạo schema | GĐ1 mục 5 |
| `TERM-018` | GĐ1 | Message, schema | `ChatMessage` → `chat_messages` | `id→chat_message_uuid`, `sentAt→sent_timestamp`, `senderId→sender_uuid`, `roomId→chat_room_uuid`, `content`; chỉ tạo schema | GĐ1 mục 5 |
| `TERM-019` | GĐ1 | Attachment list, schema | `ChatMessageAttachment` → `chat_message_attachments` | PK `(messageId→chat_message_uuid,attachmentOrder→attachment_order)`, `attachmentUrl→attachment_url`; không FK tới asset | GĐ1 mục 5 |
| `TERM-020` | GĐ1 | Asset, schema | `AttachmentAsset` → `attachment_assets` | `id→uuid`, `filePath→file_path`, `originalName→original_name`, `size` BigInt; chỉ tạo schema | GĐ1 mục 5 |
| `TERM-021` | GĐ1 | Composition, config, database | `createApp`, `createDependencies`, `startServer`, `loadConfig`, `createDatabase` | startServer nhận host tùy chọn (mặc định Node listen), Kaggle truyền 127.0.0.1; App nhận dependency, không tự tạo pool/mở cổng; `createDatabase({databaseUrl})` trả `{prisma,close}` đóng cả client/pool; config trả `nodeEnv,port,databaseUrl,sessionTtlSeconds,uploadRoot,corsOrigins` | GĐ1 mục 4 |
| `TERM-022` | GĐ1 | Service/repository | `AuthService`, `UserService`, `UserRepository`, `SessionRepository` | Service nhận dependency object, repository nhận Prisma và transaction client tùy chọn; auth: `register/login/authenticate/logout/getMe`, user: `getById/updateMe`; authenticate trả `{sessionId,userId,expiresAt}` | GĐ1 mục 4, 8 |
| `TERM-023` | GĐ1 | Transaction | `createTransactionRunner` | Nhận Prisma, trả hàm chạy callback với transaction client; retry tối đa 3 lần tổng cho `40001/40P01/P2034`, khóa user/room bằng query có tham số trong repository; ID/time tạo ngoài callback | GĐ1 mục 9 |
| `TERM-024` | GĐ1 | DTO/envelope | `UserDTO`, `toUserDTO`, `toSafeNumber` | UserDTO `{id,username,displayName,avatarUrl,presence,statusText}`; effective OFFLINE khi không có session hợp lệ; chỉ URL asset hợp lệ được xuất từ avatarPath, không lộ đường dẫn; thành công `{data}`, lỗi `{error:{code,message}}`; health text OK | GĐ1 mục 7–8 |
| `TERM-025` | GĐ1 | Auth HTTP API | `/api/auth/register`, `/login`, `/logout`, `/me` | POST register→201 UserDTO; POST login→200 `{sessionId,expiresAt,user}`; POST logout Bearer→200 `{}`; GET me Bearer→200 UserDTO; input đúng GĐ1 mục 8, từ chối trường dư | GĐ1 mục 8 |
| `TERM-026` | GĐ1 | User/health HTTP API | `GET /api/user/:id`, `PATCH /api/user/me`, `GET /api/health` | GET user auth tùy chọn; PATCH bắt buộc auth, ít nhất một trường displayName/presence/statusText; statusText nhận string hoặc null để xóa; health không kiểm DB; OpenAPI JSON `/api-docs.json`, UI `/api-docs` | GĐ1 mục 7–8 |
| `TERM-027` | GĐ1 | Validation/constants | `PRESENCE`, `SESSION_TTL_SECONDS`, `BCRYPT_COST` | Presence ONLINE/OFFLINE/AWAY/BUSY; TTL mặc định 86400, cấu hình 1..31536000 giây; cost 10; username raw tối đa 32 code point rồi trim/lowercase regex 3..32; displayName raw tối đa 64 rồi trim, status raw tối đa 128 rồi trim/null; password >=6 code point và <=72 UTF-8 byte, không trim; text lưu PostgreSQL từ chối U+0000/UTF-16 không hợp lệ, password từ chối UTF-16 không hợp lệ để tránh thay ký tự khi encode UTF-8 | GĐ1 mục 7–8 |
| `TERM-028` | GĐ1 | Domain error | `AppError` | `AppError(code,message,status)`; mã ổn định `VALIDATION_ERROR`, `INVALID_CREDENTIALS` (401), `USERNAME_TAKEN` (409), `SESSION_REQUIRED/INVALID/EXPIRED` (401), `USER_NOT_FOUND/NOT_FOUND` (404), `PAYLOAD_TOO_LARGE` (413), `TRANSACTION_RETRY_EXHAUSTED` (503), `INTERNAL_ERROR` (500), `ORIGIN_NOT_ALLOWED` (403); không trả lỗi DB/raw stack | GĐ1 mục 7–8 |
| `TERM-029` | GĐ1 | Environment | `NODE_ENV`, `PORT`, `DATABASE_URL`, `SESSION_TTL_SECONDS`, `UPLOAD_ROOT`, `CORS_ORIGINS`; Compose: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | Theo GĐ1 mục 4; URL PostgreSQL bắt buộc; `.env` chỉ load tại entry/CLI; CORS_ORIGINS CSV exact http(s) origins, mặc định cùng origin; không fallback database hoặc secret. Compose: DB mặc định messenger_dev, user messenger, password bắt buộc; DATABASE_URL phải chỉ đúng host/DB môi trường đang chạy | GĐ1 mục 4 |
| `TERM-030` | GĐ1 | Scripts/test environment | `db:generate`, `db:migrate`, `db:deploy`, `seed`, `test:unit`, `test:integration`, `test`, `start`, `dev` | Prisma generate/migrate dev/migrate deploy; seed development idempotent; Jest unit + Supertest PostgreSQL integration. `TEST_DATABASE_URL` bắt buộc database tên kết thúc `_test`, `TEST_UPLOAD_ROOT` thư mục test riêng; `SEED_DATABASE_URL` bắt buộc database development tên kết thúc `_dev`, seed từ chối production. Không fallback .env để reset test/seed | GĐ1 mục 6, 11; RULE-005 |
| `TERM-031` | GĐ1 | Session hook, publisher | `disconnectSession(sessionId, reason)`, `publisher.publish(record)` | Inject hook no-op ở GĐ1, reason `expired` hoặc `logged_out`; lỗi hook sau commit được log an toàn, không trả thất bại giả rollback. Publisher nhận `{type,payload,audience}`; GĐ3 nối USER_UPDATED sau commit login/logout/profile/avatar/expiry và dispatcher thực tế | GĐ1 mục 8–9 và 12 |

### 3.4. Hợp đồng giai đoạn 2

Dùng lại mapping TERM-016–017, session/transaction/DTO của TERM-021–031. Chi tiết hành vi và API giữ đúng [GĐ2 mục 4–8](02_PHONG_CHAT_VA_PHAN_QUYEN.md). GĐ3 dùng lại các hợp đồng này khi nối realtime, message/file/UI.

| ID | Giai đoạn bổ sung | Từ khóa/khái niệm | Tên chuẩn hoặc quyết định | Ý nghĩa/mapping | Nguồn quyết định |
| --- | --- | --- | --- | --- | --- |
| `TERM-032` | GĐ2 | Quyền bitmask | `ROOM_PERMISSIONS`, `can` | SEND_MESSAGES=1, EDIT_MESSAGES=2, DELETE_MESSAGES=4, KICK_MEMBERS=8, BAN_MEMBERS=16, MANAGE_ROOM=32, MUTE_MEMBERS=64, GRANT_PERMISSIONS=128, ALL=255, DEFAULT_MEMBER=3; can(bits,required) kiểm đủ bit | GĐ2 mục 6.1 |
| `TERM-033` | GĐ2 | Trạng thái/action | `MEMBER_STATUS`, `MODERATION_ACTIONS` | NONE=0, MUTED=1, BANNED=2; action kick/ban/unban/mute/unmute; inactive không được cấp quyền, banned luôn inactive | GĐ2 mục 6.2–6.4 |
| `TERM-034` | GĐ2 | Policy dùng lại | `roomPolicy.js`: `requireActiveMember`, `requirePermission`, `requireOwner`, `requireRoomRead`, `requireTarget`, `requireGrant` | Kiểm ban trước active; private read cần active; moderation/grant chặn self/owner, admin khác; chỉ owner transfer/delete, mask toàn phần 0..255 | GĐ2 mục 6 |
| `TERM-035` | GĐ2 | Service/repository phòng | `RoomService`, `RoomMemberService`, `RoomRepository`, `RoomMembershipRepository`, `createRoomSupport` | Service nhận dependency object; methods RoomService create/listing/mine/overview/previewInvite/update/delete/join/joinByInvite/leave/resetInvite, RoomMemberService list/moderate/setPermissions/transferOwnership; sessionId là đối số đầu, read guest nhận null; repository nhận transaction client; room lock trước session/permission/write | GĐ2 mục 7, 9 |
| `TERM-036` | GĐ2 | RoomDTO | `toRoomDTO(room,{memberCount,canManage})` | Whitelist id,ownerId,name,motd,avatarUrl,createdAt,isPublic,inviteCode,memberCount; avatarUrl null GĐ2, GĐ3 xuất URL asset hợp lệ hoặc null, mã chỉ private manager; createdAt/memberCount kiểm safe Number | GĐ2 mục 4.1 |
| `TERM-037` | GĐ2 | Membership/overview DTO | `toMembershipDTO(membership,userDTO)`, `RoomOverviewDTO` | Membership whitelist roomId,userId,joinedAt,permissionBits,statusBits,isInRoom,user; overview thêm members tối đa 50 theo joinedAt/userId và viewerMembership active của actor; preview members=[],viewerMembership=null,inviteCode=null | GĐ2 mục 4.1 |
| `TERM-038` | GĐ2 | Validator phòng | `roomValidation.js`: `validateCreateRoom`, `validateUpdateRoom`, `validateJoinRoom`, `validateLeaveRoom`, `validateResetInvite`, `validateModeration`, `validatePermissions`, `validateTransfer`, `validateLimit`, `validateInviteCode`, `validateAction` | Strict body/unknown keys; name raw64 trim min1, motd raw512 trim default empty; booleans thật; invite raw32 trim ASCII4..32, empty sinh tự động; reason raw512 trim/null; mask integer0..255; limit default50,1..100; text dùng helper GĐ1 reject NUL/UTF16 lỗi | GĐ2 mục 4.2 |
| `TERM-039` | GĐ2 | Room HTTP API | `/api/chatrooms` | 15 operations/status/body/quyền đúng bảng GĐ2 mục 5; GET listing/overview/invite preview optional auth, mine/members và mọi mutation bắt buộc auth; invalid token không fallback guest; CORS thêm PUT/DELETE | GĐ2 mục 5 |
| `TERM-040` | GĐ2 | Invite | `createInviteCode`, `inviteLink` | Mặc định randomBytes(12).toString(base64url), phân biệt hoa/thường, unique DB; link /?invite=encodeURIComponent(code), public null; custom conflict kể cả reset mã hiện tại 409; mã cũ được kiểm lại sau room lock; tối đa 3 ứng viên ngẫu nhiên, mỗi ứng viên tối đa 3 lần transaction (trần 9), ID/time command giữ nguyên | GĐ2 mục 6.3, 7.2 |
| `TERM-041` | GĐ2 | Lỗi phòng | `AppError` dùng lại | 400 INVALID_ACTION/VALIDATION_ERROR; 403 ROOM_ACCESS_DENIED/ROOM_BANNED/PERMISSION_DENIED/OWNER_PROTECTED/OWNER_CANNOT_LEAVE; 404 ROOM_NOT_FOUND/INVITE_NOT_FOUND/MEMBER_NOT_FOUND/USER_NOT_FOUND; 409 ALREADY_JOINED/ALREADY_BANNED/NOT_BANNED/INVITE_CODE_TAKEN; session/retry/500 dùng GĐ1 | GĐ2 mục 4.3 |
| `TERM-042` | GĐ2 | Event/publish | `ROOM_EVENTS`, `roomEvents.js`: `roomEvent`, `usersEvent`, `publishRoomEffects` | 11 type MEMBER_JOINED/LEFT/KICKED/BANNED/UNBANNED/MUTED/UNMUTED/PERMISSIONS_CHANGED, OWNER_TRANSFERRED, ROOM_UPDATED/DELETED; payload và audience theo GĐ2 mục 8.2; record {type,payload,audience}; room extraUserIds/users userIds dedupe; commit rồi publish; GĐ2 no-op, GĐ3 nối RealtimeDispatcher; lỗi log an toàn không đổi kết quả DB; không đăng ký sớm event tương lai | GĐ2 mục 8 |
| `TERM-043` | GĐ2 | Room cleanup seam | `cleanup.deleteRoom(descriptor)` | GĐ2 inject no-op; descriptor {roomId,avatarPath,attachmentUrls,assets:[{id,filePath}]} chụp trước cascade; GĐ3 thêm files:[{id,filePath}] từ cleanup.removeUrls(urls,client) sau cascade nhưng trong cùng transaction; asset nhận diện qua URL /api/assets/UUID, chỉ xóa asset vô chủ, GĐ3 gọi AssetService.deleteRoom xóa bytes sau commit; lỗi log an toàn | GĐ2 mục 7.3 |
| `TERM-044` | GĐ2 | HTTP adapters | `RoomController`, `RoomMemberController`, `createRoomRouter` | Controller delegate đúng method service, không giữ permission/Prisma/publish; route tĩnh đặt trước tham số, success envelope/status đúng TERM-039; OpenAPI dùng schemas Room/Membership/Overview | GĐ2 mục 5, 9 |
| `TERM-045` | GĐ2 | Kiểm thử phòng | `roomPolicy.test.js`, `roomEvents.test.js`, `roomServices.test.js`, `rooms.test.js`, `roomConcurrency.test.js` | Unit policy/DTO/validator/effects; Supertest PostgreSQL thật; concurrency dùng transaction độc lập/barrier quan sát lock, rollback triggers; chỉ TEST_DATABASE_URL _test qua helper có guard GĐ1 | GĐ2 mục 10; RULE-005/014 |



### 3.5. Hợp đồng giai đoạn 3

Tên và shape chi tiết tuân [GĐ3 mục 3–7](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md). Đã đăng ký trước implementation; bằng chứng nghiệm thu nằm trong báo cáo GĐ3, không suy ra chỉ từ bảng tên.

| ID | Giai đoạn bổ sung | Từ khóa/khái niệm | Tên chuẩn hoặc quyết định | Ý nghĩa/mapping | Nguồn quyết định |
| --- | --- | --- | --- | --- | --- |
| `TERM-046` | GĐ3 | Tin nhắn | `MessageService`, `MessageRepository`, `MessageController`, `messageRoutes` | Service session-first: history/search(sessionId hoặc null, roomId, query), send(sessionId,roomId,input), edit(sessionId,roomId,messageId,input), delete(sessionId,roomId,messageId); khóa room qua roomSupport, cùng service cho HTTP/socket | GĐ3 mục 2–4 |
| `TERM-047` | GĐ3 | Message DTO, trang | `toMessageDTO`, `MessageDTO`, `messageValidation` | DTO {id,roomId,senderId,sender:UserDTO,content,attachments:URL[],sentAt}; history/search trả {data,page:{nextBeforeMessageId,hasMore}}; limit 50/100, q search raw tối đa4000 rồi trim không rỗng; cursor scope room, SQL timestamp DESC/UUID DESC rồi đảo response | GĐ3 mục 3–4 |
| `TERM-048` | GĐ3 | API tin nhắn | `/api/chatrooms/:roomId/history`, `/search`, `/messages`, `/messages/:messageId` | GET history/search optional auth; POST messages 201; PATCH/DELETE messages/:messageId 200, auth bắt buộc; body/response chính xác GĐ3 mục 3 | GĐ3 mục 3 |
| `TERM-049` | GĐ3 | Giới hạn tin/file | `MESSAGE_LIMITS` | content 4000 code points raw; tối đa 5 file × 5242880 bytes; HTTP JSON 41943040 bytes; socket text maxHttpBufferSize 32768 bytes; strict base64, filename tối đa 255 code points, không separator/NUL | GĐ3 mục 4–5 |
| `TERM-050` | GĐ3 | Asset/file | `AssetService`, `AssetRepository`, `AssetController`, `assetRoutes` | prepareFiles(files) validate tất cả rồi ghi UUID mới một lần, trả metadata; persist(prepared,client), discard(prepared), removeUrls(urls,client) trả descriptor, cleanupFiles(descriptor) sau commit; get(assetId) trả metadata đã kiểm + đường dẫn trong uploadRoot cho adapter stream | GĐ3 mục 5 |
| `TERM-051` | GĐ3 | Avatar | `AvatarService`, `avatarRoutes` | setUser/removeUser(sessionId,...), setRoom/removeRoom(sessionId,roomId,...), getUser/getRoom(optional session,...); PUT multipart field file hoặc raw X-File-Name, PNG/JPEG/WebP/GIF signature+extension, ≤5 MiB; GET user/room avatar qua metadata public URL, room GET kiểm read policy | GĐ3 mục 3,5 |
| `TERM-052` | GĐ3 | Lỗi message/asset/socket | `INVALID_CURSOR`, `INVALID_ATTACHMENT`, `MESSAGE_NOT_FOUND`, `ASSET_NOT_FOUND`, `MEMBER_MUTED`, `USE_HTTP_FOR_ATTACHMENTS` | 400 cursor/attachment/socket-file, 404 message/asset, 403 mute; lỗi chung TERM-028/041; request ID nội bộ không log credentials/payload | GĐ3 mục 3–6 |
| `TERM-053` | GĐ3 | Dispatcher | `RealtimeDispatcher`, `publisher.publish(record)` | room/users audience TERM-042; thêm kind userPeers với userId để USER_UPDATED tới bản thân + user chung active membership; chọn từ personal user rooms, phát một lần tới snapshot socket IDs đã ready và session còn hạn ngay trước emit, query lỗi phải log; không global broadcast | GĐ3 mục 6 |
| `TERM-054` | GĐ3 | Socket adapter | `socketHandler`, `createRealtime` | handshake auth:{sessionId}; personal user:<id>,session:<id>; command message:send {roomId,content}; ack {ok:true,data} hoặc {ok:false,error:{code,message,status}}; không client join chat room; không file qua socket; shutdown đánh dấu closing rồi dùng io.close để engine discard polling transport, không tạo graceful-close timer thừa | GĐ3 mục 6 |
| `TERM-055` | GĐ3 | Realtime event/control | `REALTIME_EVENTS`, `realtime:event`, `session:ended` | 16 type GĐ3 mục 6.3; reuse ROOM_EVENTS 11 type; thêm CONNECTED/MESSAGE_CREATED/EDITED/DELETED/USER_UPDATED; object payload; session:ended {reason:expired hoặc logged_out} riêng, đóng đúng session và dọn timers | GĐ3 mục 6 |
| `TERM-056` | GĐ3 | UI modules | `api.js`, `session.js`, `state.js`, `realtime.js`, `render.js`, `uploads.js`, `app.js` | HTML/CSS/ES modules; sessionStorage; generation guard, UUID dedupe, reconnect REST resync, không offline buffering/retry command; desktop 3 vùng/mobile drawers; toàn bộ thao tác bảng GĐ3 mục 7.1 | GĐ3 mục 6–7 |
| `TERM-057` | GĐ3 | Browser tests | `test:e2e`, `playwright.config.js`, `tests/e2e` | Playwright Chromium, database hậu tố _test và TEST_UPLOAD_ROOT riêng; kiểm đa tab, ban/composer, reconnect resync, stale response và safe rendering; không đo tải ở GĐ3 | GĐ3 mục 8–9 |
| `TERM-058` | GĐ3 | Dependency adapter/test | `busboy@1.6.0`, `socket.io-client@4.8.4`, `@playwright/test@1.58.2`; override `ws@8.23.1` | busboy production parser multipart có giới hạn; client/browser dev test; override ws patch xử lý advisory của lock mới, giữ major 8 | GĐ3 mục 5/8; npm registry/audit thực tế |

### 3.6. Hợp đồng giai đoạn 4

Đăng ký trước code theo [GĐ4 mục 5–10](04_KIEM_THU_TAI_VA_BAN_GIAO.md). Tiến độ và số đo chỉ công bố sau chạy thực tế.

| ID | Giai đoạn bổ sung | Từ khóa/khái niệm | Tên chuẩn hoặc quyết định | Ý nghĩa/mapping | Nguồn quyết định |
| --- | --- | --- | --- | --- | --- |
| `TERM-059` | GĐ4 | Locust workloads | `load/locustfile.py`: `ReadApiUser`, `SharedRoomsChatUser`, `HotRoomChatUser` | read-api trọng số me/listing/mine/overview/history=1/1/1/2/5; chat socket/HTTP send/history/search=60/20/15/5; payload128 code points, pacing0.5–2s seeded; không setup trong measurement | GĐ4 mục5 |
| `TERM-060` | GĐ4 | Correlation/metrics | `load/socket_metrics.py`: `DeliveryRegistry`, `SocketMetricsClient` | gevent trước network imports; websocket transport; monotonic send→OTHER peer; buffer event trước ack, deadline5s, bounded registry; tách HTTP/socket send và delivery, duplicate/late/missing/unmatched/unauthorized/indeterminate; không resend | GĐ4 mục6 |
| `TERM-061` | GĐ4 | Fixture/manifest | `load/scripts/prepare.js`, `manifest.json`, `fixture-summary.json`, `runtime.json` | 100 accounts/sessions,10 public rooms+1hot,1000messages/room; UUID/timestamp/checksum seeded; manifest công khai không secret, runtime.json mode0600 bị ignore chứa session/connection config; file root theo run, DB bắt buộc hậu tố _load | GĐ4 mục3/5/9 |
| `TERM-062` | GĐ4 | Load CLI | `load/scripts/cli.js`, `load:prepare/run/verify/report/cleanup`, `load/scripts/matrix.js`, `load:matrix` | npm wrappers strictargs; LOAD_DATABASE_URL/LOAD_UPLOAD_ROOT/LOAD_ARTIFACT_ROOT/LOAD_PYTHON explicit, không fallback .env/dev; --environment local/kaggle, --run-id, --seed; run --scenario --users --spawn-rate --warmup-seconds --measure-seconds --drain-seconds --timeout-seconds; local Compose db/app/locust, `load/localdbinit.sh` tạo role load NOSUPERUSER/NOCREATEDB/NOCREATEROLE chỉ sở hữu DB load, admin nội bộ messenger_load_admin không dùng cho app; Kaggle owned processes; matrix --environment/--seed/--matrix-id, --smoke tùy chọn, ba scenario × 50/100 × ba repetition tuần tự, dừng khi fail | GĐ4 mục7/8 |
| `TERM-063` | GĐ4 | Phases | `load/runner.py`, `phase-times.json` | ready barrier→warmup60→quiesce/reset→measure180→drain10→verify; ramp5/s,50/100 users,3repetitions; ưu tiên ma trận Kaggle sau push, local đầy đủ tùy chọn; smoke timings phải gắn smoke, không công bố baseline; measurement-issued operations giữ outcome khi drain, thiếu readiness invalid | User hiện hành; GĐ4 mục5.5 |
| `TERM-064` | GĐ4 | Artifacts/report | `load/scripts/verify.js`, `report.js`, `cleanup.js`, `artifacts/load/<runId>` | manifest/fixture/phases,Locust CSV+HTML,socket/delivery summaries,samples,verification,resources/app/runner logs; manifest `sourceChecksum` SHA-256 đường dẫn+bytes nguồn runtime/workload/schema/lock/container theo thứ tự tên, bỏ tài liệu/cache để đối chiếu dirty tree với bàn giao; report DONE/FAILED/NOT RUN,raw attempt IDs dùng hậu kiểm; RPS đúng measurement,không gộp deliveryvàoAPIRPS; không averagepercentile; resources.js thu app/DB Docker CPU/cgroup memory và DB connections/size vào app-db-resources.csv, ghi thiếu RSS/event-loop lag | GĐ4 mục6/9/10 |
| `TERM-065` | GĐ4 | Python lock | `load/requirements.in`, `load/requirements.lock`, `load/Dockerfile` | Locust2.32.9,python-socketio5/engineio4,websocket-client,gevent; exact full transitive lock sau cài/smoke Python3.10; test runner unittest, không đổi Node stack | GĐ4 mục5.2 |
| `TERM-066` | GĐ4 | Kaggle | `load/kaggle/messenger_load.ipynb`, `bootstrap.py` | clone https://github.com/tuld1806/messenger.git tại explicit commit; Node24.23.0/PG16/venv,không Docker/systemd/tunnel; gọi cùng load CLI/source; dừng đúng PID, artifacts /kaggle/working; chưa chạy ghi NOT RUN | User hiện hành; GĐ4 mục8 |
| `TERM-067` | GĐ4 | Tổng kiểm thử/bàn giao | `npm test`, `tests/integration/system.test.js`, `load/tests`, `load/README.md` | npm test nối unit+integration+E2E dừng khi fail; test riêng DB _test/root riêng, system lifecycle/restart/polling/permissionflow; load guards+metrics/phase tests; SLO chưa chốt, không giả số Kaggle | GĐ4 mục4/10 |

<a id="quy-trinh-giai-doan"></a>

## 4. Quy trình cập nhật theo giai đoạn

### 4.1. Khi bắt đầu triển khai

1. Xác định giai đoạn từ yêu cầu công việc; đọc bảng hiện hành, quy tắc và tài liệu giai đoạn. Giữ nguyên các quyết định người dùng đã thống nhất, không hỏi lại.
2. Rà soát các tên/hợp đồng sẽ cần trong giai đoạn đó: những gì đã có thì dẫn lại ID cũ; chỉ thêm mục mới cho phần còn thiếu.
3. Chuẩn hóa tên còn dự kiến trong kế hoạch. Với tên thông thường không đổi nghiệp vụ, tự chọn nhất quán theo quy ước; không coi việc ghi nhận quyết định là bước phải xin người dùng duyệt từng tên.
4. Ghi mục mới vào bảng trước khi viết mã sử dụng chúng, gồm mapping, shape/default/giới hạn cần thiết và nguồn ở đúng tài liệu. Phần giai đoạn sau chưa cần dùng giữ trong kế hoạch, không chốt sớm toàn bộ.
5. Nếu mục mới mâu thuẫn với mục cũ, xử lý mâu thuẫn trước khi triển khai phần bị ảnh hưởng. Giữ hợp đồng đã chốt; chỉ hỏi khi có lựa chọn ảnh hưởng phạm vi/dữ liệu/hành vi chưa được yêu cầu quyết định. Nếu yêu cầu hiện hành đã cho phép đổi, ghi lịch sử và tiếp tục, không xin xác nhận lại.
6. Cập nhật trạng thái giai đoạn thành `DANG_THUC_HIEN` khi bắt đầu công việc triển khai; việc chỉ bổ sung hướng dẫn hoặc khung tài liệu không được tính là bắt đầu viết base.

### 4.2. Trong khi triển khai

Dùng bảng hiện hành khi tạo module/DTO/schema hoặc adapter mới. Bổ sung hợp đồng phát sinh trong giai đoạn ngay trước khi viết phần đó; không đợi tới giai đoạn kế tiếp. Tên biến cục bộ/helper và chi tiết thuật toán nội bộ được tự quyết nếu không thay hợp đồng hoặc vi phạm quy tắc.

Khi sửa một mục, cập nhật hàng hiện hành và lịch sử cùng thay đổi, rồi đồng bộ các tài liệu, mã và test bị ảnh hưởng. Không giữ hai tên chuẩn đồng thời để tránh sửa call site. Tên legacy chỉ được xuất hiện trong phần giải thích/nguồn đối chiếu hoặc chuyển đổi được ghi rõ.

Không tạo bảng thuật ngữ riêng trong từng giai đoạn. Các bảng API/DTO chi tiết ở tài liệu giai đoạn là nguồn shape cần dẫn tới; ID và tên hiện hành được tra thống nhất tại đây. Đây là tài liệu hướng dẫn và nguồn hợp đồng; mức tuân thủ còn phải được chứng minh bằng kiểm thử, không chỉ bằng việc agent đã đọc.

### 4.3. Khi kết thúc giai đoạn

- Đối chiếu module, schema, DTO/API, error code, event/config/script thực tế với các mục đã đăng ký và tiêu chí nghiệm thu.
- Kiểm tra ID/tên duy nhất, mapping đúng và không có alias ngoài hợp đồng. Ghi thay đổi thực tế phát sinh vào lịch sử.
- Ghi các test đã chạy, kết quả, môi trường và phần chưa kiểm chứng trong tài liệu giai đoạn hoặc báo cáo liên quan; bảng thuật ngữ không thay cho báo cáo test.
- Chỉ chuyển sang `HOAN_THANH` khi đủ bằng chứng nghiệm thu. Bàn giao mục dùng lại và hợp đồng còn dự kiến cho giai đoạn tiếp theo.

<a id="quy-tac-bat-buoc"></a>

## 5. Quy tắc bắt buộc

Các quy tắc sau áp dụng cho đợt refactor base. Chi tiết tên và hợp đồng được đăng ký theo đúng giai đoạn; quy tắc không phải lý do mở rộng phạm vi hoặc hỏi lại các quyết định đã được phép thực hiện.

| ID | Quy tắc phải tuân theo | Nguồn/kiểm chứng |
| --- | --- | --- |
| `RULE-001` | Giữ stack, phạm vi và quyết định chung TERM-001–012. Không tự đưa cải tiến cloud vào base hoặc sửa mã tham chiếu | Phạm vi GĐ1–4 |
| `RULE-002` | Đọc/cập nhật bảng trước khi viết phần mới; dùng tên/mapping đã đăng ký. Giữ ID qua rename, ghi lịch sử và không tạo alias runtime tùy ý | Quy trình mục 3–4; review hợp đồng |
| `RULE-003` | Controller/socket chỉ là adapter; service giữ nghiệp vụ và transaction, repository giữ truy cập Prisma; inject dependency, không truyền req/res/socket vào service | GĐ1 mục 4, GĐ3 mục 2; unit/integration test |
| `RULE-004` | Giữ mapping database đã chốt khi mở GĐ1; ID UUID, thời gian epoch milliseconds. Kiểm safe integer khi xuất BigInt, không trả Prisma row/hash/path nội bộ | GĐ1 mục 5, 7; schema/serializer test |
| `RULE-005` | Tái tạo schema bằng migration; seed/test/load chỉ dùng database/file root được chỉ định, không fallback hoặc reset nhầm dữ liệu phát triển | GĐ1 mục 6, GĐ4 mục 3 và 7 |
| `RULE-006` | DTO/envelope/error code dùng chung; kiểm kiểu nghiêm ngặt, giới hạn Unicode code point trên raw input trước trim; password kiểm byte bcrypt và không trim | GĐ1 mục 7–8, GĐ2 mục 4, GĐ3 mục 3–4 |
| `RULE-007` | Session DB hết hạn/thu hồi phải chặn HTTP và socket, ngắt đúng phiên, giữ phiên khác còn hiệu lực. Không log password/token hoặc đưa token vào URL | GĐ1 mục 8, GĐ3 mục 6; session lifecycle tests |
| `RULE-008` | Backend kiểm active membership, ban/mute và permission cho mỗi command; không dựa vào UI hoặc quyền tại handshake để cấp phép mọi thao tác sau đó | GĐ2 mục 6, GĐ3 mục 4; ma trận quyền |
| `RULE-009` | Mutation room/member/message dùng chung transaction client, khóa room trước kiểm quyền/write; chỉ retry deadlock/serialization tối đa ba lần tổng, giữ ID/time qua retry | GĐ1 mục 9, GĐ2 mục 7, GĐ3 mục 4; PostgreSQL concurrency tests |
| `RULE-010` | File I/O và publish ngoài callback retry; commit rồi mới phát, chỉ một nơi publish. Delete room dùng snapshot, leave/kick/ban gồm người bị tác động; không phát dữ liệu trái audience | GĐ2 mục 8, GĐ3 mục 5–6; event/rollback tests |
| `RULE-011` | Tuân giới hạn/validation file đã chốt; metadata thay đổi cùng transaction DB, file cũ xóa sau commit, file mới có xử lý bù khi ghi DB thất bại; URL công khai không lộ filesystem | GĐ3 mục 5; upload/cleanup failure tests |
| `RULE-012` | History/search dùng cursor thuộc phòng và thứ tự timestamp/UUID; giữ pagination/limit cùng ngoại lệ members. Không dùng offset hoặc so sánh cursor gây trùng/mất tin | GĐ1 mục 7, GĐ2 mục 5, GĐ3 mục 4.4 |
| `RULE-013` | UI render dữ liệu an toàn, dedupe message UUID, sessionStorage, kiểm generation khi đổi phòng và resync khi reconnect; không tự resend command chưa rõ kết quả hoặc buffer gửi khi offline | GĐ3 mục 6–7; browser/reconnect tests |
| `RULE-014` | Kiểm thử/DoD ngay từng giai đoạn. Dùng PostgreSQL thật cho FK, transaction và concurrency; không xem dependency test hoặc mock đã cài là bằng chứng đạt | Mục kiểm thử/DoD của GĐ1–4 |
| `RULE-015` | Locust dùng fixture/phase/workload chuẩn và tách HTTP, ack, peer delivery. Báo đúng test/kết quả đã chạy, có artifact; không điền số giả hoặc tuyên bố đạt SLO chưa chốt | GĐ4 mục 5–10 |

<a id="lich-su-thay-doi"></a>

## 6. Lịch sử thay đổi bảng và quy tắc

Ghi ngày thực tế của lần cập nhật. Rename/cập nhật contract giữ nguyên ID; ghi giá trị cũ, mới, lý do/nguồn, giai đoạn và phần cần đồng bộ. Không dùng nhật ký này để thay tiến độ triển khai hoặc báo cáo kiểm thử.

| Ngày | Giai đoạn | ID | Cũ | Mới | Lý do/nguồn và phạm vi đồng bộ |
| --- | --- | --- | --- | --- | --- |
| 2026-12-06 | Chung | TERM-001–012, RULE-001–015 | Chưa có bảng tích lũy/hướng dẫn agent ở gốc | Quyết định chung, khung bổ sung theo giai đoạn và quy tắc bắt buộc | Theo yêu cầu bảng phát triển ở đầu mỗi giai đoạn; thêm AGENTS và hướng dẫn đầu bốn tài liệu; chưa thay mã ứng dụng |
| 2026-12-06 | GĐ1 | TERM-001–002, TERM-013–031 | Chung chưa pin patch; chưa có mục GĐ1 | Node 24.23.0 / Express 5.2.1 / Prisma 7.10.0; schema, module, DTO/API/lỗi, validation, config, script, hook GĐ1 | Đăng ký trước code; seed/test dùng URL riêng có hậu tố database, PATCH statusText nullable để xóa. Compose POSTGRES_* chỉ cấu hình hạ tầng, không fallback app URL |

| 2026-12-06 | GĐ1 | TERM-002 | Prisma CLI/client/adapter 7.10.0 | Prisma CLI/client/adapter 7.10.1; cập nhật transitive patch trong lockfile | Audit dependency phát hiện advisory ở lock cũ; giữ cùng major, generate lại và chạy lại kiểm thử/build |

| 2026-12-06 | GĐ1 | TERM-027 | Chưa mô tả ký tự không lưu được | Từ chối NUL trong text DB và UTF-16 không hợp lệ; password giữ NUL hợp lệ và không trim | PostgreSQL varchar không lưu NUL, UTF-8 encoding không được âm thầm thay surrogate; trả 400 thay vì lỗi DB/đổi nội dung |

| 2026-12-06 | GĐ1 | TERM-013–031 | Đang triển khai | Đã đối chiếu implementation, 128 test đạt, migration/seed/diff và Docker smoke đạt | Hoàn thành GĐ1, giữ GĐ2–4 chưa bắt đầu; giới hạn và advisory còn lại ghi trong báo cáo GĐ1 |

| 2026-12-06 | GĐ2 | TERM-032–045 | Chưa đăng ký nghiệp vụ phòng | Đăng ký constants/policy, service/repository, DTO/validation/API/errors, invite/event/audience và cleanup seam trước code | Mở GĐ2 theo yêu cầu; giữ schema GĐ1, session-first service API, room lock trước kiểm quyền; GĐ3–4 chưa bắt đầu |

| 2026-12-06 | GĐ2 | TERM-032–045 | Đang triển khai | Đã đối chiếu implementation: 130 test mới, 258 test tổng đạt; Docker build/migration/HTTP/shutdown đạt | Nghiệm thu GĐ2; unique invite nhận diện từ metadata constraint khi phòng thắng đổi/xóa mã; publisher/cleanup vẫn no-op, GĐ3–4 chưa bắt đầu |

| 2026-12-06 | GĐ3 | TERM-046–058 | Chưa đăng ký message/file/realtime/UI | Đăng ký hợp đồng trước code; bắt đầu GĐ3, giữ GĐ4 chưa bắt đầu | Theo GĐ3; giữ Node.js/PostgreSQL/schema và 16 events đã chốt |

| 2026-12-06 | GĐ3 | TERM-031/036/042/043/053/058 | No-op hook/cleanup, avatar null GĐ2; dependency mới chưa chốt | Nối USER_UPDATED/dispatcher, avatar URL và metadata cleanup trong transaction; snapshot socket đã xác thực, kiểm lại expiry trước emit; pin parser/browser/client/ws | Đồng bộ runtime, DTO, OpenAPI, kiểm thử; ws override không thay major |

| 2026-12-06 | GĐ3 | TERM-046–058 | Đang triển khai | Đã đối chiếu implementation: 412 test tổng đạt, 6 Chromium scenarios đạt, Docker build/migration/smoke/SIGTERM đạt | Nghiệm thu GĐ3; đồng bộ API, file lifecycle, 16 events, UI và report; GĐ4 chưa bắt đầu |

| 2026-12-06 | GĐ4 | TERM-059–067 | Chưa đăng ký tải/bàn giao | Đăng ký workload, fixture, runner/phase, metric/artifact, dependency/Kaggle/tests trước code | Mở GĐ4; Kaggle dùng tuld1806/messenger theo user; không sửa reference/cloud |

| 2026-12-06 | GĐ4 | TERM-021/062/064 | startServer bind mặc định; wrapper từng lượt | host tùy chọn cho Kaggle loopback; matrix tuần tự; Docker/DB collector bổ sung | Đăng ký trước code, giữ mặc định production; không gọi cgroup memory là RSS |

| 2026-12-06 | GĐ4 | TERM-054 | lifecycle.close tự disconnect từng socket trước io.close | Chỉ đánh dấu closing, io.close đóng namespace/engine và dọn expiry | System polling test phát hiện timer Engine.IO 30s; giữ nguyên authorization/command contract |

| 2026-12-06 | GĐ4 | TERM-064 | Manifest commit và dirty flag | Thêm sourceChecksum SHA-256 đường dẫn+bytes runtime/workload/schema/lock/container; bỏ docs/cache | Đăng ký trước code để đối chiếu lượt chạy từ dirty tree với bản bàn giao, không dùng commit cũ làm bằng chứng mã benchmark đã tồn tại |

| 2026-12-06 | GĐ4 | TERM-062 | Compose dùng POSTGRES_USER từ role load nên role là cluster superuser | Admin nội bộ messenger_load_admin bootstrap và init tạo role load không có quyền quản trị cluster, không CONNECT postgres/template1 | Chốt trước code theo quy tắc cô lập DB của GĐ4 mục3; app/migration/verify chỉ dùng role load trong URL rõ ràng |

| 2026-12-06 | GĐ4 | TERM-009/063 | Đủ 18 lượt local trước bàn giao, Kaggle chạy sau | Ưu tiên commit/push sau test và smoke, chạy ma trận đầy đủ trên Kaggle; local đầy đủ tùy chọn | Người dùng yêu cầu dừng local vì thời gian dài. Giữ lịch đo chuẩn, ghi 1 lượt hủy/17 NOT RUN local và 18 NOT RUN Kaggle; chưa tuyên bố hoàn tất nghiệm thu tải |

## 7. Checklist duy trì tài liệu

- [ ] Khi thực sự mở giai đoạn: bổ sung mục cần dùng trước code, giữ/reuse ID cũ và dẫn đúng nguồn quyết định.
- [ ] Không đăng ký trước toàn bộ tên của giai đoạn chưa bắt đầu, không tự bỏ yêu cầu đã được thống nhất.
- [ ] Tên hiện hành có một cách dùng trong mỗi tầng; rename có lịch sử, không tái sử dụng ID ngừng dùng.
- [ ] Mỗi thay đổi contract được đồng bộ với tài liệu, mã và test liên quan trong phạm vi công việc.
- [ ] Ghi tiến độ và bằng chứng triển khai riêng; các hàng tra cứu không khẳng định tính năng đã hoạt động.
- [ ] Kiểm tra liên kết, Markdown, ID và các quyết định chung khi bàn giao.
