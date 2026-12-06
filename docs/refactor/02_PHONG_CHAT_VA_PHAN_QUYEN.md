# Giai đoạn 2 — Phòng chat, thành viên và phân quyền

**Trạng thái: HOÀN THÀNH GIAI ĐOẠN 2 — 2026-12-06.** Đã triển khai và kiểm chứng; xem [báo cáo nghiệm thu](#ket-qua-giai-doan-2). Hợp đồng TERM-032–045 được đăng ký trước khi sửa mã.

Đầu vào bắt buộc: hoàn thành [giai đoạn 1 — nền tảng, database và xác thực](01_NEN_TANG_DATABASE_VA_XAC_THUC.md). Đầu ra của giai đoạn này được sử dụng trong [giai đoạn 3 — nhắn tin, realtime và giao diện](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md), sau đó được kiểm tra xuyên hệ thống trong [giai đoạn 4 — kiểm thử tải và bàn giao](04_KIEM_THU_TAI_VA_BAN_GIAO.md).

## Bước bắt buộc trước khi triển khai

Đọc [Bảng tra cứu và quy tắc](00_TU_KHOA_VA_QUY_TAC.md#quy-trinh-giai-doan) cùng các quy tắc bắt buộc trước khi viết code. Ở đầu giai đoạn 2, review và bổ sung/chốt trong bảng tra cứu các mục cần cho rooms, membership, permissions/status, invites, lỗi, events và audience; ghi mapping giữa các tầng, tái sử dụng ID đã có và chỉ thêm ID khi thiếu. Chỉ chốt phần cần cho giai đoạn này.

Giai đoạn 2 đã bắt đầu; tên module và hợp đồng hiện hành được tra tại TERM-032–045 của bảng dùng chung. Quyết định nghiệp vụ, API và giá trị đã thống nhất vẫn phải giữ; chưa có hàng tra cứu không cho phép tự đổi yêu cầu.

Trước khi đóng giai đoạn, đối chiếu implementation và kết quả kiểm thử với bảng tra cứu; cập nhật các mục liên quan và lịch sử thay đổi nếu tên, mapping hoặc hợp đồng đã đổi.

## 1. Mục tiêu và giới hạn

Xây dựng đầy đủ nghiệp vụ phòng chat của `ktpm-chatroom` trên Node.js 24, JavaScript thuần CommonJS, Express 5, Prisma 7 và PostgreSQL 16. Người dùng có thể tạo phòng công khai hoặc riêng tư, tham gia bằng mã mời, quản lý thành viên, phân quyền và chuyển chủ phòng. Quyền phải được kiểm tra ở backend và nhất quán khi nhiều request diễn ra đồng thời.

Đây là base mới sử dụng database mới; không di chuyển dữ liệu DM cũ và không duy trì API `ChatBox` cũ. Schema, session PostgreSQL có hạn 24 giờ, validation, lỗi và cấu trúc ứng dụng kế thừa giai đoạn 1. Các tài liệu cải tiến cloud hiện có trong `docs` không phải yêu cầu triển khai của giai đoạn này.

### Thực hiện trong giai đoạn này

- Repository và service cho `chat_rooms`, `room_memberships`, các phép join/count cần thiết với `users`.
- REST API phòng, mã mời, danh sách thành viên, kick/ban/unban/mute/unmute, phân quyền và chuyển chủ.
- Phân biệt guest, user đã đăng nhập, thành viên đang tham gia, thành viên bị ban, người quản lý và chủ phòng.
- Transaction dùng chung transaction client; khóa theo phòng trước kiểm quyền và mutation.
- Domain event có payload và audience rõ ràng; inject publisher rỗng ở runtime và publisher spy trong test.
- Unit/API/integration test cho nghiệp vụ và cạnh tranh ghi. Không chờ giai đoạn 4 mới kiểm thử quyền.

### Bàn giao sang giai đoạn 3

- Nội dung tin nhắn, lịch sử, tìm kiếm, sửa/xóa tin nhắn và tải file đính kèm.
- Endpoint upload/download avatar phòng và người dùng; giai đoạn 2 trả `avatarUrl: null` khi chưa có avatar.
- Gắn publisher vào Socket.IO, quản lý kết nối theo user/session và phát event tới client.
- UI phong cách Discord bằng HTML/CSS/JavaScript modules, bao gồm giao diện nhập mã mời và các màn hình quản lý quyền.
- Xóa file vật lý khi xóa phòng; giai đoạn 2 phải chuẩn bị hợp đồng cleanup để giai đoạn 3 bổ sung đầy đủ.

## 2. Mã tham chiếu và các điều chỉnh có chủ đích

Đọc hành vi từ implementation sau, không chỉ từ README hoặc tài liệu dự tính:

| Phần | Mã nguồn tham chiếu |
| --- | --- |
| API phòng và invite | [ChatRoomController.java](../../ktpm-chatroom/src/main/java/dev/ktpm/api/ChatRoomController.java) |
| Nghiệp vụ phòng | [ChatRoomService.java](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/service/ChatRoomService.java) |
| API thành viên | [RoomMemberController.java](../../ktpm-chatroom/src/main/java/dev/ktpm/api/RoomMemberController.java) |
| Moderation, quyền, chuyển chủ | [RoomMemberService.java](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/service/RoomMemberService.java) |
| 8 bit quyền | [RoomPermissions.java](../../ktpm-chatroom/src/main/java/dev/ktpm/consts/RoomPermissions.java) |
| Trạng thái mute/ban | [RoomMemberPunishStatus.java](../../ktpm-chatroom/src/main/java/dev/ktpm/consts/RoomMemberPunishStatus.java) |
| Model membership | [RoomMembership.java](../../ktpm-chatroom/src/main/java/dev/ktpm/model/RoomMembership.java) |
| Bảng và tên cột phòng | [ChatRoomEntity.java](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/jpa/entities/ChatRoomEntity.java) |
| Bảng membership và khóa kép | [RoomMembershipEntity.java](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/jpa/entities/RoomMembershipEntity.java), [RoomMembershipId.java](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/jpa/entities/RoomMembershipId.java) |
| Tập event và audience | [RealtimeEventType.java](../../ktpm-chatroom/src/main/java/dev/ktpm/consts/RealtimeEventType.java), [SSEventDispatcher.java](../../ktpm-chatroom/src/main/java/dev/ktpm/api/SSEventDispatcher.java) |

Giữ nghiệp vụ của bản tham chiếu, đồng thời thực hiện các điều chỉnh đã chọn cho dự án Node.js:

- DTO thống nhất camelCase, ID công khai dùng `id`, `roomId`, `userId`, không sao chép sự trộn lẫn snake_case/camelCase của Java.
- Kết quả HTTP dùng `{ "data": ... }`; lỗi dùng `{ "error": { "code": "...", "message": "..." } }`. Không dùng thông báo lỗi để suy ra HTTP status.
- Base dùng Socket.IO ở giai đoạn 3; payload event là object JSON, không stringify JSON thành chuỗi lần thứ hai như SSE Java.
- PostgreSQL có FK, unique constraint và index theo giai đoạn 1; thao tác nhiều repository dùng một transaction ở service.
- Bổ sung kiểm tra ban cho overview/read của user đã xác thực; bản Java chưa kiểm tra đồng đều giữa overview và history.
- Mã mời trả link UI `/?invite=<code>`. API `/api/chatrooms/invite/:code` vẫn phục vụ preview JSON.

## 3. Đầu vào kỹ thuật và mô hình dữ liệu

Giai đoạn 1 phải cung cấp database mới với đủ 8 bảng theo bản tham chiếu, Prisma Client đã generate, cấu hình môi trường, factory tạo app có dependency injection, middleware session và error handler. Giai đoạn 2 sử dụng trực tiếp schema này, không dựng database hoặc một bộ ID riêng.

Các bảng liên quan trực tiếp:

| Bảng vật lý | Dữ liệu và ràng buộc sử dụng |
| --- | --- |
| `users` | UUID người dùng tồn tại; lấy dữ liệu cần cho `UserDTO`, không đọc/trả credential. |
| `chat_rooms` | `uuid`, `owner_uuid`, `name`, `motd`, `avatar_path`, `created_at`, `is_public`, `invite_code`; `invite_code` unique khi khác null. |
| `room_memberships` | Khóa kép `(room_uuid, user_uuid)`; `joined_at`, `permission_bits`, `status_bits`, `is_in_room`; FK tới phòng và user. |
| Các bảng message/attachment đã được tạo ở giai đoạn 1 | Chuẩn bị thứ tự cascade/xóa dữ liệu khi xóa phòng; nghiệp vụ tạo message/file hoàn thiện ở giai đoạn 3. |

Prisma field dùng camelCase và `@map`/`@@map` để giữ tên bảng/cột theo bản tham chiếu. UUID lưu bằng kiểu UUID của PostgreSQL. `created_at`, `joined_at` lưu `BIGINT` epoch milliseconds; khi serialize phải kiểm tra khả năng biểu diễn an toàn bằng JavaScript Number rồi chuyển sang Number. Không trả trực tiếp `BigInt` vào JSON.

Tối thiểu cần sử dụng index hỗ trợ `chat_rooms(is_public, created_at, uuid)`, `room_memberships(user_uuid, is_in_room, room_uuid)` và `room_memberships(room_uuid, is_in_room, joined_at, user_uuid)` đã thống nhất ở giai đoạn 1. `memberCount` chỉ đếm `is_in_room = true`, không đếm bản ghi giữ lại cho ban. Các trường quyền và trạng thái không được sửa trực tiếp qua DTO phòng.

## 4. DTO, validation và lỗi

### 4.1. DTO dùng chung

```text
UserDTO = {
  id, username, displayName, avatarUrl, presence, statusText
}

RoomDTO = {
  id, ownerId, name, motd, avatarUrl, createdAt,
  isPublic, inviteCode, memberCount
}

MembershipDTO = {
  roomId, userId, joinedAt, permissionBits,
  statusBits, isInRoom, user: UserDTO
}

RoomOverviewDTO = {
  ...RoomDTO,
  members: UserDTO[],
  viewerMembership: MembershipDTO | null
}
```

`RoomOverviewDTO.members` chứa tối đa 50 thành viên đang tham gia, theo `joinedAt ASC, userId ASC`; số tổng vẫn nằm trong `memberCount`. API members cung cấp danh sách membership đầy đủ cho người có quyền truy cập. `viewerMembership` chỉ là membership của chính requester đang tham gia; guest hoặc người ngoài nhận null. Không đưa membership, permission bits hay thông tin ban của người khác vào preview guest.

`inviteCode` trả null nếu requester không có `MANAGE_ROOM`, kể cả trong event phát cho cả phòng. Không để Prisma include hoặc object spread vô tình đưa mã mời vào public listing, preview hoặc DTO dành cho thành viên thường. Chủ phòng có quyền xem mã; create trả mã của phòng vừa tạo; reset trả mã mới trực tiếp cho actor hợp lệ. Public room luôn có `inviteCode: null`.

### 4.2. Dữ liệu đầu vào

| Trường | Quy tắc |
| --- | --- |
| `:id`, `:userId`, `newOwnerId` | UUID hợp lệ; không nhận integer cũ, null hay chuỗi UUID sai dạng. |
| `name` | String, tối đa 64 Unicode code points trên giá trị raw; sau trim phải còn ít nhất 1 code point. |
| `motd` | String, tối đa 512 Unicode code points trên giá trị raw rồi mới trim; create thiếu thì `""`; PATCH thiếu thì giữ nguyên. |
| `isPublic` | Boolean thật; create thiếu mặc định true; không ép `"false"` thành true. Giai đoạn này không có chức năng đổi public/private sau khi tạo, phù hợp service tham chiếu. |
| `inviteCode` | Nếu cung cấp phải là string, raw tối đa 32 code points; sau trim, chuỗi rỗng ở create/reset tương đương yêu cầu tự sinh; mã không rỗng phải khớp `[A-Za-z0-9_-]{4,32}`. Phân biệt hoa/thường. |
| `silentLeave` | Boolean thật; thiếu mặc định false. |
| `reason` | Optional string, raw tối đa 512 Unicode code points rồi mới trim; thiếu/rỗng chuẩn hóa null. |
| `permissionBits` | Integer trong `[0,255]`, không có bit ngoài `ALL`; từ chối float, chuỗi số, số âm. |
| `:action` | Chỉ `kick`, `ban`, `unban`, `mute`, `unmute`. |
| `limit` | Listing/mine: thiếu mặc định 50, integer từ 1 đến 100; sai kiểu, âm, 0 hoặc lớn hơn 100 trả 400. |

Public room không dùng mã mời. Nếu create public room có `inviteCode` không rỗng, trả lỗi validation thay vì âm thầm bỏ qua. PATCH phòng chỉ nhận `name`, `motd` và phải có ít nhất một field; các field như `ownerId`, `permissionBits`, `isPublic`, `avatarUrl` bị từ chối. Quy ước field thiếu/null và field không được hỗ trợ phải nhất quán với validation giai đoạn 1.

Giới hạn ký tự dùng cùng hàm đếm Unicode code points với giai đoạn 1 và 3, không dùng UTF-16 `.length` ở chỗ này rồi đếm kiểu khác ở UI. Kiểm giới hạn tối đa trên chuỗi raw trước trim; kiểm độ dài tối thiểu và pattern trên giá trị đã trim. Không bỏ qua dữ liệu vượt giới hạn chỉ vì phần dư là khoảng trắng. Mã mời hợp lệ cuối cùng chỉ dùng ASCII theo pattern.

### 4.3. Mã lỗi tối thiểu

| HTTP | Ví dụ `error.code` | Trường hợp |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR`, `INVALID_ACTION` | Body/query/UUID sai, unknown bits, tự tác động trong moderation, chuyển chủ cho chính mình. |
| 401 | `SESSION_REQUIRED`, `SESSION_INVALID`, `SESSION_EXPIRED` | Mutation không có session; session sai/bị revoke; session hết hạn. |
| 403 | `ROOM_ACCESS_DENIED`, `ROOM_BANNED`, `PERMISSION_DENIED`, `OWNER_PROTECTED`, `OWNER_CANNOT_LEAVE` | Không đủ quyền hoặc vi phạm bảo vệ chủ phòng. |
| 404 | `ROOM_NOT_FOUND`, `USER_NOT_FOUND`, `INVITE_NOT_FOUND`, `MEMBER_NOT_FOUND` | Tài nguyên không tồn tại. |
| 409 | `ALREADY_JOINED`, `ALREADY_BANNED`, `NOT_BANNED`, `INVITE_CODE_TAKEN` | Trạng thái hoặc unique constraint xung đột. |
| 500 | `INTERNAL_ERROR` | Lỗi ngoài dự kiến; log có ngữ cảnh server, response không lộ SQL/stack/đường dẫn nội bộ. |
| 503 | `TRANSACTION_RETRY_EXHAUSTED` | Lỗi deadlock/serialization vẫn còn sau tối đa 3 lần thực thi transaction; không trả thành công giả. |

User không phải thành viên của private room nhận 403 khi yêu cầu overview hoặc danh sách thành viên; không trả DTO riêng tư kèm lỗi. Guest không có token được đọc public endpoints; nếu đã gửi Bearer token thì token không hợp lệ vẫn trả 401, không âm thầm hạ xuống guest.

## 5. REST API cần triển khai

Tất cả route dùng đường dẫn nhóm `/api/chatrooms` như Java. Xác thực mutation bằng `Authorization: Bearer <sessionId>`; session được kiểm tra ở mỗi request. Bảng ghi phần nằm trong `data`; lỗi tuân theo mục 4.3.

| Method và route | Auth/quyền | Body/query | Status và `data` |
| --- | --- | --- | --- |
| `POST /api/chatrooms` | Session hợp lệ | `{name, motd?, isPublic?, inviteCode?}` | 201, `{...RoomDTO, inviteLink}`. |
| `GET /api/chatrooms/listing` | Guest được phép | `?limit=50` | 200, `RoomDTO[]` public, mã mời null. |
| `GET /api/chatrooms/mine` | Session hợp lệ | `?limit=50` | 200, `RoomDTO[]` có membership đang tham gia; mã chỉ hiện cho manager. |
| `GET /api/chatrooms/:id/overview` | Guest được đọc public; private cần active membership | Không body | 200, `RoomOverviewDTO`. |
| `PATCH /api/chatrooms/:id` | Active member có `MANAGE_ROOM` | `{name?, motd?}` | 200, `RoomDTO` theo quyền actor. |
| `DELETE /api/chatrooms/:id` | Chỉ chủ phòng | Không body | 200, `{}`. |
| `GET /api/chatrooms/invite/:code` | Guest được phép | Không body | 200, `RoomOverviewDTO` chỉ metadata: `members: []`, `viewerMembership: null`, `inviteCode: null`. |
| `POST /api/chatrooms/invite/:code/join` | Session hợp lệ, không bị ban | Không body | 200, `MembershipDTO`. |
| `POST /api/chatrooms/:id/join` | Session hợp lệ, không bị ban | `{inviteCode?}` | 200, `MembershipDTO`. |
| `POST /api/chatrooms/:id/leave` | Active member, không phải chủ phòng | `{silentLeave?, reason?}` | 200, `{}`. |
| `POST /api/chatrooms/:id/invite-code` | `MANAGE_ROOM`, phòng private | `{inviteCode?}` | 200, `{inviteCode, inviteLink}`. |
| `GET /api/chatrooms/:id/members` | Active member | Không body | 200, `MembershipDTO[]`, có lọc ban theo quyền. |
| `POST /api/chatrooms/:id/members/:userId/:action` | Quyền tương ứng và kiểm bảo vệ target | `{reason?}` | 200, `{}`. |
| `PUT /api/chatrooms/:id/members/:userId/permissions` | `GRANT_PERMISSIONS`, có giới hạn | `{permissionBits}` | 200, `MembershipDTO` mới của target. |
| `POST /api/chatrooms/:id/transfer-ownership` | Chỉ chủ phòng | `{newOwnerId}` | 200, `RoomDTO` theo quyền actor sau chuyển chủ. |

`inviteLink` có dạng `/?invite=<mã đã encode>` và là null với public room. Link chỉ là dữ liệu ở giai đoạn 2; UI giai đoạn 3 mới thực hiện preview → login nếu cần → join. Preview không tự join và không cấp quyền đọc lịch sử private room.

Listing và mine sắp xếp ổn định theo `createdAt DESC, id ASC`; không có offset/cursor mới ngoài limit trong giai đoạn này. `members` sắp `joinedAt ASC, userId ASC`. Dùng select/include hoặc batch query để tránh một truy vấn user/count cho từng phòng hoặc từng thành viên; tránh tối ưu bằng cache trước khi có baseline.

## 6. Quyền, trạng thái và bất biến

### 6.1. Tám bit quyền

| Tên | Giá trị | Hành vi |
| --- | --- | --- |
| `SEND_MESSAGES` | `1 << 0 = 1` | Gửi tin; service message giai đoạn 3 sử dụng. |
| `EDIT_MESSAGES` | `1 << 1 = 2` | Sửa tin của chính mình; không cho sửa tin người khác. |
| `DELETE_MESSAGES` | `1 << 2 = 4` | Xóa tin người khác; chủ tin vẫn có quyền xóa tin của mình khi đang trong phòng. |
| `KICK_MEMBERS` | `1 << 3 = 8` | Kick thành viên. |
| `BAN_MEMBERS` | `1 << 4 = 16` | Ban/unban; được xem các membership ban trong API members. |
| `MANAGE_ROOM` | `1 << 5 = 32` | Sửa tên/MOTD, xem/reset invite và quản lý avatar ở giai đoạn 3. |
| `MUTE_MEMBERS` | `1 << 6 = 64` | Mute/unmute. |
| `GRANT_PERMISSIONS` | `1 << 7 = 128` | Quản lý permission bits, với các giới hạn bên dưới. |

`ALL = 255`; `DEFAULT_MEMBER = SEND_MESSAGES | EDIT_MESSAGES = 3`. Kiểm `can(bits, required)` bằng `(bits & required) === required`. Có `ALL` không tự biến thành chủ phòng: xóa phòng và chuyển chủ vẫn kiểm `ownerId`.

Người tạo phòng được tạo membership cùng transaction với `permissionBits = 255`, `statusBits = 0`, `isInRoom = true`, `joinedAt = createdAt`. Người join mới có quyền 3 và trạng thái 0. Bất biến sau commit: chủ phòng tồn tại, đang tham gia, không bị ban/mute, có `ALL`.

### 6.2. Trạng thái

| Tên | Giá trị | Ý nghĩa |
| --- | --- | --- |
| `NONE` | 0 | Bình thường. |
| `MUTED` | 1 | Cấm gửi và sửa tin; vẫn được đọc nếu có quyền đọc. |
| `BANNED` | 2 | Bị chặn tham gia và đọc nội dung với tài khoản đó; membership giữ lại, `isInRoom = false`. |

`statusBits` chỉ do service quản lý. Ban có thể giữ bit mute đã tồn tại; luôn tắt `isInRoom`. Không dùng `isInRoom = false` đơn lẻ để kết luận user được phép join: phải kiểm bit ban trước. Chỉ active membership mới được dùng để cấp quyền; bản ghi ban không có quyền quản trị dù vẫn lưu permission bits cũ.

Public content vẫn đọc được khi truy cập ẩn danh. Ban tài khoản không phải cơ chế giữ bí mật nội dung public; private room mới yêu cầu membership để đọc. User đã gửi session và đang bị ban phải nhận lỗi, không được fallback thành guest.

### 6.3. Hành vi cần giữ

1. **Tạo phòng:** validate tên/MOTD; private room có mã hợp lệ unique, tự sinh bằng nguồn ngẫu nhiên mật mã nếu thiếu; public không có mã. Ghi phòng và owner membership nguyên tử.
2. **Join:** user phải tồn tại, không bị ban; private cần mã hiện tại, public không cần. Membership đang active trả 409; không tạo trùng và không phát thêm event join. Bản ghi inactive không ban, nếu có, được kích hoạt lại theo quy tắc đã lưu; leave/kick bình thường xóa record nên lần join mới dùng quyền mặc định và thời gian join mới.
3. **Leave:** chỉ thành viên active; owner phải chuyển chủ hoặc xóa phòng trước. Xóa membership; reason chỉ dùng cho event, không tạo bảng audit mới. `silentLeave = true` chỉ thông báo tới chính user rời phòng ở mọi session của họ, reason null; false thông báo cả thành viên còn lại và user rời phòng.
4. **Invite:** mã chỉ dành cho private room. Reset làm mã cũ ngừng preview/join ngay sau commit. Mã custom bị trùng trả 409, không tự đổi sang mã ngẫu nhiên. Reset với mã hiện tại cũng trả `INVITE_CODE_TAKEN`, phù hợp kiểm unique của bản tham chiếu. Không phát mã mời mới cho thành viên không có `MANAGE_ROOM`.
5. **Overview:** guest được metadata và tối đa 50 user của public room; private cần active membership. Requester đã xác thực bị ban bị từ chối. Preview bằng invite chỉ trả metadata, ownerId/memberCount và avatar URL nếu có; không trả members hay mã mời trong DTO.
6. **Danh sách thành viên:** user thường chỉ thấy membership đang active. Người có `BAN_MEMBERS` thấy thêm bản ghi ban để có thể unban. Không trả tất cả user hệ thống khi phòng chưa có thành viên phù hợp.
7. **Xóa phòng:** chỉ owner. Chụp danh sách active user và tài nguyên cleanup trước xóa; xóa toàn bộ dữ liệu con của phòng, bao gồm membership ban. Phòng đã xóa không thể join/reset/chuyển chủ hoặc tiếp tục nhận message ở giai đoạn 3.

### 6.4. Moderation và cấp quyền

Mọi action yêu cầu actor active, có bit tương ứng, target khác actor và target không phải owner. Actor không phải owner không được tác động lên một admin khác, tức target có `GRANT_PERMISSIONS`. Quy tắc này áp dụng cả moderation và set permissions, không chỉ thao tác ban.

| Action | Quyền | Chuyển trạng thái |
| --- | --- | --- |
| Kick | `KICK_MEMBERS` | Target phải active; xóa membership; có thể join lại nếu public hoặc còn mã mời. |
| Ban | `BAN_MEMBERS` | Target user phải tồn tại; cho phép ban trước khi từng join. Giữ/tạo membership với `BANNED`, `isInRoom = false`; đã ban trả 409. |
| Unban | `BAN_MEMBERS` | Phải có bản ghi ban; xóa membership; user tự join lại, không tự trở thành active member. |
| Mute | `MUTE_MEMBERS` | Target active; bật bit `MUTED`; gọi lại khi đã mute không làm thay đổi dữ liệu. |
| Unmute | `MUTE_MEMBERS` | Target active; tắt bit `MUTED`; gọi lại khi đã unmute không làm thay đổi dữ liệu. |

Set permissions thay toàn bộ mask, không phải XOR hay thêm bit. Target phải active. Chủ phòng có thể cấp bất kỳ mask `[0,255]` cho target hợp lệ. Admin không phải owner không được cấp `GRANT_PERMISSIONS`, không được cấp bit bản thân không có, không được sửa chính mình hoặc một admin khác. Không chấp nhận unknown bits rồi âm thầm mask bỏ.

Mute/unmute lặp lại có thể trả 200 theo tính chất no-op; chỉ phát event nếu trạng thái thực sự đổi. Việc giới hạn event này là lựa chọn của base Node.js nhằm không tạo thông báo giả cho một thay đổi không xảy ra.

### 6.5. Chuyển chủ

Chỉ owner hiện tại được chuyển cho một active member khác. Trong cùng transaction: đổi `owner_uuid`; cấp `ALL` cho chủ mới và xóa các status punishment của họ; đưa chủ cũ về `DEFAULT_MEMBER` và giữ active. User bị ban/inactive không thể làm chủ mới. Sau commit chủ cũ có thể leave; trước commit mọi operation khác trên phòng phải đợi lock.

Không tự chọn ngẫu nhiên chủ mới khi owner leave. Không cho quyền `MANAGE_ROOM` hay `GRANT_PERMISSIONS` thay thế kiểm `ownerId` của transfer/delete. Đổi chủ là một thao tác nguyên tử; lỗi giữa chừng không được để phòng đổi owner mà membership/quyền chưa đổi.

## 7. Transaction, khóa và xử lý cạnh tranh

### 7.1. Thứ tự thực hiện

Với mutation trên phòng đã tồn tại, sử dụng một Prisma interactive transaction và thực hiện đúng thứ tự:

1. Dùng transaction client chạy truy vấn tham số hóa `SELECT ... FROM chat_rooms WHERE uuid = ... FOR UPDATE`.
2. Nếu phòng không tồn tại, trả lỗi domain; không tiếp tục với membership cũ.
3. Đọc actor/target membership bằng cùng transaction client, rồi kiểm quyền, trạng thái ban/mute và điều kiện action.
4. Ghi mọi thay đổi room/membership và lấy DTO/audience/cleanup descriptor cần thiết.
5. Commit; chỉ sau commit mới gọi publisher hoặc thực hiện cleanup file.

Tất cả mutation room/member, và message/avatar ở giai đoạn 3, phải theo cùng quy tắc lock phòng. Read kiểm quyền rồi ghi ở repository khác ngoài transaction sẽ bỏ qua bảo vệ này. Room create chưa có row để lock: tạo room + owner membership trong transaction, dựa vào unique invite và FK cho cạnh tranh liên quan.

Chính sách khóa theo phòng cố ý tuần tự hóa mutation trong một phòng để base dễ kiểm chứng. Không thêm Redis lock hoặc queue trong giai đoạn này. Đo chi phí của lựa chọn này ở giai đoạn 4, đặc biệt workload nhiều user cùng một phòng.

### 7.2. Các race phải giải quyết

- Hai join cùng user/phòng: một thành công, request còn lại nhận `ALREADY_JOINED`; chỉ có một membership và một event join.
- Ban đồng thời join: theo thứ tự lock, kết quả cuối phải là bản ghi ban hoặc join bị chặn; không có active membership mang trạng thái ban.
- Transfer đồng thời leave/kick: owner mới luôn active và có `ALL`; không được kick owner hoặc để owner rời mà phòng vẫn tồn tại.
- Reset mã đồng thời join: lấy room từ mã để tìm ID, sau đó lock room và **kiểm lại mã hiện tại** trong transaction trước join. Không dùng kết quả lookup cũ làm quyền join.
- Xóa phòng đồng thời mutation: mutation nào lock sau khi phòng bị xóa nhận `ROOM_NOT_FOUND`; không tạo membership/file/message mồ côi.
- Hai phòng tạo/reset cùng custom invite: unique constraint là lớp bảo vệ cuối; map lỗi Prisma constraint sang 409, không chỉ dựa vào `findUnique` trước write.

Chỉ retry lỗi deadlock/serialization được nhận diện từ Prisma/PostgreSQL, tối đa **3 lần tổng cộng**, rollback transaction cũ trước khi thử lại; hết số lần trả 503 `TRANSACTION_RETRY_EXHAUSTED`. UUID và timestamp của một command được chuẩn bị trước và giữ nguyên qua retry. Không retry validation, 401/403/404, unique conflict hoặc lỗi I/O/publisher. Với mã tự sinh bị trùng, thử tối đa 3 ứng viên như một nhánh riêng của create/reset; mỗi ứng viên có tối đa 3 lần thực thi transaction (trần 9), giữ ID/time của command. Custom code chỉ thử một ứng viên và không tự sinh thay thế. Không lồng cơ chế retry khiến số lần thực tế không có giới hạn.

Publisher và thao tác filesystem không được đặt trong callback transaction có retry, tránh phát event/xóa file nhiều lần. Nếu publisher thất bại sau commit, ghi lỗi có type/roomId và giữ kết quả mutation đã commit; client đồng bộ lại bằng REST. Base chưa có outbox/replay nên tài liệu không được hứa event bền vững qua crash.

### 7.3. Chuẩn bị xóa tài nguyên cho giai đoạn 3

`deleteRoom` phải thiết kế để lấy được danh sách asset/attachment và avatar cần xóa trước khi dữ liệu bị cascade. Giai đoạn 2 dùng cleanup adapter rỗng; với dữ liệu chỉ do giai đoạn 1–2 tạo thì danh sách file rỗng. Giai đoạn 3 thay adapter để xóa file sau commit và xử lý file không tồn tại theo cách idempotent.

Không gọi repository xóa hết dữ liệu trước rồi yêu cầu storage tự truy ngược bảng đã mất. Giai đoạn 3 phải mở rộng bài test xóa phòng chứa file/avatar/message, không chỉ dựa vào test xóa phòng trống ở giai đoạn 2.

## 8. Publisher và hợp đồng event

Tập tên event dùng chung có đúng 16 giá trị như enum tham chiếu:

```text
CONNECTED
MESSAGE_CREATED, MESSAGE_EDITED, MESSAGE_DELETED
MEMBER_JOINED, MEMBER_LEFT, MEMBER_KICKED, MEMBER_BANNED, MEMBER_UNBANNED
MEMBER_MUTED, MEMBER_UNMUTED, MEMBER_PERMISSIONS_CHANGED
OWNER_TRANSFERRED, ROOM_UPDATED, ROOM_DELETED, USER_UPDATED
```

Giai đoạn 2 xây 11 event room/member; các event connection, message, user được nối ở giai đoạn 3 theo contract đã đặt ở giai đoạn 1. Không viết lại các chuỗi tên event ở nhiều controller.

### 8.1. Interface nội bộ

Thiết kế dependency `publisher.publish(record)` nhận record nội bộ:

```text
{
  type: EventType,
  payload: object,
  audience:
    { kind: "room", roomId, extraUserIds: UUID[] }
    hoặc { kind: "users", userIds: UUID[] }
}
```

Service quyết định event và audience, controller chỉ xử lý HTTP. Transaction trả danh sách record cần phát; publish sau khi commit thành công. Publisher test spy lưu record để kiểm type/payload/audience và thứ tự commit. Publisher runtime giai đoạn 2 là no-op, không import Socket.IO và không cần server socket để API hoạt động.

Giai đoạn 3 hiện thực `kind: "room"` bằng truy vấn membership đang active sau commit, hợp với `extraUserIds`, khử trùng, rồi gửi tới các kết nối còn session hợp lệ. `kind: "users"` dùng ID đã chỉ định, không query lại membership của phòng đã xóa. Wire event gửi client chỉ gồm `{type, payload}`; audience không lộ cho client.

### 8.2. Payload và người nhận

| Type | Payload object | Audience |
| --- | --- | --- |
| `MEMBER_JOINED` | `{roomId, user: UserDTO}` | Thành viên active sau commit, gồm người mới join. |
| `MEMBER_LEFT` | `{roomId, user: UserDTO, reason}` | Leave thường: room + user vừa rời; silent leave: chỉ user vừa rời, reason null. |
| `MEMBER_KICKED` | `{roomId, userId, actorId, reason}` | Room + target, dù target đã mất membership. |
| `MEMBER_BANNED` | `{roomId, userId, actorId, reason}` | Room + target, kể cả target trước đó chưa vào phòng. |
| `MEMBER_UNBANNED` | `{roomId, userId, actorId, reason}` | Room + target; target chưa tự trở lại active. |
| `MEMBER_MUTED` / `MEMBER_UNMUTED` | `{roomId, userId, actorId, reason}` | Room + target, khử trùng target nếu còn active. |
| `MEMBER_PERMISSIONS_CHANGED` | `{roomId, userId, actorId, permissionBits}` | Room + target; các session của target đều nhận quyền mới. |
| `OWNER_TRANSFERRED` | `{roomId, oldOwnerId, newOwnerId}` | Room sau commit; chủ cũ và chủ mới vẫn active. |
| `ROOM_UPDATED` | `RoomDTO` với `inviteCode: null` | Room; DTO dùng chung cho mọi người nhận, không lộ mã mời. |
| `ROOM_DELETED` | `{roomId}` | Snapshot ID active member lấy trước khi xóa, gồm owner. |

Reset invite trả mã cho actor qua HTTP; không phát `ROOM_UPDATED` chứa mã mới cho cả phòng. Nếu UI manager ở session khác cần mã hiện tại, gọi lại overview bằng session hợp lệ. Chuyển chủ phát `OWNER_TRANSFERRED`; UI giai đoạn 3 tải lại overview/members để cập nhật các mask đã đổi.

Không query active recipients của `ROOM_DELETED` sau xóa: cascade đã loại toàn bộ membership. Không quên target của kick/ban/leave. Không đưa reason của silent leave vào event broadcast hoặc payload riêng. Event chưa phát khi transaction rollback; request bị từ chối không tạo event.

## 9. Trình tự thực hiện

1. **Khóa contract:** đối chiếu mục 4–8 với contract giai đoạn 1/3; tạo hằng permission/status/action, validator DTO và mapping lỗi. Bổ sung ví dụ request/response vào OpenAPI của base mới.
2. **Repository:** cài read/select/count/batch lookup, lock row dùng transaction client, unique invite và CRUD membership; test FK/unique/index tồn tại trên migration mới.
3. **Room service:** create/list/mine/overview, invite preview/reset, join/leave/delete; transaction trả event/cleanup descriptor. Tách DTO có mask invite khỏi model lưu trữ.
4. **Member service:** list/moderate/set permissions/transfer; dùng chung helper kiểm active/permission/protected target và lock room.
5. **HTTP wiring:** đặt route tĩnh listing/mine/invite đúng thứ tự, dùng middleware optional/required session theo từng route; body parser/validation/error handler của giai đoạn 1.
6. **Publisher no-op và spy:** kiểm audience/xuất bản sau commit, bao gồm silent leave/delete. Không gắn transport ở giai đoạn này.
7. **Kiểm thử:** unit → HTTP → PostgreSQL integration/concurrency; sửa invariant/contract trước bàn giao. Chỉ chạy trên database test riêng đã cấu hình.
8. **Bàn giao:** cập nhật hướng dẫn chạy API và danh sách phần chờ giai đoạn 3; ghi kết quả thực chạy, lỗi còn lại và điều kiện môi trường.

Mỗi bước hoàn thành phải giữ backend khởi động được. Giai đoạn này chưa có UI hoàn chỉnh; dùng HTTP client và tests để review kết quả cụ thể.

## 10. Kiểm thử và tiêu chí hoàn thành

### 10.1. Bộ tình huống bắt buộc

| Nhóm | Tình huống cần có |
| --- | --- |
| DTO/validation | UUID sai, type boolean sai, field không hỗ trợ, room name rỗng/quá dài, emoji/code points, raw vượt max dù sau trim hợp lệ, motd biên 512, limit mặc định/biên/sai, permission mask âm/256/string. |
| Tạo phòng | Public/private; owner membership nguyên tử; mã tự sinh/custom; trùng mã; lỗi giữa insert room và insert membership rollback cả hai. |
| Read/guest | Listing chỉ public; mine chỉ active; private overview bị chặn; preview invite không lộ members/code; mã chỉ manager thấy; user banned không đọc overview. |
| Join/invite | Guest không join; public join; private sai/thiếu/đúng mã; mã cũ sau reset thất bại; duplicate join 409 không duplicate event; user banned không rejoin. |
| Leave/kick | Owner không leave; user thường leave rồi join lại có default bits; kick cho phép rejoin; target không active; silent leave chỉ có audience self. |
| Ban/unban | Ban active và user chưa từng join; ban duplicate; unban không ban; giữ record ban qua mọi đường join; unban xóa record và không tự join. |
| Mute | Mute/unmute đúng bit, không làm mất ban hoặc bits khác; no-op không event; fixture bàn giao để giai đoạn 3 kiểm mute chặn send/edit. |
| Phân quyền | Actor thiếu quyền; self/owner target; admin không đụng admin khác; admin không cấp bit mình thiếu; chỉ owner cấp admin; mask thay toàn bộ. |
| Chuyển chủ | Chỉ owner; target active khác mình; chủ mới ALL/status 0; chủ cũ default; fail giữa transaction không đổi một phần; owner protection theo ownerId mới. |
| Xóa phòng | Chỉ owner; xóa memberships active/ban, children theo FK; snapshot audience không rỗng; request sau xóa 404; cleanup/publisher chỉ sau commit. |
| Session | Mutation thiếu/sai/hết hạn/revoked session; public endpoint có token sai vẫn 401; credential/sessionId không xuất hiện trong DTO/event/log. |
| Cạnh tranh | Join/join, join/ban, reset/join, transfer/leave, transfer/kick, delete/join; hai transaction thật trên PostgreSQL, không mô phỏng hoàn toàn bằng mock. |
| Event | Đúng type, payload object, không lộ invite, union target và khử trùng, rollback không publish, deadlock retry không publish hai lần. |

Các bài concurrency dùng connection/transaction độc lập và barrier có kiểm soát, có timeout; tránh test chỉ chạy tuần tự rồi tự gọi đó là concurrent. Test policy/DTO dùng unit test; test lock/FK/unique cần PostgreSQL thật. Không dùng database người dùng hoặc tự reset database development để chạy test.

### 10.2. Các lệnh kiểm chứng

Các suite đã triển khai: `tests/unit/roomPolicy.test.js`, `tests/unit/roomEvents.test.js`, `tests/unit/roomServices.test.js`, `tests/integration/rooms.test.js`, `tests/integration/roomConcurrency.test.js`. Dùng script GĐ1; kết quả chạy thực tế ghi ở mục 12. Bảo đảm URL migration/test trỏ đúng database riêng trước khi sử dụng.

```bash
# Sau khi đã chọn database development mới và hoàn tất cấu hình giai đoạn 1.
npm run db:deploy
npm run db:generate

# Cần TEST_DATABASE_URL và TEST_UPLOAD_ROOT riêng cho integration.
npm run test:unit -- --runInBand
npm run test:integration -- --runInBand
```

Integration suite phải lấy URL database test từ cấu hình test của giai đoạn 1 và từ chối database thiếu dấu hiệu test đã quy ước. Migration/deploy không đồng nghĩa seed fixture; fixture test do suite quản lý. Không đưa lệnh reset/drop database development vào hướng dẫn nghiệm thu.

### 10.3. Definition of Done

- [x] Mọi route mục 5 có validation, auth, status/error code và OpenAPI khớp implementation.
- [x] Tạo/xóa/join/moderation/transfer chạy với một transaction service; mọi mutation phòng hiện hữu lock room trước kiểm quyền và write.
- [x] Chứng minh owner invariant, ban invariant, unique invite/membership bằng integration tests trên database mới.
- [x] Guest/public/private/ban và điều kiện xem invite được kiểm tra ở backend; DTO không lộ đường dẫn file/session/credential.
- [x] Có đủ 8 permission bits và 2 status bits; không phát sinh hệ role cứng khác thay thế bitmask của reference.
- [x] Silent leave, ban trước join, unban cần join lại, owner transfer và giới hạn admin có tests cụ thể.
- [x] Publisher no-op được inject; spy chứng minh event đúng audience và chỉ xuất bản sau commit; không hứa realtime client đã hoạt động.
- [x] Có thiết kế cleanup room-delete để giai đoạn 3 xử lý files; không bỏ qua membership ban trong delete.
- [x] Backend boot được trên môi trường giai đoạn 1; kết quả kiểm thử thực chạy được ghi lại, hoặc blocker môi trường được nêu rõ.
- [x] Không thêm Redis, queue, microservices hay yêu cầu từ tài liệu cloud vào base.

## 11. Rủi ro và nội dung bàn giao

Khóa mỗi phòng sẽ giới hạn throughput của một phòng nóng; đây là lựa chọn nhất quán của base, cần đo bằng workload giai đoạn 4 trước khi cải tiến. API members hiện trả danh sách đầy đủ, overview giới hạn 50 và listing/mine giới hạn 100; không được dùng kết quả overview làm toàn bộ member set cho phân quyền hoặc audience.

No-op publisher có nghĩa API giai đoạn 2 chưa làm client nhận realtime. In-process publisher ở giai đoạn 3 cũng chưa có khả năng replay event qua crash; UI phải tải lại state khi reconnect. Giữ rõ các giới hạn này trong biên bản nghiệm thu thay vì coi HTTP 200 là kiểm chứng realtime.

Bàn giao cho [giai đoạn 3](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md): constants/DTO/validator; helper transaction + lock; room/member repositories; API và OpenAPI; publisher record/audience; cleanup descriptor; fixtures owner/admin/member/muted/banned; kết quả tests; danh sách route avatar/message còn phải bổ sung. Giai đoạn 3 phải dùng lại policy và lock khi xử lý message/avatar, không dựng một nhánh authorization khác cho Socket.IO.

Bàn giao cho [giai đoạn 4](04_KIEM_THU_TAI_VA_BAN_GIAO.md): ma trận quyền/guest đã kiểm, concurrency tests tái chạy được, giới hạn list/overview, cách tạo fixture theo API/service, quyết định khóa theo phòng và những metric cần quan sát. Chỉ bắt đầu benchmark 50/100 users sau khi nghiệp vụ và authorization vượt qua test của các giai đoạn 1–3.


<a id="ket-qua-giai-doan-2"></a>

## 12. Báo cáo triển khai và kiểm chứng GĐ2 — 2026-12-06

Backend giữ Node.js 24.23.0, Express 5.2.1, Prisma 7.10.1 và PostgreSQL 16. Dùng nguyên tám bảng và migration GĐ1; không cần migration mới hoặc chuyển dữ liệu. TERM-032–045 đã được đăng ký trước khi sửa mã.

### 12.1. Mã đã triển khai

- `RoomService`, `RoomMemberService`, `createRoomSupport`; `RoomRepository`, `RoomMembershipRepository`. Nghiệp vụ create/list/mine/overview/invite/join/leave/delete, moderation, thay mask và chuyển chủ đủ 15 operation HTTP.
- `roomPolicy.js`, `roomValidation.js`, room/membership DTO và constants 8 bit quyền, 2 bit trạng thái. Input kế thừa kiểm Unicode raw/NUL/UTF-16, whitelist và envelope GĐ1. Count/presence/user được lấy theo batch/include; không query riêng cho từng phần tử.
- `RoomController`, `RoomMemberController`, `createRoomRouter`; OpenAPI có 21 path tổng cộng, bao gồm 15 operation mới. CORS hỗ trợ PUT/DELETE.
- Mutation phòng hiện hữu khóa row phòng trước, sau đó khóa user và đọc lại session. Mã invite được kiểm lại sau lock, unique constraint bảo vệ cạnh tranh; trường hợp trùng mã được nhận diện từ metadata constraint để không phụ thuộc việc phòng thắng còn giữ mã cũ.
- Event room/member và audience được dựng trong transaction, publish sau commit. Leave/kick/ban có target; silent leave chỉ self, reason null; delete dùng snapshot active user. Invite reset không broadcast mã, ROOM_UPDATED luôn mask mã.
- Cleanup snapshot `{roomId,avatarPath,attachmentUrls,assets:[{id,filePath}]}` lấy trước cascade, adapter gọi sau commit. Với dữ liệu API GĐ1–2, danh sách file rỗng. Publisher/cleanup production vẫn no-op; lỗi sau commit được log an toàn và không đổi thành thất bại giả.

### 12.2. Kết quả chạy

`npm test` đạt **258/258 test**: 6 suite unit (96 test, 18.178 giây) và 4 suite integration (162 test, 102.829 giây). Trong đó GĐ2 bổ sung 130 test (48 unit + 82 integration); bộ GĐ1 được chạy lại trong lượt này.

| Kiểm chứng | Kết quả thực chạy |
| --- | --- |
| Unit policy/validation/DTO/events/services | Đạt; kiểm raw Unicode, mask quyền, invite privacy, rollback/retry, ID/time ổn định, adapter sau commit, lỗi adapter/logger và giới hạn collision |
| API phòng/thành viên | 72 test đạt trên PostgreSQL thật; đủ 15 operation, guest/private/ban, silent leave, moderation/admin/owner, invite reset, rollback create/transfer, cleanup snapshot và dữ liệu nhạy cảm |
| Cạnh tranh PostgreSQL | 10 test đạt; join/join, join/ban, stale invite sau reset, transfer/leave, transfer/kick, delete/join, logout/expiry khi đang chờ lock, unique invite qua hai transaction insert và SQLSTATE 40001 retry chỉ publish một lần |
| Regression GĐ1 | 128 test đạt trong cùng lượt npm test; auth/session/profile, schema/FK/check/index/cascade, migration lặp lại và lifecycle |
| Docker build | `docker build --tag messenger-phase2:local .` thành công, không đổi dependency/lockfile |
| Docker migration và luồng HTTP | Image cuối áp migration lên database smoke mới; chạy production non-root qua health, register/login, tạo private room/invite preview/join, set permissions, owner protection, mute/ban/unban, transfer, leave/delete và logout |
| Docker shutdown | SIGTERM dừng HTTP/đóng pool, log server_stopped, exit code 0 |
| Tài liệu và Git | TERM-001–045 và RULE-001–015 duy nhất, liên kết local hợp lệ, git diff --check đạt; ktpm-chatroom tiếp tục ignored và không bị sửa |

Môi trường kiểm chứng: Node.js 24.23.0; PostgreSQL 16 trong container test tạm, database `messenger_test`; Docker smoke dùng `messenger_phase2_smoke_test` độc lập. `TEST_UPLOAD_ROOT=./.test-storage/phase2`; helper kiểm đúng database/schema trước migration/reset. Không dùng hoặc reset database development. Các container kiểm chứng tạm đã được dọn sau khi hoàn tất; image `messenger-phase2:local` được giữ trên máy.

Log của lượt chạy trong phiên: `/tmp/messenger-phase2-tests-final.log`, `/tmp/messenger-phase2-docker-build.log`, `/tmp/messenger-phase2-docker-migration.log`. Logs là artifact tạm của môi trường, không được commit; các suite được commit để tái chạy bằng các lệnh ở mục 10.2. Không chạy benchmark hoặc đưa số tải vào kết quả GĐ2.

### 12.3. Giới hạn và bàn giao

Socket.IO, message/history/search, upload/download/avatar, UI và xóa file vật lý thuộc GĐ3; Locust thuộc GĐ4. Chưa chạy browser hoặc benchmark tải ở GĐ2. No-op publisher chưa truyền event tới client và base chưa có outbox/replay qua crash. Giữ nguyên giới hạn dependency audit được ghi trong [báo cáo GĐ1](01_NEN_TANG_DATABASE_VA_XAC_THUC.md#ket-qua-giai-doan-1); GĐ2 không thay dependency.

GĐ3 dùng lại policy, room lock, DTO, publisher/audience và cleanup seam; mở rộng việc tham chiếu/xóa asset chia sẻ và xử lý lỗi filesystem trước khi bật adapter thật. Fixture test có owner, admin, member, muted, banned và kiểm chứng unban cần join lại. Các bài concurrency dùng transaction/connection thật và barrier `pg_stat_activity`, không suy luận concurrent từ Promise.all.
