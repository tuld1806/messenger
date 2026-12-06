# Giai đoạn 1 — Nền tảng, PostgreSQL và xác thực

Trạng thái: **HOÀN THÀNH GIAI ĐOẠN 1** — nghiệm thu ngày 2026-12-06. Hợp đồng GĐ1: TERM-013–031; kết quả và giới hạn tại mục 13.

## Bước bắt buộc trước khi triển khai

Đọc [Bảng tra cứu và quy tắc](00_TU_KHOA_VA_QUY_TAC.md#quy-trinh-giai-doan) cùng các quy tắc bắt buộc trước khi viết code. Ở đầu giai đoạn 1, review và bổ sung/chốt trong bảng tra cứu các mục cần cho schema tám bảng, auth/profile, cấu hình, scripts và hợp đồng dùng chung; ghi mapping giữa các tầng, tái sử dụng ID đã có và chỉ thêm ID khi thiếu. Chỉ chốt phần cần cho giai đoạn này.

Giai đoạn 1 **đã hoàn thành**. Tên module và hợp đồng hiện hành đã chốt tại TERM-013–031; phần phát sinh về sau vẫn phải bổ sung trước khi viết mã. Quyết định nghiệp vụ, API và giá trị đã thống nhất vẫn phải giữ; chưa có hàng tra cứu không cho phép tự đổi yêu cầu.

Trước khi đóng giai đoạn, đối chiếu implementation và kết quả kiểm thử với bảng tra cứu; cập nhật các mục liên quan và lịch sử thay đổi nếu tên, mapping hoặc hợp đồng đã đổi.

## 1. Mục tiêu và lộ trình

Xây lại base Messenger bằng Node.js theo toàn bộ nghiệp vụ đã được triển khai trong `ktpm-chatroom`. Người dùng chấp nhận bỏ dữ liệu MySQL/MariaDB và API cũ. Lấy PostgreSQL cùng mô hình phòng chat của bản tham chiếu, giữ Socket.IO và xây giao diện phong cách Discord bằng HTML/CSS/JavaScript modules.

Lộ trình gồm đúng bốn giai đoạn, triển khai và nghiệm thu lần lượt:

| Giai đoạn | Tài liệu | Đầu ra |
| --- | --- | --- |
| 1 | Tài liệu này | Backend khởi động được, database mới, tài khoản và session |
| 2 | [Phòng chat và phân quyền](02_PHONG_CHAT_VA_PHAN_QUYEN.md) | Phòng, thành viên, mã mời, quản trị và quyền |
| 3 | [Nhắn tin, realtime và giao diện](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md) | Tin nhắn, file/avatar, Socket.IO và UI đầy đủ |
| 4 | [Kiểm thử tải và bàn giao](04_KIEM_THU_TAI_VA_BAN_GIAO.md) | Kiểm thử tích hợp toàn hệ thống, Locust local/Kaggle và baseline |

Các tài liệu cải tiến khác trong `docs` không phải yêu cầu triển khai của lộ trình này. Base chỉ có một tiến trình Node.js, một PostgreSQL và filesystem. Redis, queue, CQRS, object storage, microservices và event replay bền vững thuộc các cải tiến về sau.

Thư mục `ktpm-chatroom` là nguồn tham chiếu, giữ nguyên và tiếp tục Git ignore. Các liên kết tới thư mục này cần bản tham chiếu có sẵn trên máy; hợp đồng triển khai được quản lý trong bốn tài liệu giai đoạn cùng [bảng tra cứu và quy tắc dùng chung](00_TU_KHOA_VA_QUY_TAC.md). Phong cách Discord chỉ áp dụng cho bố cục/giao diện; không thêm server chứa channel, thoại hoặc video call. Không mang `ChatBox` và boolean `isRead` của chat đôi sang mô hình nhóm.

## 2. Căn cứ từ mã nguồn trước refactor

Bảng này ghi baseline đã đọc trước GĐ1. Những file chat đôi/migration MySQL đã loại bỏ được lưu trong lịch sử Git; các file được giữ tên đã thay nội dung theo base mới.

| Vấn đề trước GĐ1 | Bằng chứng khi phân tích | Cách xử lý trong base mới |
| --- | --- | --- |
| Messenger hiện chỉ có ba bảng cho chat đôi | [Prisma schema](../../prisma/schema.prisma) | Chuyển sang tám bảng của mô hình phòng chat |
| Socket cho client vào phòng tùy ý, chưa kiểm membership | `src/socket/socketHandler.js` cũ (lịch sử Git) | Giai đoạn 3 dùng nhóm kết nối theo user/session do server quản lý |
| JWT không có thu hồi phiên phía server; secret có fallback | [Auth service](../../src/core/services/AuthService.js), [auth middleware](../../src/api/middlewares/authMiddleware.js) | Session PostgreSQL, cấu hình bắt buộc, không dùng secret/DB credential cứng |
| Migration MySQL chưa tái tạo đúng schema hiện tại | Migration MySQL `20260922032405_init` (lịch sử Git) | Khởi tạo lịch sử migration PostgreSQL riêng cho database mới |
| Bản Java dùng session 24 giờ và credential tách riêng | [Session repository](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/jpa/repos/JPASessionRepository.java), [authentication service](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/service/AuthenticationService.java) | Giữ mô hình, thêm kiểm thử atomicity và nhiều phiên |
| Bản Java tự cập nhật schema và thiếu transaction bao trùm nghiệp vụ | [Hibernate config](../../ktpm-chatroom/src/main/resources/hibernate.cfg.xml), [runtime](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/jpa/HibernateRuntime.java) | Dùng migration và transaction do service điều phối |

Các nhận xét là kết quả đọc source, không phải kết luận từ việc chạy tải. Database tham chiếu được suy ra từ JPA annotation; không khẳng định đó là schema đã introspect từ một database Java đang chạy. Base mới dùng database riêng nên được bổ sung ràng buộc cần thiết.

## 3. Điều kiện đầu vào và phạm vi giai đoạn

- Đã chốt Node.js, PostgreSQL mới, session 24 giờ, Socket.IO, UI thuần JavaScript và không chuyển dữ liệu cũ.
- Có Docker để dựng PostgreSQL khi triển khai; dùng Node.js 24 cho phát triển, container và CI/test.
- Chỉ tạo môi trường refactor mới. Không cần kết nối, reset hoặc drop database MySQL cũ.
- Giai đoạn này tạo schema đủ tám bảng nhưng mới triển khai nghiệp vụ auth/profile/presence. Phòng và quyền ở giai đoạn 2; avatar, file, socket và UI mới ở giai đoạn 3.

## 4. Cấu trúc backend và cấu hình

Giữ JavaScript CommonJS và Express 5. Controller chuyển HTTP thành đầu vào use case; service chịu trách nhiệm nghiệp vụ, quyền và transaction; repository truy cập Prisma. Các dependency được truyền vào thay vì import database singleton trong mọi tầng.

`createApp(dependencies)` không tự mở cổng hoặc tự tạo pool. Composition root tạo cấu hình, Prisma, repository, service, publisher và app. Entry point kết nối database, gắn Socket.IO ở giai đoạn 3 và lắng nghe HTTP. Shutdown đóng HTTP, socket, timer và pool; không để pool bên ngoài adapter sống sau `$disconnect`.

Chuyển provider Prisma sang `postgresql`, dùng `@prisma/adapter-pg` và `pg`; giữ Prisma CLI/client/adapter cùng phiên bản tương thích, khóa qua `package-lock.json`. Gỡ dependency MariaDB/JWT sau khi thay hết điểm sử dụng. Không nâng dependency khác nếu không cần cho base.

| Cấu hình | Quy ước |
| --- | --- |
| `NODE_ENV` | `development`, `test`, `production` |
| `PORT` | Mặc định `3000` |
| `DATABASE_URL` | Bắt buộc, URL PostgreSQL; không fallback tới credential hoặc database khác |
| `SESSION_TTL_SECONDS` | Mặc định `86400`, cấu hình integer `1..31536000`; test có thể dùng giá trị ngắn để kiểm hết hạn |
| `UPLOAD_ROOT` | Mặc định `./storage`; database test có thư mục file riêng |
| `CORS_ORIGINS` | Danh sách origin được phép; frontend cùng origin là cấu hình mặc định |

Load `.env` trước khi khởi tạo dependency. Cung cấp `.env.example` không chứa bí mật thật; cấu hình sai phải dừng startup với thông báo rõ, không in mật khẩu hoặc URL chứa credential. Giữ log khởi động/shutdown và lỗi đủ để truy vết; không log password, Bearer token hay payload file.

Tạo Dockerfile Node.js 24 và Compose cho `app`/`db` PostgreSQL 16 có healthcheck và volume. Locust là profile/dịch vụ bổ sung ở giai đoạn 4. Tách lệnh migrate khỏi việc mỗi instance tự thay schema khi startup.

## 5. Mô hình database

Nguồn mapping: [các JPA entity](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/jpa/entities). Có bảy entity nhưng tám bảng vì message attachments là collection có thứ tự.

Tên model/field trong JavaScript có thể dùng camelCase; tên vật lý giữ qua `@map`/`@@map`. UUID được sinh tại application bằng `crypto.randomUUID()`, không dùng integer ID cũ. Các trường thời gian lưu `bigint` epoch milliseconds. Bảng dưới là schema đích; những chỗ tăng `NOT NULL` và check constraint là sửa nền có chủ đích, không yêu cầu tương thích database đang chạy của Java.

| Bảng | Cột và khóa chính |
| --- | --- |
| `users` | `uuid uuid PK`; `username varchar(255) NOT NULL UNIQUE`; `display_name varchar(255) NOT NULL`; `avatar_path varchar(255) NULL`; `presence varchar(16) NOT NULL DEFAULT 'OFFLINE'`; `status_text varchar(128) NULL` |
| `user_credentials` | `user_uuid uuid PK`; `password_hash varchar(255) NOT NULL` |
| `sessions` | `session_id varchar(255) PK`; `user_uuid uuid NOT NULL`; `created_at bigint NOT NULL`; `expires_at bigint NOT NULL` |
| `chat_rooms` | `uuid uuid PK`; `owner_uuid uuid NOT NULL`; `name varchar(255) NOT NULL`; `motd varchar(512) NOT NULL DEFAULT ''`; `avatar_path varchar(255) NULL`; `created_at bigint NOT NULL`; `is_public boolean NOT NULL`; `invite_code varchar(255) NULL UNIQUE` |
| `room_memberships` | PK (`room_uuid uuid`, `user_uuid uuid`); `joined_at bigint NOT NULL`; `permission_bits integer NOT NULL`; `status_bits integer NOT NULL`; `is_in_room boolean NOT NULL DEFAULT true` |
| `chat_messages` | `chat_message_uuid uuid PK`; `sent_timestamp bigint NOT NULL`; `sender_uuid uuid NOT NULL`; `chat_room_uuid uuid NOT NULL`; `content varchar(4000) NOT NULL DEFAULT ''` |
| `chat_message_attachments` | PK (`chat_message_uuid uuid`, `attachment_order integer`); `attachment_url varchar(255) NOT NULL` |
| `attachment_assets` | `uuid uuid PK`; `file_path varchar(255) NOT NULL`; `original_name varchar(255) NOT NULL`; `size bigint NOT NULL` |

Quan hệ và ràng buộc:

- Credential/session tham chiếu `users`; khi xóa user thì cascade các bản ghi này. Base không cung cấp API xóa tài khoản.
- `chat_rooms.owner_uuid` và `chat_messages.sender_uuid` tham chiếu `users` với delete restrict; membership tham chiếu user và phòng, cascade khi xóa đối tượng cha.
- Message tham chiếu phòng, cascade khi xóa phòng; attachment list tham chiếu message, cascade khi xóa message.
- Không FK sender tới membership: rời/kick/unban xóa membership nhưng không được mất lịch sử gửi.
- `attachment_url` tiếp tục là URL `/api/assets/{id}`, không đổi thành array/JSON hoặc thêm quan hệ asset khác với mô hình đã chọn. Xóa metadata/file do service điều phối ở giai đoạn 3.
- Check presence thuộc bốn giá trị đã chốt, permission trong `0..255`, status trong `0..3`, thứ tự attachment không âm, size dương, thời gian không âm và `expires_at > created_at`.
- Bản ghi có bit banned phải có `is_in_room=false`. Chủ phòng là active member toàn quyền được bảo đảm ở service/transaction, không tạo FK vòng owner-membership.

Index tối thiểu ngoài PK/unique:

- `chat_messages(chat_room_uuid, sent_timestamp, chat_message_uuid)` cho lịch sử và cursor.
- `room_memberships(user_uuid, is_in_room, room_uuid)` cho danh sách phòng/peers.
- `chat_rooms(is_public, created_at, uuid)` cho listing public và `room_memberships(room_uuid, is_in_room, joined_at, user_uuid)` cho danh sách thành viên.
- `sessions(user_uuid, expires_at)` và `sessions(expires_at)` cho tra phiên còn hiệu lực/dọn phiên.

Tất cả `bigint` xuất API phải được chuyển có kiểm tra `Number.isSafeInteger`, gồm thời gian và kích thước file; không dùng `BigInt.prototype.toJSON` để âm thầm chuyển mọi giá trị. Presence dùng string/check constraint thay vì native enum PostgreSQL để bám mapping đơn giản của tham chiếu.

## 6. Migration, seed và quy trình database

Tạo migration PostgreSQL khởi đầu thay cho chuỗi migration MySQL. Lịch sử MySQL đã có trong Git; không áp các migration đó lên PostgreSQL. Không chạy reset/drop lên database ngoài môi trường phát triển/test được chỉ định.

Seed phát triển tạo tài khoản demo bằng upsert theo username, hash mật khẩu và tạo credential trong cùng transaction. Không reset database hoặc tự tạo room trước khi giai đoạn 2 có nghiệp vụ tương ứng. Fixture kiểm tải riêng được định nghĩa tại giai đoạn 4, không dùng seed demo để suy ra kết quả benchmark.

Các script cần bổ sung khi triển khai:

| Script | Hành vi |
| --- | --- |
| `npm run db:generate` | Generate Prisma client từ schema mới |
| `npm run db:migrate -- --name <ten>` | `prisma migrate dev` cho database phát triển |
| `npm run db:deploy` | `prisma migrate deploy` cho database mới hoặc triển khai |
| `npm run seed` | Chạy seed phát triển có thể chạy lại |
| `npm run test:unit` | Jest cho validation, service và serializer |
| `npm run test:integration` | Supertest/Prisma trên PostgreSQL test độc lập |

Các script trên đã được triển khai; bằng chứng chạy được ghi tại mục 13. `db push` không phải quy trình tái tạo schema chính.

## 7. Hợp đồng API dùng chung

Mọi DTO/input của API mới dùng camelCase; không giữ tên trường lẫn snake_case/camelCase từ Java và không duy trì alias API chat đôi cũ. Các route tĩnh như `/me`, `/listing`, `/mine`, `/invite` được đăng ký trước route có ID.

| Thành phần | Quy ước |
| --- | --- |
| HTTP thành công | `{ "data": <DTO hoặc array hoặc {}> }` |
| HTTP lỗi | `{ "error": { "code": "MA_LOI_ON_DINH", "message": "Thông báo" } }` |
| HTTP status | `400` sai dữ liệu, `401` sai/hết phiên, `403` thiếu quyền, `404` không có tài nguyên, `409` xung đột, `413` quá dung lượng, `500` lỗi nội bộ, `503 TRANSACTION_RETRY_EXHAUSTED` khi hết số lần retry xung đột |
| ID | UUID string; kiểm định dạng đầy đủ, không dùng `parseInt` |
| Thời gian | JSON number epoch milliseconds đã kiểm tra safe integer |
| Danh sách | `data` là array; listing/mine/history/search có `limit` mặc định 50, tối đa 100, sai kiểu/ngoài `1..100` trả 400. API members là ngoại lệ trả danh sách đầy đủ theo giai đoạn 2; overview có preview tối đa 50 user |
| Lịch sử/tìm kiếm | `beforeMessageId` là cursor UUID thuộc phòng; thêm `page: { nextBeforeMessageId, hasMore }` ở cấp ngoài `data`, chi tiết ở giai đoạn 3 |
| Xác thực tùy chọn | Guest được dùng route public; nếu đã gửi token nhưng sai/hết hạn thì trả 401 |

`UserDTO`: `{ id, username, displayName, avatarUrl, presence, statusText }`. Không trả password hash, đường dẫn filesystem hoặc thông tin phiên của người khác. `avatarUrl` và `statusText` có thể null. Các DTO phòng/membership định nghĩa tại giai đoạn 2; message và event tại giai đoạn 3.

Text lưu PostgreSQL không nhận NUL hoặc UTF-16 không hợp lệ; mật khẩu không nhận UTF-16 không hợp lệ nhưng giữ NUL hợp lệ. Toàn bộ giới hạn độ dài văn bản tính bằng Unicode code point; kiểm raw length trước khi trim. Username được trim và chuyển lowercase; mật khẩu không trim hoặc thay đổi nội dung.

## 8. Tài khoản, phiên và hồ sơ

| Method/route | Input | Kết quả trong `data` |
| --- | --- | --- |
| `GET /api/health` | Không cần auth | Ngoại lệ envelope: text `OK` để bám reference; chỉ kiểm process còn phục vụ HTTP |
| `POST /api/auth/register` | `{ username, password, displayName? }` | `201 UserDTO`; chưa tự đăng nhập |
| `POST /api/auth/login` | `{ username, password }` | `{ sessionId, expiresAt, user: UserDTO }` |
| `POST /api/auth/logout` | Bearer token | `{}`; thu hồi đúng phiên |
| `GET /api/auth/me` | Bearer token | `UserDTO` |
| `GET /api/user/:id` | Auth tùy chọn | `UserDTO` công khai |
| `PATCH /api/user/me` | `{ displayName?, presence?, statusText? }` | `UserDTO` sau cập nhật |

Validation và nghiệp vụ:

- Username: sau trim/lowercase khớp `[a-z0-9_.]{3,32}`. Vi phạm unique, kể cả hai request đăng ký đồng thời, trả `409 USERNAME_TAKEN`.
- Password: tối thiểu sáu code point, tối đa 72 byte UTF-8 theo giới hạn bcrypt; hash bằng bcryptjs cost 10. Không trả lỗi phân biệt tài khoản có tồn tại khi login thất bại.
- Display name: 1–64 code point sau trim; nếu register không gửi thì dùng username. Status text tối đa 128 code point; chuỗi rỗng sau trim được lưu null.
- PATCH phải có ít nhất một trường; `statusText: null` cũng xóa trạng thái như chuỗi rỗng.
- Presence chỉ nhận `ONLINE`, `OFFLINE`, `AWAY`, `BUSY`. PATCH không có trường thì giữ nguyên; từ chối sai kiểu và trường ngoài contract. Không nhận avatar URL tùy ý từ profile update.
- Tạo user và credential cùng transaction. Unique violation được map sang lỗi domain; không commit user trước rồi mới lưu credential.

Session là opaque token UUID v4 ngẫu nhiên được server sinh và lưu trong `sessions.session_id`, giống nguyên tắc của Java. Client dùng `Authorization: Bearer <sessionId>`; đây không phải JWT. Token là bí mật, không đưa vào query string hoặc log.

Middleware xác thực tra session và kiểm `expires_at`; thiếu token trả `401 SESSION_REQUIRED`, phiên không tồn tại/hết hạn trả `401 SESSION_INVALID` hoặc `401 SESSION_EXPIRED`. Có thể dọn bản ghi expired khi kiểm tra; không biến lỗi dọn dẹp thành truy cập được. Login tạo phiên mới, không vô hiệu hóa các phiên đang tồn tại. Logout xóa phiên hiện tại; lần logout lại với token đã xóa trả 401 theo middleware.

Presence mô tả trạng thái phiên đăng nhập, không phải kết nối TCP tức thời: đăng ký OFFLINE, login ONLINE, người dùng được chọn bốn trạng thái trong hồ sơ. Logout/hết hạn chỉ đưa về OFFLINE nếu không còn phiên chưa hết hạn. UserDTO tính effective OFFLINE khi không còn phiên hợp lệ, tránh hiển thị ONLINE do dữ liệu cũ. Disconnect/reconnect ngắn không xóa session. Các thay đổi auth/presence cho cùng user cần khóa user row trong transaction để logout đồng thời login không ghi sai trạng thái; kiểm thử trên database thật.

Session trên frontend lưu `sessionStorage`; giai đoạn 3 dùng `handshake.auth = { sessionId }`. Giai đoạn 1 chuẩn bị hook `disconnectSession(sessionId, reason)` và publisher injectable; mặc định chưa có socket thì no-op. Giai đoạn 3 bắt buộc nối hook này vào toàn bộ tab/socket cùng phiên, thêm expiry timer và kiểm lại mỗi socket command. Avatar user/room được bổ sung ở giai đoạn 3 qua raw bytes kèm `X-File-Name` hoặc multipart field `file`; cả hai dùng chung validation kích thước và file signature.

## 9. Transaction và sự kiện dùng chung cho các giai đoạn sau

- Service nhận transaction client để repository không tự tạo transaction rời rạc cho một nghiệp vụ nhiều bước.
- Thao tác sửa phòng, thành viên và tin nhắn khóa row phòng bằng `SELECT ... FOR UPDATE` trong transaction trước khi đọc quyền và thay đổi dữ liệu. Phòng vừa tạo chưa có row cũ để khóa; tạo room và owner membership cùng transaction. Việc tạo/rời/ban/gửi phải dùng cùng thứ tự khóa phòng để xác định rõ thao tác nào xảy ra trước.
- Khóa theo phòng là lựa chọn đơn giản cho base, có thể gây tranh chấp khi phòng đông; ghi nhận trong baseline, chưa thay bằng hạ tầng phân tán.
- Chỉ retry lỗi serialization/deadlock, tối đa ba lần thực thi tổng. Giữ UUID/timestamp của một command ổn định qua retry; lỗi cuối trả lỗi có kiểm soát, không retry mọi lỗi DB.
- Upload, xóa file và broadcast nằm ngoài callback có thể retry. Database commit xong mới publish; thất bại publish không được giả vờ rollback dữ liệu đã lưu hoặc khuyến khích client tự gửi lại.
- Hợp đồng publisher nội bộ nhận `{ type, payload, audience }`, được inject để test bằng spy và chưa cần Socket.IO ở giai đoạn 2. Wire contract của giai đoạn 3 chỉ gồm `{ type, payload }`, không lộ audience/session IDs.
- Với xóa phòng, chụp audience trước khi cascade xóa membership. Với rời/kick/ban, audience phải gồm người bị tác động. Chi tiết ở tài liệu 2 và 3.

## 10. Thứ tự công việc

1. Tách config/composition root, chuẩn hóa lỗi và tạo app test không mở cổng.
2. Đổi dependency/database adapter, schema và migration PostgreSQL; kiểm migration trên database trống.
3. Viết repository/service auth-profile, transaction, validation và serializer.
4. Gắn route/middleware, session hooks, health và tài liệu OpenAPI tương ứng.
5. Tạo seed, `.env.example`, Dockerfile/Compose và hướng dẫn chạy backend chưa có UI mới.
6. Bổ sung test và script; khi triển khai bỏ ignore `tests/`, `package.json`, `package-lock.json` nhưng giữ ignore `.env`, storage, kết quả tải và `/ktpm-chatroom/`.

## 11. Kiểm thử và tiêu chí nghiệm thu

| Nhóm | Trường hợp bắt buộc |
| --- | --- |
| Migration | Database PostgreSQL trống tạo đủ tám bảng, FK/check/index; chạy deploy lần hai không đổi; schema và migration khớp |
| Seed | Chạy hai lần không trùng user/credential; không tác động database khác |
| Register | Hợp lệ, normalized username, Unicode password vượt 72 byte, sai kiểu/thiếu trường, hai request trùng username |
| Atomicity | Lỗi ghi credential làm rollback cả user; không có session hoặc event từ login thất bại |
| Login/session | Sai password, hai phiên cho một user, phiên expired/không tồn tại, Bearer sai định dạng, logout một phiên giữ phiên khác |
| Profile | UserDTO không lộ hash/path/token; giới hạn tên/status/presence; guest GET và invalid optional token |
| Presence | Logout/login đồng thời; phiên cuối hết hạn; trạng thái thủ công; disconnect chưa đồng nghĩa logout |
| Vòng đời | Thiếu DATABASE_URL dừng startup; HTTP/Prisma/pool đóng sạch; database lỗi không trả raw stack/credential |

Các lệnh sử dụng cho giai đoạn này (kết quả kiểm chứng cụ thể tại mục 13): `npm ci`, `npm run db:generate`, `npm run db:deploy`, `npm run seed`, `npm run test:unit`, `npm run test:integration`, `npm start`. Các lệnh migrate/seed/test phải dùng URL môi trường phát triển hoặc database test mới đã chỉ định.

- [x] Backend chạy độc lập với PostgreSQL và không còn phụ thuộc MySQL để phục vụ API mới.
- [x] API auth/profile, mã lỗi và OpenAPI thống nhất contract trong tài liệu.
- [x] Migration từ database trống và test của giai đoạn đều đạt; có bằng chứng chạy, không chỉ có dependency Jest.
- [x] Hook session/publisher và DTO chung sẵn sàng cho giai đoạn 2–3.
- [x] Ghi rõ phần chưa triển khai: nghiệp vụ phòng, file/avatar, socket và giao diện mới.

## 12. Bàn giao và giới hạn

Bàn giao schema/migration, quy trình dựng môi trường, seed demo, hợp đồng API, test và cấu trúc dependency cho [giai đoạn 2](02_PHONG_CHAT_VA_PHAN_QUYEN.md). Giai đoạn 3 nhận phần avatar, phát USER_UPDATED, đóng socket theo phiên và frontend lưu session.

Chưa có kết quả benchmark hoặc cam kết số người dùng đồng thời. Token DB còn được tra khi xác thực; không tự thêm cache. HTTP health chỉ phản ánh ứng dụng còn đáp ứng; không gọi đó là kiểm tra toàn bộ dependency. Các thay đổi cloud trong tài liệu cũ chỉ được xem xét sau khi base hoàn chỉnh và có số đo giai đoạn 4.

<a id="ket-qua-giai-doan-1"></a>

## 13. Báo cáo triển khai và kiểm chứng GĐ1 — 2026-12-06

Backend đã được thay từ MySQL/JWT/chat đôi sang PostgreSQL/session và API GĐ1. `createApp` chỉ nhận dependency, composition ở `src/dependencies.js`, entry/shutdown ở `src/server.js`. Controller không truy cập Prisma; service điều phối transaction qua repository. Các adapter/chat service/socket cũ đã loại khỏi runtime; `public/` cũ không được phục vụ. Không sửa `ktpm-chatroom`, không kết nối/reset database MySQL cũ.

Đã tạo schema tám bảng, migration `20261206090000_postgresql_base`, tám FK, mười check constraint và sáu index phục vụ workload ngoài PK/unique. Giữ UUID do ứng dụng sinh, epoch BigInt, bảng credential tách riêng và ordered attachment URL. Prisma CLI/client/adapter cùng bản 7.10.1; runtime pin Node.js 24.23.0 qua `.nvmrc`, dependency pin và lockfile được đưa lại vào Git.

Môi trường kiểm chứng: Node.js 24.23.0, PostgreSQL 16.16 chạy Docker, Prisma 7.10.1, Docker Engine 29.8.0. Dùng database mới `messenger_test`, `messenger_dev`, `messenger_phase1_smoke_test` trong container kiểm chứng riêng; không dùng URL từ `.env` cũ. Thư mục test file nằm riêng trong `/tmp`; GĐ1 chưa ghi file upload.

| Kiểm tra thực tế | Kết quả |
| --- | --- |
| `npm ci`, `npm run db:generate`, `npm ls --depth=0` | Thành công; CLI/client/adapter đúng 7.10.1, không thiếu dependency |
| `npm test` với URL/root test chỉ định | **128/128 test đạt**: 48 unit (3 suite), 80 integration (2 suite, gồm 55 API + 25 database) |
| Migration database trống, deploy lần hai | Tạo đủ tám bảng; lần sau không có migration chờ, checksum/lịch sử không đổi |
| Constraints và tính toàn vẹn | FK/cascade/restrict, unique, check trực tiếp trên PostgreSQL; membership bị xóa vẫn giữ sender history; transaction sai constraint rollback |
| Auth/profile/presence | Register đồng thời, lỗi ghi credential bằng trigger, multi-session, expiry, logout, khóa user khi login/logout cạnh tranh, DTO/lỗi không lộ dữ liệu nội bộ |
| Validation | Raw code point, mật khẩu 72 byte, sai kiểu/trường dư, NUL/UTF-16 sai, password chứa NUL hợp lệ, JSON quá lớn/URL encoding sai |
| Docker build và Compose config | Thành công; image chạy user `node`; migrate được bằng user này |
| Docker smoke trên database trống riêng | Health/register/login/me/PATCH/logout đạt; token sau logout bị từ chối |
| Vòng đời thực | SIGTERM đóng backend, Prisma và pool, container thoát 0; thiếu DATABASE_URL thoát 1 với thông báo không chứa credential |
| Seed CLI hai lần | Đạt: ba user/credential, giữ ID/hash, mật khẩu demo đúng, không có room/session |
| Schema/migration đối chiếu | `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` trả 0, `No difference detected`; check SQL được kiểm riêng bằng PostgreSQL integration |

Các script test/seed yêu cầu đích riêng: test dùng `TEST_DATABASE_URL` kết thúc `_test`, seed dùng `SEED_DATABASE_URL` kết thúc `_dev` và từ chối production. Cả hai kiểm `current_database()` khớp chính xác URL và `current_schema() = public` trước thao tác ghi; test kiểm lại trước reset. Seed chỉ upsert ba user demo/credential, giữ mật khẩu đã có, không tạo room/session. Cách dựng môi trường và thử API nằm trong [README](../../README.md); `.env` MySQL cũ cần được thay theo `.env.example` trước khi chạy base mới.

Kiểm tra dependency đã cập nhật các bản vá tương thích trong lockfile, gồm Prisma 7.10.1 và dependency HTTP/realtime liên quan. **Audit chưa sạch**: tại lần kiểm chứng, `npm audit --omit=dev` còn ba mục high (`prisma → @prisma/config → effect`) từ [advisory Effect](https://github.com/advisories/GHSA-7589-6fvf-x4pw); audit toàn bộ còn 22 mục (19 moderate, 3 high), gồm tooling Jest/glob/minimatch. Không dùng `audit fix --force` vì đề xuất đổi Prisma khỏi major 7 đã chốt. Các cảnh báo này cần theo dõi bản vá upstream; không coi test chức năng là bằng chứng loại bỏ advisory.

Nghiệp vụ phòng/quyền, tin nhắn, file/avatar, socket expiry timer, USER_UPDATED và giao diện mới vẫn thuộc GĐ2–3; Locust/baseline thuộc GĐ4. GĐ1 đã chuẩn bị hook `disconnectSession` và publisher injectable nhưng chưa phát sự kiện nghiệp vụ hoặc kết nối socket. Chưa đo tải và chưa có SLO.
