# Giai đoạn 3 — Nhắn tin, tệp, realtime và giao diện

**Trạng thái: HOÀN THÀNH — nghiệm thu ngày 2026-12-06.** Đã đối chiếu hợp đồng TERM-046–058 với mã nguồn; xem bằng chứng và giới hạn ở [báo cáo nghiệm thu](#ket-qua-giai-doan-3).

Đọc trước [01 — Nền tảng database và xác thực](01_NEN_TANG_DATABASE_VA_XAC_THUC.md) và [02 — Phòng chat và phân quyền](02_PHONG_CHAT_VA_PHAN_QUYEN.md). Sau phần này, chuyển sang [04 — Kiểm thử tải và bàn giao](04_KIEM_THU_TAI_VA_BAN_GIAO.md).

## Bước bắt buộc trước khi triển khai

Đọc [Bảng tra cứu và quy tắc](00_TU_KHOA_VA_QUY_TAC.md#quy-trinh-giai-doan) cùng các quy tắc bắt buộc trước khi viết code. Ở đầu giai đoạn 3, review và bổ sung/chốt trong bảng tra cứu các mục cần cho messages, files/avatars, Socket.IO, UI, giới hạn, cursor và hợp đồng liên quan; ghi mapping giữa các tầng, tái sử dụng ID đã có và chỉ thêm ID khi thiếu. Chỉ chốt phần cần cho giai đoạn này.

Giai đoạn 3 **đã hoàn thành** theo yêu cầu triển khai. Tên module và hợp đồng hiện hành đã đăng ký trong bảng tra cứu trước implementation. Quyết định nghiệp vụ, API và giá trị đã thống nhất vẫn phải giữ; chưa có hàng tra cứu không cho phép tự đổi yêu cầu.

Trước khi đóng giai đoạn, đối chiếu implementation và kết quả kiểm thử với bảng tra cứu; cập nhật các mục liên quan và lịch sử thay đổi nếu tên, mapping hoặc hợp đồng đã đổi.

## 1. Mục tiêu và ranh giới

Hoàn thiện mọi luồng tin nhắn, tệp đính kèm và cập nhật thời gian thực đã có trong bản Java, nhưng chạy bằng Node.js, PostgreSQL, Prisma và Socket.IO. Giao diện mới dùng HTML, CSS và JavaScript modules, có bố cục và phong cách giống Discord để sử dụng các tính năng đó. Dữ liệu và API cũ được phép thay thế; không cần lớp tương thích với ChatBox, JWT hoặc tên sự kiện cũ.

Đây vẫn là ứng dụng base chạy trong một tiến trình. File lưu trên filesystem và được phục vụ bằng URL công khai, như bản Java. Các kế hoạch Redis, queue, object storage, CDN, microservices, phát lại sự kiện bền vững và tối ưu cloud trong tài liệu khác chưa thuộc phạm vi triển khai.

Nguồn đối chiếu chính:

- [ChatMessageService.java](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/service/ChatMessageService.java): giới hạn nội dung, quyền gửi/sửa/xóa và luồng attachments.
- [ChatMessageController.java](../../ktpm-chatroom/src/main/java/dev/ktpm/api/ChatMessageController.java): các endpoint HTTP và thứ tự tin nhắn trả về.
- [JPAChatMessageRepository.java](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/jpa/repos/JPAChatMessageRepository.java): truy vấn history/search cần sửa điều kiện cursor khi chuyển sang Node.js.
- [AssetService.java](../../ktpm-chatroom/src/main/java/dev/ktpm/impl/service/AssetService.java), [AssetController.java](../../ktpm-chatroom/src/main/java/dev/ktpm/api/AssetController.java): lưu file, public URL và metadata.
- [SSEventDispatcher.java](../../ktpm-chatroom/src/main/java/dev/ktpm/api/SSEventDispatcher.java), [RealtimeEventType.java](../../ktpm-chatroom/src/main/java/dev/ktpm/consts/RealtimeEventType.java): người nhận và đủ 16 loại cập nhật nghiệp vụ.
- [Client reference](../../ktpm-chatroom/src/main/resources/public/app.js): có `getUserMedia`/`MediaRecorder` và tạo file `voice.webm` tại dòng 597–617; voice attachment thuộc feature đã có, không phải cuộc gọi thoại mới.
- `MessageService.js` và `socketHandler.js` của bản chat 1–1 là căn cứ phân tích ban đầu, đã được loại khỏi runtime ở GĐ1 và còn trong lịch sử Git. [app.js](../../src/app.js) phục vụ API GĐ1–3; GĐ3 bổ sung hai adapter gửi tin có cùng service/publisher.

## 2. Điều kiện bắt đầu và cấu trúc triển khai

Phần 01 phải cung cấp User, UserCredentials, Session, ChatRoom, RoomMembership, ChatMessage và AttachmentAsset theo schema đã thống nhất; database mới có migration và seed phát triển. Phần 02 phải có đầy đủ service cho phòng public/private, invite, membership, permissions, moderation và chuyển quyền sở hữu. Upload/remove avatar user và phòng được triển khai ở phần 03 cùng AssetService, không phải điều kiện đã hoàn tất để bắt đầu phần này.

Các thành phần sau đã được triển khai theo tên chuẩn trong bảng tra cứu:

| Thành phần | Trách nhiệm |
| --- | --- |
| `MessageService` | Kiểm quyền và xử lý send/edit/delete/history/search, dùng chung cho HTTP và socket. |
| `AssetService` | Giới hạn, kiểm loại, ghi tệp, metadata, URL và cleanup. |
| `RealtimeDispatcher` | Phát event tới personal rooms của các user được phép nhận. |
| `socketHandler` | Xác thực session, lifecycle kết nối, chuyển command/ack sang service. |
| DTO/serializer dùng chung | Chỉ một cách chuyển model thành response HTTP và event payload. |
| JS modules trong `public/js/` | API client, session, realtime, room state, messages, members, uploads và rendering. |

Không đặt logic permission riêng trong controller/socket handler. Không để service nghiệp vụ phụ thuộc vào object Express `req/res` hoặc object Socket.IO `socket`.

## 3. Contract HTTP và DTO

Giữ đường dẫn nghiệp vụ của Java, sử dụng camelCase cho request và response mới. Route parameter bên dưới là ký hiệu Express; UUID truyền trong URL vẫn là UUID chuẩn.

### 3.1. Envelope chung

Response thành công dùng `{data: DTO}`, `{data: []}` hoặc `{data: {}}`. History/search bổ sung `page` ở cùng cấp với `data`:

```json
{
  "data": [],
  "page": {
    "nextBeforeMessageId": null,
    "hasMore": false
  }
}
```

Response lỗi dùng HTTP status tương ứng và `{error: {code, message}}`. Không đưa stack trace, Prisma error hoặc đường dẫn filesystem vào response. Socket ack sử dụng cùng mã lỗi, thêm `status` trong ack để client có thể xử lý giống HTTP.

### 3.2. Các DTO dùng chung

| DTO | Trường |
| --- | --- |
| `UserDTO` | `{id, username, displayName, avatarUrl, presence, statusText}` |
| `RoomDTO` | `{id, ownerId, name, motd, avatarUrl, createdAt, isPublic, inviteCode, memberCount}` |
| `RoomOverviewDTO` | Mở rộng `RoomDTO` với `members: UserDTO[]` tối đa 50 người và `viewerMembership: MembershipDTO \| null` theo phần 02. |
| `MessageDTO` | `{id, roomId, senderId, sender: UserDTO, content, attachments: URL[], sentAt}` |

Các ID là chuỗi UUID. `createdAt` và `sentAt` là số nguyên epoch milliseconds, không phải giây hoặc chuỗi ISO. Nếu database dùng `bigint`, serializer phải chuyển có kiểm tra sang số JavaScript an toàn; không đưa trực tiếp Prisma `BigInt` vào JSON. URL không để lộ đường dẫn lưu file. `avatarUrl`, `statusText` dùng `null` khi trống; `attachments` luôn là array và `content` luôn là string.

`inviteCode` chỉ có giá trị trong response dành cho người có `MANAGE_ROOM`; các trường hợp khác dùng null. `ROOM_UPDATED` phát cho cả phòng luôn dùng `inviteCode: null`. Link mời cho người dùng là `/?invite=<code>` để UI gọi `GET /api/chatrooms/invite/:code` xem trước rồi cho đăng nhập/join; không dùng endpoint JSON làm trang mời. `sender` là hồ sơ hiển thị hiện tại của người gửi; schema không bổ sung snapshot tên hoặc read receipts.

### 3.3. Endpoint tin nhắn và file

| Method và route | Input | Thành công |
| --- | --- | --- |
| `GET /api/chatrooms/:roomId/history` | `limit?`, `beforeMessageId?` | 200, `{data: MessageDTO[], page}` |
| `GET /api/chatrooms/:roomId/search` | `q`, `limit?`, `beforeMessageId?` | 200, `{data: MessageDTO[], page}` |
| `POST /api/chatrooms/:roomId/messages` | `{content?, uploadedFiles?: [{attachment, fileName?}]}` | 201, `{data: MessageDTO}` |
| `PATCH /api/chatrooms/:roomId/messages/:messageId` | `{content?, keepAttachments?: boolean}` | 200, `{data: MessageDTO}` |
| `DELETE /api/chatrooms/:roomId/messages/:messageId` | Không có body bắt buộc | 200, `{data: {}}` |
| `GET /api/assets/:assetId` | Asset UUID | 200, nội dung file; lỗi theo envelope chung trước khi bắt đầu stream |

`attachment` là chuỗi base64 chuẩn của bytes, không có tiền tố `data:...`. `fileName` chỉ là tên gốc để hiển thị và xác định loại file được phép; server tự chọn tên lưu.

Avatar triển khai theo contract các route đã định nghĩa trong phần 01/02: `PUT/DELETE /api/user/me/avatar`, `GET /api/user/:id/avatar`, `PUT/DELETE/GET /api/chatrooms/:id/avatar`. Upload avatar nhận multipart field `file`, hoặc raw bytes kèm `X-File-Name` theo contract đã thống nhất. Cả hai đi qua cùng validator và service.

### 3.4. Mã lỗi tối thiểu

| Status | Ví dụ code | Khi dùng |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR`, `INVALID_CURSOR`, `INVALID_ATTACHMENT` | UUID, kiểu JSON, base64, nội dung hoặc cursor không hợp lệ. |
| 401 | `SESSION_REQUIRED`, `SESSION_INVALID`, `SESSION_EXPIRED` | Không có phiên hoặc phiên không còn hiệu lực. |
| 403 | `ROOM_ACCESS_DENIED`, `MEMBER_MUTED`, `PERMISSION_DENIED` | Không được đọc/thao tác theo membership và permission hiện tại. |
| 404 | `ROOM_NOT_FOUND`, `MESSAGE_NOT_FOUND`, `ASSET_NOT_FOUND` | Resource không tồn tại hoặc file thực tế không còn. |
| 413 | `PAYLOAD_TOO_LARGE` | Vượt giới hạn tổng HTTP body hoặc kích thước file. |
| 500 | `INTERNAL_ERROR` | Lỗi không dự kiến; log nội bộ có request ID. |
| 503 | `TRANSACTION_RETRY_EXHAUSTED` | Xung đột transaction vẫn còn sau số lần retry quy định. |

Mã chính xác dùng chung với phần 01/02. Không đoán 404 bằng cách tìm chuỗi `not found` trong exception như helper Java.

## 4. Nhắn tin và quyền truy cập

### 4.1. Validation và nội dung

Nội dung tối đa **4.000 ký tự Unicode**, đếm thống nhất bằng code points trong validator dùng chung. Kiểm giới hạn trên input trước trim để không bỏ qua payload dài chỉ vì có nhiều khoảng trắng. Nội dung được trim trước lưu. Một tin hợp lệ phải còn text sau trim hoặc có ít nhất một file hợp lệ; tin chỉ có file lưu `content: ""`.

Một tin có tối đa **5 attachments**, mỗi file không quá **5 MiB = 5 × 1024 × 1024 bytes** và không rỗng. `uploadedFiles` phải là array; từng phần tử phải có đúng kiểu dữ liệu hợp lệ. Không ép string thành boolean hoặc lặng lẽ bỏ qua phần tử sai kiểu. Trường sender, sentAt, permission hoặc asset URL do client tự khai không được dùng thay dữ liệu server.

### 4.2. Ma trận quyền

| Hành động | Điều kiện |
| --- | --- |
| Đọc history/search phòng public | Được đọc khi chưa đăng nhập hoặc chưa join; phiên đã gửi lên phải hợp lệ. User đang bị ban bị từ chối khi có danh tính đó. |
| Đọc history/search phòng private | Session hợp lệ và active membership, không bị ban. |
| Gửi tin | Session hợp lệ, active membership, không muted/banned, có `SEND_MESSAGES`. |
| Sửa tin | Tin thuộc đúng room, actor là tác giả, active membership, không muted/banned, có `EDIT_MESSAGES`. |
| Xóa tin của mình | Tin thuộc đúng room và actor có active membership; không cần `DELETE_MESSAGES`. |
| Xóa tin người khác | Active membership và có `DELETE_MESSAGES`. |

Giữ semantics của Java: muted chặn gửi và sửa, không chặn tác giả xóa tin của mình. Không cho owner/admin sửa nội dung của người khác. Mute/ban/permissions phải được kiểm tra lại trong command; quyền UI hoặc quyền đọc ở lần kết nối đầu tiên không đủ để cấp quyền thao tác.

Với edit, `keepAttachments` mặc định `false` như reference. Nếu false thì bỏ toàn bộ attachments hiện có; không hỗ trợ thêm file mới khi edit. Nếu true thì giữ danh sách hiện có. Sau edit phải còn text hoặc file. `sentAt` không thay đổi. UI cần diễn đạt rõ lựa chọn giữ/bỏ file để tránh vô tình mất attachments.

### 4.3. Thứ tự xử lý mutation và transaction

Mọi mutation room/member/message sử dụng cùng quy tắc khóa của phần 02:

1. Parse và validate toàn bộ input; chuẩn bị UUID và timestamp một lần cho command.
2. Xác thực session context. Với socket phải đọc lại session ở mỗi command, không chỉ handshake.
3. Nếu có file mới, validate đầy đủ rồi chuẩn bị file ngoài transaction; ghi nhận chính xác danh sách file mới do command tạo.
4. Mở transaction; khóa hàng ChatRoom bằng `SELECT ... FOR UPDATE` trước kiểm membership/permission và thay đổi dữ liệu. Kiểm lại session ở bước command xác thực theo cơ chế phần 01.
5. Đọc trạng thái hiện tại, kiểm quyền và lưu toàn bộ thay đổi DB cần atomic. Mutation membership/room khác cũng khóa cùng hàng phòng nên không vượt qua kiểm quyền bằng snapshot cũ.
6. Commit. Sau commit mới xóa file cũ và phát realtime một lần.
7. Nếu transaction thất bại hoàn toàn, cleanup các file mới đã chuẩn bị. Nếu cleanup thất bại, ghi log đủ asset/command ID để dọn thủ công; không che lỗi gốc.

Chỉ retry lỗi deadlock/serialization đã nhận diện, tối đa **3 lần chạy tổng cộng**, gồm lần đầu. UUID, timestamp và danh sách file đã chuẩn bị giữ nguyên qua các lần retry. Không retry lỗi validation/permission hoặc lỗi DB tùy ý. Mọi hiệu ứng filesystem và emit nằm ngoài callback transaction để không lặp do retry.

HTTP và socket gọi một command/service duy nhất, có dispatcher được inject hoặc một application layer dùng chung. Chỉ một nơi có trách nhiệm phát event sau commit; controller và socket adapter không phát lần thứ hai. Lỗi emit sau commit không được đổi một ghi tin đã thành công thành lỗi làm client tự gửi lại. Log lỗi giao sự kiện và để client đồng bộ lại qua HTTP.

### 4.4. History, search và cursor đúng

`limit` mặc định 50, tối đa 100. Chỉ nhận số nguyên hợp lệ; giá trị ngoài miền cho phép xử lý theo validation chung, không truyền thẳng xuống Prisma. `q` bắt buộc với search, raw tối đa 4.000 code points và không được rỗng sau trim. Search là tìm chuỗi con không phân biệt hoa/thường trong content; `%` và `_` của user là ký tự thường, không phải wildcard. Không đưa full-text search hoặc search engine vào base.

Truy vấn sắp xếp **`sentAt DESC, id DESC`**. Khi có `beforeMessageId`, tìm cursor bằng cả **roomId và messageId** sau kiểm quyền đọc. Cursor không thuộc phòng hoặc không tồn tại trả `INVALID_CURSOR`; không lấy timestamp của tin phòng khác làm mốc.

Điều kiện lấy trang trước phải như pseudocode dưới đây. Đây là tên trường **logic** của model/DTO, không phải tên cột SQL thực:

```text
roomId = requestedRoomId
AND (
  sentAt < cursor.sentAt
  OR (sentAt = cursor.sentAt AND id < cursor.id)
)
ORDER BY sentAt DESC, id DESC
LIMIT requestedLimit + 1
```

So sánh UUID dùng trực tiếp thứ tự PostgreSQL cho cột UUID và cùng thứ tự trong mọi truy vấn. Không dùng so sánh UUID dạng locale trong JavaScript. Không sao chép điều kiện `sentTimestamp <= ... AND messageUUID != cursor` của Java vì sẽ lặp các tin có chung millisecond.

Lấy thêm một hàng để tính `hasMore`, sau đó bỏ hàng dư. Đảo tối đa `limit` hàng để response có thứ tự cũ → mới như reference. Nếu còn trang tiếp, `nextBeforeMessageId` là ID của hàng **cũ nhất đã trả**; nếu hết trang thì null. Search dùng cùng cursor/order, áp thêm bộ lọc content; không đổi `q` mà vẫn dùng cursor cũ trên UI. Client dùng ID để chống lặp khi ghép trang.

`MessageDTO.sender` nên được lấy theo batch/join cho cả trang thay vì truy vấn user riêng cho từng tin. Index vật lý là `(chat_room_uuid, sent_timestamp, chat_message_uuid)`, ánh xạ từ `(roomId, sentAt, id)` và phải khớp migration ở phần 01. Đây là tính đúng đắn và cấu trúc query cơ bản; chưa thêm cache.

## 5. File, avatar và vòng đời assets

### 5.1. Giới hạn và xử lý upload

HTTP gửi tin dùng JSON base64 để giữ luồng tương đương reference. Giới hạn **40 MiB cho toàn bộ HTTP body** bao gồm JSON/base64/tên file; streaming parser phải dừng khi vượt giới hạn, không chỉ tin `Content-Length`. Năm file × 5 MiB cần khoảng 33,4 MiB base64 nên nằm trong giới hạn nếu metadata hợp lệ.

Thứ tự validate trước ghi file:

1. Kiểm cấu trúc input, tối đa 5 file, text và độ dài tên file.
2. Kiểm base64 chuẩn, padding và ước lượng decoded byte length trước cấp phát Buffer; từ chối dữ liệu rỗng/vượt 5 MiB.
3. Decode rồi kiểm lại byte length thực; chỉ sau khi toàn bộ file trong request đều hợp lệ mới ghi bất kỳ file nào.
4. Sinh UUID server, chọn tên lưu từ UUID và extension đã sanitize. Tên gốc chỉ giữ basename, không nhận `../`, dấu phân cách thư mục hoặc tên quá dài.

Giới hạn body HTTP không làm tăng giới hạn payload socket. File đính kèm đi qua HTTP. Avatar nhận raw/multipart nhưng dùng cùng giới hạn 5 MiB và không giữ toàn bộ multipart tùy ý trong bộ nhớ trước khi kiểm giới hạn.

### 5.2. Avatar và public URL

Avatar chỉ nhận PNG, JPEG, WebP hoặc GIF. Kiểm **magic bytes/file signature** và phần mở rộng tương ứng; `.jpg`/`.jpeg` đều được ánh xạ JPEG. Không xem đổi tên một file HTML thành `.png` là ảnh hợp lệ. Không nhận SVG cho avatar, không thêm pipeline resize/transcode vào base.

Attachments giữ loại tệp mà reference hỗ trợ; loại ngoài danh sách media được phục vụ dưới `application/octet-stream` kèm `Content-Disposition: attachment`. MIME của ảnh/video/audio được chọn từ thông tin đã kiểm và extension được server chấp nhận, không tin nguyên `Content-Type` do client gửi. Mọi download đặt `X-Content-Type-Options: nosniff`.

URL dạng `/api/assets/<uuid>` là **công khai**, kể cả file đính kèm trong phòng private. Đây là quyết định phạm vi đã chốt: biết URL thì tải được file; chưa thêm kiểm membership, signed URL hoặc hạn dùng URL. UUID khó đoán không được mô tả như cơ chế phân quyền. Không tạo endpoint liệt kê toàn bộ assets.

File và avatar lưu trong các thư mục cấu hình cục bộ. Metadata/URI trong DB tuân theo schema phần 01, response chỉ dùng public URL. Avatar user/room không nhét vào `MessageDTO.attachments`; UI lấy qua `avatarUrl`.

### 5.3. Consistency giữa filesystem và PostgreSQL

Filesystem không tham gia transaction PostgreSQL. Cần cơ chế bù trừ đơn giản có test lỗi:

- **Tạo message có files:** ghi file tên UUID mới trước; transaction lưu asset metadata và message/attachment references; DB thất bại thì xóa các file mới. Không gọi lại upload khi transaction retry.
- **Edit bỏ attachments hoặc delete message:** transaction xóa liên kết/metadata theo schema; sau commit mới xóa các file đã trở thành vô chủ. Nếu transaction rollback, file đang được message tham chiếu phải còn nguyên.
- **Xóa room:** thu thập file cần xóa trong quá trình xử lý DB; xóa message, membership, room atomic theo phần 02; sau commit mới dọn attachments/avatar. Không đọc hết mọi file vào RAM.
- **Thay avatar:** ghi tên mới trước, cập nhật tham chiếu DB, commit rồi xóa avatar cũ. Không xóa ảnh đang dùng trước khi ghi ảnh mới thành công. URL GET avatar theo user/room vẫn ổn định dù tên file thực thay đổi.
- **Xóa file thực thất bại sau commit:** API vẫn phản ánh kết quả DB đã thành công; ghi log và để file dư chờ dọn. GET asset không được phục vụ một metadata đã xóa chỉ vì bytes còn trên đĩa.

Khi asset/file không còn, trả 404 phù hợp. Khi client ngắt tải, đóng stream/file handle. Không đưa đường dẫn từ request vào `sendFile` trực tiếp.

## 6. Socket.IO và đầy đủ sự kiện nghiệp vụ

### 6.1. Handshake và personal rooms

Client kết nối với `auth: {sessionId}`. Server xác thực PostgreSQL session còn hạn 24 giờ, gắn identity và expiry đã kiểm vào `socket.data`. Không nhận userId do client tự khai. Không đưa session ID vào URL query, log hoặc event payload thông thường.

Mỗi socket chỉ tự động join:

- `user:<userId>`: nhận cập nhật cho mọi tab/thiết bị đang là user đó.
- `session:<sessionId>`: phục vụ đóng mọi socket dùng cùng phiên.

Không có command cho client tự join một Socket.IO room chat. Người nhận message phụ thuộc **active membership trong DB**, không phụ thuộc đang mở phòng nào trên UI. Dispatcher query người nhận từ personal user rooms, kiểm session và chỉ emit tới snapshot socket IDs đã hoàn tất handshake, còn kết nối và chưa hết hạn ngay trước emit; mỗi socket nhận một bản. Socket mới xuất hiện trong lúc chờ query không được nhận event bằng kết quả kiểm session cũ. Không broadcast hồ sơ/presence toàn server như handler cũ.

### 6.2. Commands và ack

Gửi text qua socket:

```text
event: message:send
payload: {roomId, content}
ack success: {ok: true, data: MessageDTO}
ack failure: {ok: false, error: {code, message, status}}
```

Socket chỉ nhận text trong command này. Nếu gửi `uploadedFiles` hoặc yêu cầu file qua socket, từ chối rõ ràng bằng `USE_HTTP_FOR_ATTACHMENTS`; UI chuyển sang HTTP khi có file. Không im lặng bỏ file. Tất cả mutation khác dùng HTTP để giữ adapter nhỏ; kết quả vẫn phát qua realtime cho mọi tab.

Adapter kiểm lại session tại **mỗi command**, sau đó gọi cùng `MessageService` với actor lấy từ server. Cả HTTP và socket dùng cùng serializer, transaction, validation, permission và publish. Thiết lập giới hạn input socket phù hợp tin text 4.000 ký tự; không nâng buffer toàn server lên 40 MiB chỉ để nhận base64.

UI không bật tự động gửi lại `message:send` khi ack timeout. Không gọi `emit` khi `socket.connected` là false, để command không đi vào sendBuffer mặc định rồi được gửi muộn khi reconnect; giữ nội dung nháp và yêu cầu kết nối trở lại trước khi gửi. Timeout có thể xảy ra sau DB commit; hiển thị trạng thái chưa xác định, tải lại history và cho người dùng quyết định gửi lại. Chưa thêm client message ID/idempotency hay durable command queue. UUID message dùng để dedupe response/ack với broadcast của chính người gửi.

### 6.3. Event envelope và 16 event types

Một channel server → client: `realtime:event` với `{type, payload}`. `payload` là object thật, không phải JSON string lồng nhau. Đủ **16** type của reference:

| Type | Payload | Người nhận |
| --- | --- | --- |
| `CONNECTED` | `{userId, sessionExpiresAt}` | Socket vừa kết nối. |
| `MESSAGE_CREATED` | `MessageDTO` | Active members, gồm sender và mọi tab. |
| `MESSAGE_EDITED` | `MessageDTO` | Active members. |
| `MESSAGE_DELETED` | `{roomId, messageId, deletedBy}` | Active members. |
| `MEMBER_JOINED` | `{roomId, user: UserDTO}` | Active members sau join, gồm người vừa join. |
| `MEMBER_LEFT` | `{roomId, user: UserDTO, reason?}` | Active members sau leave + người leave; silent leave chỉ tới user leave. |
| `MEMBER_KICKED` | `{roomId, userId, actorId, reason}` | Active members + target vừa bị kick. |
| `MEMBER_BANNED` | `{roomId, userId, actorId, reason}` | Active members + target vừa bị ban. |
| `MEMBER_UNBANNED` | `{roomId, userId, actorId, reason}` | Active members + target. |
| `MEMBER_MUTED` | `{roomId, userId, actorId, reason}` | Active members + target. |
| `MEMBER_UNMUTED` | `{roomId, userId, actorId, reason}` | Active members + target. |
| `MEMBER_PERMISSIONS_CHANGED` | `{roomId, userId, actorId, permissionBits}` | Active members, gồm target. |
| `OWNER_TRANSFERRED` | `{roomId, oldOwnerId, newOwnerId}` | Active members. |
| `ROOM_UPDATED` | `RoomDTO` với `inviteCode: null` | Active members. |
| `ROOM_DELETED` | `{roomId}` | Active member IDs chụp trước khi xóa phòng. |
| `USER_UPDATED` | `UserDTO` | Bản thân + các user đang chung active membership. |

`reason` trong mọi event moderation là string hoặc null theo input phần 02, không phải dữ liệu audit được lưu mới. Silent leave dùng reason null. Create-room trả `{data: RoomDTO & {inviteLink}}` cho actor và UI tự refresh danh sách; không tự tạo event `ROOM_CREATED` ngoài contract. Đổi invite code không phát bí mật tới toàn bộ phòng. Các thao tác phần 01/02 cũng phải tích hợp dispatcher ở phần này: auth/profile/avatar, join/leave, moderation, permissions, transfer, room update/delete.

Command trả audience descriptor như phần 02. Với `kind: "room"`, dispatcher query active membership sau commit, thêm `extraUserIds` rồi khử trùng; không dùng snapshot membership cũ trước mutation. Với `kind: "users"`, dùng danh sách ID đã chỉ định, đặc biệt snapshot trước khi xóa room. Không lấy user IDs từ client. Không nuốt lỗi query recipients rồi emit tới một nhóm thiếu mà không log. Sau ban/kick đã commit, những command message tiếp theo không được đưa target vào recipient list. Không hứa thu hồi event/bytes đã gửi trước đó.

### 6.4. Logout, expiry và nhiều session/tab

Mỗi kết nối có timer tới `expiresAt`. Khi hết hạn, phát control event `session:ended {reason: "expired"}`, ngắt socket và dọn timer. Khi logout, xóa đúng session DB, phát `session:ended {reason: "logged_out"}` rồi ngắt mọi socket trong personal session room đó. Dọn lifecycle phải idempotent để timer và logout cạnh tranh không phát lỗi hoặc rò timer.

Session khác của cùng user vẫn hoạt động. Đóng tab/disconnect tạm thời không xóa DB session. Reconnect phải handshake và xác thực lại. Login dùng response phần 01 `{data: {sessionId, expiresAt, user}}`; client giữ phiên trong `sessionStorage`, không localStorage hoặc URL. Tab được nhân bản hoặc client test có thể dùng cùng session; tab đăng nhập riêng nhận session riêng. Client gặp `SESSION_INVALID`/`SESSION_EXPIRED` hoặc `session:ended` thì dừng reconnect, bỏ phiên cục bộ, dọn màn hình cần auth và mở đăng nhập. Không đưa `session:ended` vào enum 16 event nghiệp vụ.

Presence vẫn là bốn trạng thái `ONLINE`, `OFFLINE`, `AWAY`, `BUSY` theo chính sách phần 01. Login đặt ONLINE; người dùng có thể chọn trạng thái; logout/hết hạn chỉ làm effective presence OFFLINE khi không còn session chưa hết hạn. Disconnect mạng ngắn không tự xóa session hoặc làm user nhấp nháy offline. Đăng xuất một phiên không làm các phiên khác của user thành OFFLINE. Không bổ sung idle detection hay dịch vụ presence riêng vào base.

### 6.5. Reconnect và đồng bộ lại bằng REST

Socket.IO reconnect chỉ khôi phục kết nối, không đảm bảo nhận lại mọi event đã bỏ lỡ. Sau mỗi connect, client tải lại `me`, `mine`, listing public và, nếu đang mở phòng, overview/members/trang history mới nhất. Kết quả mới nhất thay trang tin đang hiển thị và reset cursor; cách này phản ánh cả edit/delete đã lỡ, không chỉ append message mới.

Đăng ký event listeners trước khi bắt đầu fetch. Trong thời gian đồng bộ, gom các event thành dấu hiệu phần dữ liệu nào cần refresh; hoàn thành fetch rồi refresh lại phần bị đánh dấu nếu cần. Không phát lại mù một event cũ lên snapshot vừa tải mới hơn. Render/upsert message theo UUID và quản lý tombstone/delete đúng với snapshot mới.

Mọi lần chọn phòng, search hoặc reset history tăng một generation/request token. Chỉ áp dụng response nếu roomId, query và generation vẫn khớp; hủy request cũ khi khả thi. Event của phòng khác chỉ cập nhật danh sách/badge cục bộ, không chèn vào history đang mở. Không tạo read receipt hoặc unread count bền vững mới trong DB.

Trường hợp disconnected hoặc ack chưa xác định phải hiện rõ trên UI. Không tự gửi lại tin nhắn hoặc file do reconnect. Người dùng chưa đăng nhập vẫn đọc phòng public bằng HTTP; chưa có realtime subscription ẩn danh vì reference cũng yêu cầu auth ở kênh nhận event.

## 7. Giao diện HTML/CSS/JavaScript modules

“Giống Discord” chỉ áp dụng cho bố cục và phong cách: thanh điều hướng/danh sách phòng bên trái, vùng chat giữa, thông tin/thành viên bên phải, composer dưới cùng. Không thêm khái niệm server/channel, voice call, role khác permission bits hoặc tính năng ngoài reference.

### 7.1. Các màn hình và thao tác phải truy cập được

| Khu vực | Chức năng tối thiểu |
| --- | --- |
| Guest/auth | Đăng ký, đăng nhập, lỗi validation; xem listing/overview/history/search phòng public. |
| Profile/session | Hồ sơ hiện tại, display name, avatar upload/remove, bốn presence states, status text, logout. |
| Điều hướng phòng | Public rooms, phòng đã join, create public/private, nhập invite code, preview/join invite. |
| Header và room info | Tên, MOTD, avatar, owner, member count, chế độ public/private; join/leave/silent leave và reason. |
| Quản lý phòng | Đổi tên/MOTD, avatar, xem/reset/custom invite code nếu được phép; delete room nếu owner. |
| Thành viên | Danh sách, badge owner/muted; kick/ban/unban/mute/unmute; sửa permission bits; transfer ownership. |
| Chat | History cũ → mới, load older, search/thoát search, gửi text/file, sửa/xóa, preview/download attachments. |
| Voice attachment | Thu âm bằng browser rồi gửi như file đính kèm qua HTTP; dừng microphone khi xong/hủy. |
| Trạng thái hệ thống | Đang tải, trống dữ liệu, lỗi, mất mạng/đang đồng bộ, phiên hết hạn, file đang upload và kết quả gửi chưa xác định. |

Không cần framework frontend. Tách module theo state/API/realtime/rendering để việc kiểm tra không phụ thuộc một file app.js lớn. Quyền quyết định cuối ở server; UI dùng permissions để ẩn/disable nút và giải thích lý do, không dùng UI làm hàng rào phân quyền.

### 7.2. Render và tương tác

- Dùng `textContent` hoặc text node cho tên, MOTD, content, reason, filename và error. Không dựng HTML bằng chuỗi chứa dữ liệu user.
- URL attachments/avatar lấy từ serializer server, chỉ gắn vào thuộc tính phù hợp; link mở tab mới dùng `rel="noopener noreferrer"`. Không render HTML/SVG upload trực tiếp như nội dung chat.
- Không ghi password, sessionId hoặc body base64 vào bảng log/debug DOM. API client phải giữ lỗi có thể đọc được nhưng không lộ credentials như logger reference.
- Composer ngăn gửi hai lần khi cùng một thao tác còn pending, giữ nội dung khi request thất bại, reset sau thành công xác định. Hiển thị tên/kích thước file và cho bỏ file trước gửi.
- Gửi Enter và xuống dòng phải có hành vi thống nhất, có hướng dẫn; focus quay về composer sau gửi/đóng dialog. Dialog có label, Escape và quản lý focus phù hợp.
- Desktop dùng ba vùng; mobile dùng panel/drawer để danh sách phòng và thành viên không ép chat ra ngoài màn hình. Composer và các nút quan trọng vẫn dùng được trên viewport nhỏ.
- Preview media thất bại phải còn nút tải file. Thu âm kiểm tra quyền microphone và API hỗ trợ; có thông báo dễ hiểu khi không khả dụng.

## 8. Trình tự thực hiện và kiểm tra từng phần

Trình tự dưới đây là yêu cầu kiểm chứng đã sử dụng. Tên suite, lệnh thực tế, môi trường và kết quả được ghi cụ thể tại mục 10; mô tả yêu cầu không thay cho bằng chứng test.

### Bước 1 — Message DTO, validator và query

Viết serializer dùng chung, validators, history/search với cursor `(sentAt, id)`. Tạo fixture nhiều tin chung timestamp, thuộc hai room, có cursor deleted/foreign-room, và text có `%`, `_`, Unicode. Chạy unit và PostgreSQL integration test cho query; không dùng mock để chứng minh thứ tự UUID/transaction.

```bash
npm run test:unit -- --runInBand
npm run test:integration -- --runInBand
```

Hoàn tất khi lịch sử/search không lặp/mất ID giữa các trang, envelope/page đúng và read access public/private/banned đúng.

### Bước 2 — Mutation và filesystem

Viết send/edit/delete qua service, sau đó thêm attachments/avatars và compensation. Dùng thư mục upload tạm riêng cho test, database test riêng. Tiêm lỗi sau ghi file, trong transaction, trước commit và khi xóa file sau commit. Đếm số lần upload/emit qua retry để bảo đảm side effects không lặp. Kiểm hạn 4.000/4.001 ký tự, 5/6 files, size đúng 5 MiB/vượt một byte, base64 sai, ảnh giả extension và request vượt 40 MiB.

Hoàn tất khi rollback không làm mất file cũ và không để metadata/message dở dang; post-commit cleanup thất bại chỉ tạo log/file dư, không làm command đã commit bị báo như chưa ghi.

### Bước 3 — Socket.IO và realtime cho cả phần 01/02

Thay JWT handler cũ bằng DB session handshake. Viết dispatcher personal rooms rồi gắn đủ 16 events vào commands đã có, với session-ended control riêng. Dùng Socket.IO client thật trong integration test; mở ít nhất hai users, hai tabs cùng session và một session khác của cùng user.

Kiểm HTTP send và socket send đều chỉ lưu một message và phát một event; sender không thấy hai dòng. Thử user đoán room UUID, giả sender, mất SEND/EDIT permission sau connect, bị mute/ban/kick, logout/expiry và reconnect. Kiểm silent leave, extra target, private invite secrecy và room-delete recipients. Không chỉ assert có gọi `emit` trong mock.

Hoàn tất khi logout đóng đúng các tab cùng session, session khác vẫn gửi/nhận; expiry ngăn nhận/gửi tiếp; command sau ban không phát tới target; đủ sự kiện từ auth/profile/room/member và message.

### Bước 4 — UI và resync

Viết UI mới trên HTTP/Socket contract đã ổn định. Đi qua tất cả hàng trong bảng màn hình phần 7.1. Thử desktop/mobile, keyboard, text có HTML, đổi phòng/search nhanh, mất mạng rồi có message mới/sửa/xóa, mở nhiều tab, logout một phiên và đổi quyền khi đang mở phòng.

Khi kiểm bằng browser tự động, giữ các ca có giá trị: gửi/nhận đa tab, ban chặn composer sau cập nhật, reconnect resync và response phòng cũ không ghi đè phòng mới. Không tạo test chỉ so sánh chi tiết markup/CSS dễ thay đổi.

```bash
npm run test:e2e
```

Lệnh này dùng Playwright Chromium đã cấu hình trong GĐ3; yêu cầu browser/runtime và database test riêng đã sẵn sàng. `npm test` là lệnh tổng hợp theo phần 01/04, không phải bằng chứng riêng cho từng lớp kiểm thử nếu không xem kết quả các suite.

### Bước 5 — Bàn giao cho kiểm thử tải

Xác nhận integration tests dùng PostgreSQL và filesystem test đã pass; server đóng kết nối DB, socket, timers và streams khi shutdown. Công bố API/socket contract và script khởi chạy để [phần 04](04_KIEM_THU_TAI_VA_BAN_GIAO.md) đo Locust local/Kaggle ở 50/100 users. Không tự gán kết quả của Java hoặc `KIEMTAI.md` cho bản Node.js.

## 9. Definition of Done

- [x] Có đầy đủ history/search/send/edit/delete, 4.000 ký tự, 5 × 5 MiB, avatar và file public URL với cleanup đúng; DTO/envelope chỉ có một contract camelCase.
- [x] Mọi mutation kiểm session và khóa room trước authorization/mutation, retry đúng tối đa 3 lần; DB không xuất hiện trạng thái dở dang và filesystem/emit không lặp do retry.
- [x] Cursor cùng timestamp không trùng/mất tin, scope theo room; response trả chronological cùng page metadata đúng.
- [x] HTTP và socket text dùng chung service, publish đúng một lần sau commit, ack/response và broadcast được UI dedupe theo UUID.
- [x] Có đủ 16 nghiệp vụ event, payload object, personal user/session rooms, đúng recipients; logout/expiry và nhiều session/tab hoạt động đúng.
- [x] Reconnect đồng bộ lại qua REST, không tự gửi lại command; thay room/search nhanh không áp response cũ.
- [x] Giao diện phong cách Discord bằng HTML/CSS/JS modules cho phép dùng mọi feature reference trên desktop/mobile, render an toàn và không lộ credentials qua log.
- [x] Test được ghi rõ đã chạy, kết quả và môi trường; lỗi còn lại được ghi cụ thể trước chuyển phần 04. Chưa thêm các cải tiến cloud trong docs cũ.


<a id="ket-qua-giai-doan-3"></a>

## 10. Kết quả triển khai và nghiệm thu — 2026-12-06

### 10.1. Mã đã triển khai

- `MessageService`/`MessageRepository`, validator, DTO và HTTP adapters cho history/search/send/edit/delete. PostgreSQL so sánh cursor cùng phòng bằng timestamp/UUID; tìm substring literal, hydrate sender/attachments theo batch. Quyền được đọc lại sau room lock và user/session lock, cùng cơ chế retry tối đa ba lần của GĐ1–2.
- `AssetService`/`AssetRepository` và `AvatarService`: validate tất cả file trước ghi, UUID riêng qua retry, compensation khi DB rollback; metadata xóa trong transaction, bytes xóa sau commit. Avatar raw và Busboy multipart có giới hạn; download kiểm metadata, signature, path và `nosniff`, đóng file stream khi client ngắt. Xóa room dùng descriptor `files` trong cùng transaction; không xóa asset còn được tham chiếu nơi khác.
- `RealtimeDispatcher`, `socketHandler`, `createRealtime`: session handshake, command text, đủ 16 business event types và control `session:ended`. Người nhận gồm active members/extra target hoặc snapshot trước xóa room; USER_UPDATED chỉ tới bản thân và peers chung phòng. Dispatcher chỉ phát tới socket IDs đã hoàn tất handshake trong snapshot đã kiểm, kiểm lại thời hạn ngay trước emit để tránh kết nối mới hoặc hết hạn trong lúc chờ query nhận nhầm event.
- Auth/profile/avatar/presence đã nối publisher sau commit; logout và expiry đóng đúng phiên trên nhiều tab, không vô hiệu phiên độc lập. Server shutdown đóng socket/timer/HTTP rồi database, có deadline cho HTTP connections.
- Giao diện `/` dùng HTML/CSS/ES modules, ba vùng desktop và drawer mobile; đủ thao tác bảng 7.1, có voice attachment. Session trong sessionStorage; UUID dedupe, generation/identity/session guard cho response cũ, reconnect REST snapshot và giữ nháp khi kết quả gửi chưa rõ. Không buffer/resend command offline.
- OpenAPI hiện có **29 paths / 34 operations**, đủ schemas/ref/path parameters; README và bảng tra cứu đồng bộ. Docker copy cả `public/`, vẫn chạy user `node`. Không đổi schema/migration của tám bảng, không sửa `ktpm-chatroom`.

### 10.2. Kiểm chứng đã chạy

Môi trường: Node.js **24.23.0**, PostgreSQL **16** trong Docker riêng, Prisma **7.10.1**, Playwright **1.58.2** / Chromium **145.0.7632.6**, filesystem test trong `.test-storage`. Integration dùng database `messenger_test`, E2E dùng `messenger_e2e_test`, smoke dùng `messenger_smoke_test`; toàn bộ là database riêng có hậu tố `_test`. Không dùng database hoặc upload root phát triển để reset.

| Kiểm tra | Kết quả thực tế |
| --- | --- |
| `npm test` với TEST_DATABASE_URL/TEST_UPLOAD_ROOT riêng | **412/412 đạt**, exit 0: 10 unit suites / 174 test (25.909 s), 8 integration suites / 238 test (209.261 s). Gồm toàn bộ 258 test GĐ1–2 và 154 test mới GĐ3 |
| Message PostgreSQL/API | 41 test: cursor chung timestamp, deleted/foreign room, literal `%`/`_`, Unicode, profile hiện tại, public/private/ban, quyền/mute, rollback trigger; upload đủ **5 × 5 MiB**, decoded vượt một byte và HTTP chunked không Content-Length vượt **40 MiB** |
| Message PostgreSQL concurrency | 8 test dùng transaction độc lập/quan sát lock: mute/ban/kick/permissions/logout/expiry/delete trong lúc command chờ; lỗi SQLSTATE `40001` rollback/retry giữ identity/file và chỉ publish sau commit một lần |
| Asset PostgreSQL/filesystem | 13 test: raw/multipart đúng/vượt 5 MiB, signature/extension, rollback giữ bytes cũ, cleanup failure giữ success, cascade room, asset dùng chung, metadata/file mất, HEAD và retry avatar |
| Realtime PostgreSQL/Socket.IO client thật | 14 test, có đủ 16 types object payload; HTTP/socket lưu và phát một lần tới member nhiều tab, không tới outsider; kiểm quyền lại, silent leave, extra targets, ban/kick, logout/expiry đúng phiên, reconnect và lỗi query recipients |
| Unit mới | 37 message + 32 asset + 9 dispatcher = 78; gồm retry/compensation và tái hiện socket mới hoặc session hết hạn trong lúc dispatcher chờ |
| Chromium E2E | **6 kịch bản đạt**: lượt đầy đủ đầu 5/5 (55.4 s), lượt voice riêng 1/1 (41.0 s tổng / 5.1 s scenario). Kiểm guest/XSS, gửi nhận ba tab/dedupe/logout, permissions/mute/ban private UI, reconnect lỡ create/edit/delete và không resend offline, response phòng/search cũ và mobile, profile/avatar/create private/invite/file/edit/delete, ghi âm thiết bị giả lập rồi HTTP upload và dừng microphone khi hoàn tất/hủy |
| Docker | Build `messenger-phase3:local` exit 0; deploy migration vào database smoke mới đạt; chạy production/non-root, kiểm UI/JS/Socket client, API/OpenAPI, text socket, attachment/public download, avatar raw/GET, ban, cleanup/delete, logout; script trả PASS. SIGTERM exit 0, log `server_stopped` |
| Hợp đồng/tài liệu | OpenAPI refs/path parameters hợp lệ; registry ID và local links được đối chiếu; `git diff --check` đạt |

Lệnh tổng có thể chạy lại (thay `<test-password>` bằng credential môi trường test):

```bash
TEST_DATABASE_URL='postgresql://messenger_test:<test-password>@127.0.0.1:15432/messenger_test' \
TEST_UPLOAD_ROOT='./.test-storage/phase3' npm test

TEST_DATABASE_URL='postgresql://messenger_test:<test-password>@127.0.0.1:15432/messenger_e2e_test' \
TEST_UPLOAD_ROOT='./.test-storage/phase3-e2e' npm run test:e2e

docker build --tag messenger-phase3:local .
```

Log phiên nghiệm thu lưu cục bộ, không commit credentials hoặc output tạm: `/tmp/messenger-phase3-tests-final.log`, `/tmp/messenger-phase3-e2e-final.log`, `/tmp/messenger-phase3-e2e-voice.log`, `/tmp/messenger-phase3-docker-build-final.log`, `/tmp/messenger-phase3-docker-migration.log`, `/tmp/messenger-phase3-docker-smoke.log`. Khi chạy lại `test:e2e`, cả sáu scenario nằm trong cùng `tests/e2e/chat.spec.js`; báo cáo ở đây phân biệt các lượt đã chạy thực tế.

### 10.3. Giới hạn và đầu vào cho GĐ4

- Đã kiểm chứng browser Chromium desktop/mobile viewport và microphone giả lập; chưa kiểm thiết bị microphone thật, Safari/Firefox hoặc môi trường triển khai bên ngoài. Browser không hỗ trợ API hoặc từ chối microphone có thông báo trên UI.
- URL asset công khai kể cả private room, filesystem không có distributed transaction. Lỗi xóa bytes sau commit được log, có thể để file dư cần dọn thủ công; metadata đã xóa không còn phục vụ bytes dư. Event giao lỗi sau commit dùng REST resync, chưa có outbox/replay/idempotency client command.
- Lockfile pin `busboy@1.6.0`, `socket.io-client@4.8.4`, `@playwright/test@1.58.2`, override `ws@8.23.1` xử lý advisory mới từ client dependency. `npm audit` đầy đủ còn **19 moderate / 3 high**, ba high thuộc Prisma CLI/config/effect đã có ở GĐ1; không downgrade Prisma major hoặc tuyên bố audit sạch. Xem giới hạn audit GĐ1 trước khi nâng stack ở một đợt riêng.
- **GĐ4 chưa bắt đầu**: chưa chạy Locust local/Kaggle, chưa có baseline 50/100 users hoặc SLO của Node.js. Các contract HTTP/socket và lệnh khởi chạy hiện đã sẵn sàng làm đầu vào GĐ4; không áp dụng cải tiến cloud trong docs cũ.
