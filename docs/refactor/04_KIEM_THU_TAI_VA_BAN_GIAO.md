# Giai đoạn 4 — Kiểm thử toàn hệ thống, kiểm thử tải và bàn giao base

## Bước bắt buộc trước khi triển khai

Đọc [Bảng tra cứu và quy tắc](00_TU_KHOA_VA_QUY_TAC.md#quy-trinh-giai-doan) cùng các quy tắc bắt buộc trước khi viết code. Ở đầu giai đoạn 4, review và bổ sung/chốt trong bảng tra cứu các mục cần cho Locust, scenarios/CLI, fixtures, metrics và artifacts; ghi mapping giữa các tầng, tái sử dụng ID đã có và chỉ thêm ID khi thiếu. Chỉ chốt phần cần cho giai đoạn này.

Giai đoạn 4 **đang triển khai**, đã đăng ký TERM-059–067 trước code. Bộ kiểm thử, runner Locust và notebook đã được hiện thực; trạng thái kiểm chứng ở [kết quả giai đoạn 4](#ket-qua-giai-doan-4). Quyết định nghiệp vụ, API và giá trị đã thống nhất vẫn phải giữ; chưa có hàng tra cứu không cho phép tự đổi yêu cầu.

Trước khi đóng giai đoạn, đối chiếu implementation và kết quả kiểm thử với bảng tra cứu; cập nhật các mục liên quan và lịch sử thay đổi nếu tên, mapping hoặc hợp đồng đã đổi.

## 1. Phạm vi và trạng thái

Tài liệu này giữ hợp đồng nghiệm thu và ghi trạng thái triển khai bước cuối của đợt refactor base. Mã kiểm thử hệ thống, ba workload Locust, CLI chuẩn bị/chạy/hậu kiểm/báo cáo/dọn dữ liệu, Compose tải và notebook Node.js/PostgreSQL 16 đã tồn tại trong repository. Unit/integration/browser/Python tests và ba smoke tải local đã chạy thành công. Theo yêu cầu mới, dừng ma trận local để bàn giao commit/push cho người dùng chạy Kaggle: lượt local đầu đã hủy, 17 lượt còn lại `NOT RUN`; baseline local là tùy chọn. Kaggle chưa được thực thi, 18 lượt giữ `NOT RUN`. Giai đoạn giữ `DANG_THUC_HIEN` trong khi chờ kiểm chứng tải Kaggle.

Đầu vào là kết quả của [bước 01](01_NEN_TANG_DATABASE_VA_XAC_THUC.md), [bước 02](02_PHONG_CHAT_VA_PHAN_QUYEN.md) và [bước 03](03_NHAN_TIN_REALTIME_VA_GIAO_DIEN.md). Hoàn tất kiểm thử unit/API của từng bước trước khi chạy bộ kiểm thử trong tài liệu này. Không đưa các phương án cải tiến cloud trong các tài liệu `docs` cũ vào tiêu chí nghiệm thu base.

Môi trường cần nghiệm thu: Node.js 24 với backend JavaScript CommonJS, Express 5, Prisma 7, PostgreSQL 16, Socket.IO, session PostgreSQL hết hạn sau 24 giờ, file lưu cục bộ và URL file công khai. Frontend dùng JavaScript ES modules. Database tạo mới; không có migration dữ liệu MySQL hoặc nghĩa vụ giữ API cũ. Giao diện theo phong cách Discord, gồm phòng chat và các chức năng hiện có trong mã reference.

HTTP dùng camelCase, thành công có dạng `{data: DTO | array | {}}`, lỗi có dạng `{error: {code, message}}`. Đăng nhập trả `{data: {sessionId, expiresAt, user}}`. Các route `/api/chatrooms/...` theo hợp đồng ở các bước trước. Bài thử phải kiểm tra DTO, không chỉ kiểm tra HTTP 200.

## 2. Đầu ra đã hiện thực

| Đường dẫn | Trách nhiệm |
| --- | --- |
| `tests/integration/system.test.js`, `tests/e2e/` | Kiểm thử lifecycle HTTP + PostgreSQL + filesystem + Socket.IO thực; kiểm thử trình duyệt cho các luồng chính |
| `load/locustfile.py` | Ba lớp/kịch bản `ReadApiUser`, `SharedRoomsChatUser`, `HotRoomChatUser`; không tự tạo tài khoản/phòng trong tác vụ đo |
| `load/socket_metrics.py` | Socket.IO client hợp tác với gevent, custom Locust request events, registry ghép message/event và số liệu delivery |
| `load/runner.py`, `load/tests/` | Điều khiển phase, barrier, reset/drain và kiểm thử correlation/phase/metric |
| `load/requirements.in`, `load/requirements.lock` | Dependency trực tiếp và toàn bộ version Python đã khóa sau khi kiểm tra tương thích |
| `load/scripts/` | Chuẩn bị fixture, chạy từng lượt/ma trận, kiểm tra hậu điều kiện, lấy mẫu tài nguyên, tổng hợp và dọn đúng dữ liệu thử |
| `load/compose.yaml`, `load/Dockerfile`, `load/localdbinit.sh` | Ba service tải cô lập và role load không có quyền superuser; app development dùng Compose ở gốc riêng |
| `load/kaggle/` | Notebook hướng dẫn dựng Node.js + PostgreSQL 16 và chạy đúng script/dataset của local |
| `load/README.md` | Thao tác local/Kaggle, biến môi trường, cấu trúc artifact và cách đọc số liệu |
| `artifacts/load/` | Đầu ra từng lượt chạy; không đưa secret, session token hay file lớn vào Git |
| `README.md`, `.env.example`, cấu hình Compose | Hướng dẫn cài mới, chạy, test, reset database thử và các giới hạn của base |

Các script npm đã có trong `package.json`:

```text
npm run test:unit
npm run test:integration
npm run test:e2e
npm test
npm run load:prepare -- <tham số>
npm run load:run -- <tham số>
npm run load:verify -- <tham số>
npm run load:report -- <tham số>
npm run load:cleanup -- <tham số>
npm run load:matrix -- <tham số>
```

`npm test` chạy tổng hợp ba bộ `test:unit`, `test:integration`, `test:e2e`, dừng với exit code khác 0 nếu một bộ thất bại. Các script `load:*` là wrapper có kiểm tra tham số để local và Kaggle gọi cùng logic; chúng được phép gọi Python Locust đã cài trong virtual environment. Không cần viết lại runner riêng trong notebook.

## 3. Môi trường kiểm thử và fixture

### 3.1. Cách cô lập

- Dùng database riêng, ví dụ `messenger_test` cho tự động và `messenger_load` cho tải; tài khoản DB của runner chỉ có quyền trên database thử tương ứng. Không lấy mặc định database đang dùng để phát triển nếu thiếu biến cấu hình.
- Cấu hình riêng `DATABASE_URL`, thư mục file và thư mục artifact cho mỗi suite/lượt. Tên biến cấu hình thực tế phải đồng nhất với bước 01/03; runner không tự phát minh một đường dẫn ngoài cấu hình ứng dụng.
- Mỗi run có `runId` và manifest ghi DB đích, thư mục file, fixture seed, commit, tài khoản/phòng/message thuộc run. Các thao tác reset/cleanup kiểm tra đúng DB và root thử trước khi thay đổi dữ liệu.
- Kiểm thử không dùng mock repository thay PostgreSQL ở các ca kiểm tra transaction, FK, pagination, quyền hoặc session. Mock/thay thế có kiểm soát chỉ dùng để tiêm lỗi tại ranh giới filesystem/repository; không thêm endpoint tiêm lỗi công khai vào ứng dụng.
- Fixture dùng UUID cố định theo seed và thời gian xác định cho các ca cursor; không phụ thuộc vào thứ tự test. Không log mật khẩu/sessionId trong artifact thông thường.
- Mở app trên port kiểm thử độc lập; đóng HTTP server, Socket.IO client/server, Prisma, trình duyệt, worker và handle file ở cuối. Suite phải kết thúc được bằng chính nó.

### 3.2. Fixture chức năng

Tạo tối thiểu chủ phòng A, thành viên B, thành viên C, quản trị viên D và người ngoài E; hai phòng public/private; hai phiên của cùng một người dùng; một user không có avatar. Bổ sung file nhỏ hợp lệ, file rỗng, file quá giới hạn, tên chứa đường dẫn, nội dung Unicode và nhiều message có cùng millisecond.

Mỗi ca test bắt đầu từ fixture riêng hoặc transaction/setup riêng. Kiểm tra trạng thái sau thao tác ở cả API lẫn DB, gồm cột quyền, `is_in_room`, session và danh sách attachment. Không lấy một test trước làm điều kiện ngầm của test sau.

## 4. Kiểm thử toàn hệ thống bắt buộc

Unit/API của các bước 01–03 đã kiểm tra từng rule. Bước 04 bổ sung các luồng đi qua nhiều lớp và các ranh giới dễ bị sai khi đổi mô hình.

### 4.1. Đăng ký, đăng nhập, session và hồ sơ

1. Đăng ký A; xác minh user và credential được ghi cùng transaction, password không xuất hiện trong DTO/log/event. Đăng nhập A nhận `sessionId`, `expiresAt`, `user`; gọi `/api/auth/me` bằng Bearer session và kết nối Socket.IO bằng `auth: {sessionId}`.
2. Đăng ký trùng username khác chữ hoa/thường và hai đăng ký đồng thời cùng username: chỉ một user/credential hoàn chỉnh, lỗi còn lại là lỗi nghiệp vụ theo hợp đồng. Không có user thiếu credential.
3. Kiểm tra mật khẩu Unicode và giới hạn byte bcrypt đã chốt ở bước 01; không dùng số code unit JavaScript làm thay thế cho số byte mật khẩu. Các giới hạn ký tự cho tên/nội dung dùng Unicode code points theo hợp đồng.
4. Sửa display name, presence, status text; HTTP trả UserDTO, peer nhận `USER_UPDATED` với payload object. Trường bị bỏ qua phải được giữ nguyên; giá trị trống/null xử lý đúng quy định, không ghi đè bằng `undefined`.
5. Hai phiên của một user: đăng xuất một phiên vô hiệu hóa đúng phiên đó, phiên còn lại hoạt động; presence theo quy tắc đã chốt. Phiên hết hạn và phiên đã logout không được gọi API hoặc gửi command trên socket đang mở. Thiết lập thời gian/expiry trong fixture để test nhanh, không chờ 24 giờ thật.
6. Session giả, thiếu session, session hết hạn ở handshake, UUID sai và JSON lỗi đều có response/ack rõ ràng; không lộ stack trace hoặc chuỗi kết nối DB.

### 4.2. Phòng, thành viên và phân quyền

1. A tạo phòng: room + owner membership có đủ quyền được commit cùng nhau. Duyệt public listing, mine, overview, preview invite và join bằng link/code đúng quy định.
2. E đọc public history/overview theo quyền đọc công khai; E không đọc nội dung private khi chưa join. Invite code chỉ xuất hiện cho đối tượng có quyền xem; code đổi làm code cũ mất hiệu lực.
3. B join public/private, leave, join lại; owner không được leave trước khi chuyển quyền hoặc xóa phòng. Không sinh membership trùng khi join đồng thời.
4. D thực hiện kick, ban, unban, mute, unmute theo quyền. Ban giữ bản ghi trạng thái nhưng loại khỏi phòng; unban không tự cấp lại quyền cũ. User bị ban không thoát cấm bằng leave/join lại.
5. Kiểm tra từng bit quyền và mask không hợp lệ; admin không cấp quyền mình không có, không tự nâng quyền grant, không can thiệp owner hoặc admin cùng cấp trái quy định. Việc ẩn nút trên giao diện không thay thế kiểm tra server.
6. Chuyển owner thành công: owner mới, quyền owner mới và quyền owner cũ cùng nhất quán. Tiêm lỗi giữa các bước phải rollback toàn bộ.
7. Xóa phòng làm sạch message, attachment rows, memberships và asset metadata thuộc phòng trong cùng database transaction; chỉ bytes file/avatar vật lý được dọn sau commit. Kiểm tra các socket cũ không còn gửi/nhận dữ liệu của phòng bị xóa.

### 4.3. Message, lịch sử, file và DTO

1. B gửi HTTP `{content, uploadedFiles: [{attachment, fileName}]}`; kiểm tra MessageDTO và lịch sử. Gửi Socket.IO `message:send` với `{roomId, content}` chỉ cho text; cả hai đường đi dùng cùng validation/quyền/persistence.
2. MessageDTO phải gồm `id`, `roomId`, `senderId`, `sender: UserDTO`, `content`, `attachments: URL[]`, `sentAt`. Timestamps trả JSON number sau kiểm tra safe integer; không rò BigInt, Prisma row hoặc đường dẫn filesystem nội bộ.
3. Kiểm tra text trống, attachment-only qua HTTP, 4000/4001 code points, emoji, 5/6 attachments, decoded file vượt 5 MiB, body vượt trần HTTP và base64 sai. Không so kích thước base64 với kích thước file nhị phân.
4. Đọc history theo cursor đến hết dữ liệu có timestamp trùng nhau: không trùng, không thiếu, thứ tự `(sent_timestamp DESC, chat_message_uuid DESC)` nhất quán. Cursor của phòng khác bị xử lý theo hợp đồng; tìm kiếm `%`, `_`, ký tự escape, chữ hoa/thường và Unicode không làm thay đổi ý nghĩa lọc ngoài quy định.
5. Sửa message: chỉ người gửi có quyền edit hợp lệ, không bị mute; giữ/xóa attachment đúng lựa chọn. Xóa message của mình và của người khác tuân theo quyền delete. Thử truyền roomId khác với room của message.
6. URL attachment/avatar công khai tải được sau khi tạo và qua khởi động lại app; tên file chứa `../`, dấu phân cách Windows hoặc ký tự đặc biệt không thoát khỏi root lưu trữ. Xóa avatar/message/phòng làm URL tương ứng trả kết quả thiếu file theo hợp đồng. URL công khai không được hiểu là endpoint cần Bearer token.
7. Tiêm lỗi ghi DB sau upload, lỗi ghi file và lỗi transaction: DB không có bản ghi nửa chừng, không trả thành công giả. Nếu chỉ dọn file vật lý thất bại sau commit thì API vẫn phản ánh kết quả DB thành công, ghi log để dọn lại; không giả vờ rollback DB đã commit. Không tuyên bố filesystem và PostgreSQL có distributed transaction.

### 4.4. Realtime qua nhiều client

Chạy ít nhất ba client thật A/B/E. A/B thuộc cùng phòng, E thuộc phòng khác; mỗi client đăng ký handler trước khi thao tác. Chờ điều kiện/event có timeout hữu hạn, không dùng sleep cố định để đoán server đã hoàn thành.

| Nhóm | Các event phải được kiểm tra |
| --- | --- |
| Kết nối | `CONNECTED` |
| Message | `MESSAGE_CREATED`, `MESSAGE_EDITED`, `MESSAGE_DELETED` |
| Thành viên | `MEMBER_JOINED`, `MEMBER_LEFT`, `MEMBER_KICKED`, `MEMBER_BANNED`, `MEMBER_UNBANNED`, `MEMBER_MUTED`, `MEMBER_UNMUTED`, `MEMBER_PERMISSIONS_CHANGED` |
| Phòng và người dùng | `OWNER_TRANSFERRED`, `ROOM_UPDATED`, `ROOM_DELETED`, `USER_UPDATED` |

Mọi event truyền qua `realtime:event` có `{type, payload}` và **payload là object**, không phải JSON string lồng. Payload cụ thể và đối tượng nhận theo bước 03. Kiểm tra người gửi, peer đúng phòng, user bị kick/ban nhận thông báo dành cho mình và người ngoài không nhận dữ liệu trái quyền.

Ack thành công là `{ok: true, data}`; lỗi là `{ok: false, error: {code, message, status}}`. Kiểm tra ack/event cho cả gửi qua HTTP và socket. Chỉ broadcast sau commit; transaction thất bại hoặc retry không phát sự kiện từ lần thử chưa commit. Bản ghi DB, ack và event dùng cùng message ID.

Client reconnect cần tải lại lịch sử để bù khoảng mất kết nối và gộp message theo ID. Base chưa có hàng đợi bền vững hoặc cơ chế replay Socket.IO; không nghiệm thu bằng lời hứa delivery exactly-once trong mọi tình huống. Bài thử phải chỉ ra duplicate UI đã được xử lý theo ID và message thật trong DB sau reconnect.

### 4.5. Đồng thời và khóa transaction

Các command thay đổi room/member/message dùng cùng quy tắc khóa room của bước 02/03, kiểm tra quyền và ghi dữ liệu trong một transaction. Có retry hữu hạn cho lỗi serialization/deadlock; file I/O và broadcast không được chạy lại trong callback transaction.

- Ban lấy khóa trước send: send sau đó phải thấy membership đã ban và thất bại, không có message/event mới.
- Send lấy khóa trước ban: message có thể commit trước; ban tiếp theo thành công, mọi send sau ban đều bị từ chối. Không viết test đòi hủy message đã commit hợp lệ trước ban.
- Lặp tương tự cho mute/send, hạ quyền/edit, xóa room/send và chuyển owner/leave. Dùng barrier/transaction có điều khiển để tạo đúng thứ tự cạnh tranh, không dựa vào xác suất chạy Promise đồng thời.
- Lỗi retry chỉ tạo một message, một kết quả nghiệp vụ và một broadcast sau commit; UUID/thời gian của một command ổn định giữa các lần thử nội bộ. Nếu hết số lần retry thì trả lỗi nhất quán.
- Room khác không cần chờ khóa room đang bị giữ. Việc khóa theo room là lựa chọn đơn giản của base; ảnh hưởng của nó cần được nhìn thấy ở kịch bản hot room.

### 4.6. Giao diện và vận hành

Kiểm thử trình duyệt: đăng nhập → tạo/join public/private → gửi text/file → edit/delete → moderation/chuyển owner → logout. Chạy hai phiên trình duyệt để xác minh cập nhật peer, danh sách phòng và badge cục bộ theo phạm vi đã chốt ở bước 03; không thêm read receipt hoặc unread count bền vững. Kiểm tra tải lại trang, reconnect, trạng thái loading/lỗi và màn hình hẹp.

Gửi nội dung giống HTML/script trong display name, message, tên file, room name; giao diện phải render như dữ liệu, không thực thi. Trạng thái disabled/ẩn nút phải khớp server nhưng server vẫn chặn request trực tiếp trái quyền.

Kiểm tra cài sạch theo README, migration PostgreSQL mới, restart app giữ dữ liệu/file/session, shutdown đóng kết nối, và cấu hình thiếu/sai báo lỗi dễ xác định. Không thực hiện deploy hoặc mở URL công khai để nghiệm thu.

## 5. Baseline Locust cần đo

### 5.1. Phân biệt với artifact Java đã có

[Báo cáo `KIEMTAI.md`](../../ktpm-chatroom/notebooks/KIEMTAI.md) mô tả Java trên Kaggle ở 50/100 users, ramp 5 users/giây, mỗi lượt 60 giây. [Archive gốc](../../ktpm-chatroom/notebooks/kiemthu_software.zip) chứa `tutorial_kaggle.ipynb` và hai HTML trong `kaggle_report/`.

Đã đọc notebook trong archive: nó pin `locust==2.32.9`, đăng ký/đăng nhập và tạo một phòng cho mỗi user trong `on_start`, sau đó gọi health, listing, mine, overview, me. Nó **không kiểm thử gửi message, broadcast, Socket.IO hoặc độ trễ tới người nhận**. Các số Java không được dùng làm kết quả cho Node.js mới.

Provenance cũng chưa đồng nhất: markdown ghi 2.228 requests cho 50 users, còn aggregate trong HTML `kaggle_load_50_user.html` là 2.380. Nếu trích dẫn số Java, ghi rõ lấy từ artifact nào; không ghép số từ các lượt khác nhau. Mục tiêu bước này là tạo baseline Node có script/dataset/commit và khoảng đo rõ ràng, không suy luận khả năng mở rộng từ hai giá trị RPS của workload đọc cũ.

### 5.2. Dependency và transport

- Dùng Python với Locust `2.32.9` để có mốc so với notebook reference; kiểm tra nó chạy được trên bản Python đã chọn. Dùng `python-socketio` major 5 và Engine.IO major 4 tương thích Socket.IO server major 4; pin **exact version đã chạy thành công** của tất cả dependency, gồm transport và gevent, trong lock file ở thời điểm triển khai.
- Chốt `transports=["websocket"]` cho baseline chat để giữ điều kiện giữa các lượt; bài E2E riêng kiểm tra fallback/polling nếu ứng dụng bật. Ghi transport thật trong manifest, không gọi một bài polling là bài WebSocket.
- Socket client phải hợp tác với gevent: kiểm tra patch/import order, I/O và các vòng chờ. Không dùng `time.sleep` chặn thread, không chạy một vòng `wait()` vô hạn trong task, không giả sử Locust tự ghi nhận emit/event như HTTP.
- Wrapper socket phát custom request events cho connect và ack, dùng monotonic timer, khai báo `request_type`, `name`, `response_time`, `response_length`, `exception` đúng Locust API. Receiver callback cập nhật registry/metric riêng. Kiểm tra bằng smoke test 2–3 clients trước khi nâng lên 50/100.
- Baseline dùng một Locust process/worker trên cùng host với các client, với shared registry và cùng đồng hồ monotonic. Chưa dùng distributed workers. Nếu mở rộng sau này phải thiết kế aggregation/correlation và clock; không trừ timestamp từ hai máy khác nhau để báo latency.

Nguồn API của runner: [Locust custom protocol](https://docs.locust.io/en/2.32.9/testing-other-systems.html), [Locust running configuration](https://docs.locust.io/en/2.32.9/configuration.html) và [python-socketio client](https://python-socketio.readthedocs.io/en/stable/client.html). Bộ dependency trong `requirements.lock` được cài với Python 3.10.19 của container baseline và kiểm tra bằng unit tests/smoke thực; notebook yêu cầu cùng patch. Tương thích Kaggle vẫn chờ thực thi notebook.

### 5.3. Dataset cố định

`load:prepare` tạo seed riêng cho run với:

- 100 tài khoản, credential và session hợp lệ; session được tạo/đăng nhập trong giai đoạn setup. Không chạy bcrypt/register/login trong vòng đo baseline.
- 10 phòng public, mỗi phòng 1.000 message lịch sử với thứ tự/timestamp biết trước; một hot room riêng có 1.000 message tương tự. Manifest lưu UUID phòng, cursor mẫu và checksum dataset nền.
- Cùng một tập 100 tài khoản được dùng ở mọi mức tải. Với 10 phòng chat, user `i` thuộc nhóm `i % 10`; 50 users có 5 users/phòng, 100 users có 10 users/phòng. Owner phải nằm trong nhóm; không có membership phụ làm recipient ngoài nhóm.
- Với hot room, toàn bộ user đang hoạt động thuộc cùng một phòng. Các phòng khác vẫn có fixture nhưng không có socket tham gia luồng nhận trong kịch bản này.
- Run 50 users dùng cùng 50 tài khoản đầu của dataset. Tạo mới/reset đúng database thử trước từng lượt để history và số membership không tăng qua các lần đo. Seed theo seed cố định; message sinh trong đo có namespace/run manifest riêng.

Fixture chỉ cần file nhỏ cho smoke/E2E. Ba baseline dưới đây không đo tải upload/avatar; không thêm upload nặng vào cùng phép đo rồi so trực tiếp với read/chat baseline.

### 5.4. Ba kịch bản

| Scenario | Hành vi khi đo | Đối tượng nhận kỳ vọng |
| --- | --- | --- |
| `read-api` | HTTP đọc với trọng số: me 1, public listing 1, mine 1, overview 2, history 5; `limit` và cursor lấy từ manifest | Không đo broadcast |
| `shared-rooms-chat` | 60% task gửi text qua socket, 20% gửi text HTTP, 15% history HTTP, 5% search HTTP; 10 nhóm phòng như trên | Các socket user khác cùng nhóm đã qua ready barrier |
| `hot-room-chat` | Cùng tỉ lệ, độ dài payload và pacing của shared rooms; chỉ đổi mọi user vào một room | Mọi socket user khác trong hot room đã ready |

Pacing của cả ba: sau mỗi task chờ ngẫu nhiên 0,5–2,0 giây theo seed được ghi; mỗi sender tối đa một send đang chờ kết quả, dù qua HTTP hay socket. Hai đường gửi dùng cùng text 128 Unicode code points hoặc tập text xác định cùng kích thước; search dùng query/cursor xác định từ fixture. Không dùng nội dung tăng kích thước theo thời gian. Health chỉ kiểm tra readiness ngoài khoảng đo, không dùng để tăng RPS baseline.

Mức tải 50/100 là **số user hoạt động đồng thời**, không phải 50/100 RPS. Shared/hot room tăng fan-out khác nhau: với 50 users, mỗi send có lần lượt 4 và 49 peer recipients; với 100 users là 9 và 99. Nếu mỗi user có nhiều socket thì phải có kịch bản riêng, không lẫn vào baseline một socket/user.

### 5.5. Lịch chạy mỗi lượt

Ma trận chuẩn là `3 scenarios × 2 mức users × 3 lần lặp = 18 lượt`. Theo yêu cầu mới của người dùng, baseline đầy đủ trên local là tùy chọn: đã dừng lượt local đầu và giữ các lượt còn lại `NOT RUN`, ưu tiên bàn giao source để chạy ma trận trên Kaggle. Ba smoke local vẫn là bằng chứng runner hoạt động, không thay thế số đo baseline. Không chạy đồng thời nhiều lượt trên cùng app/DB.

1. Chuẩn bị DB/file root riêng và fixture; start app, chờ DB/HTTP readiness; lưu thời gian setup riêng.
2. Ramp 5 users/giây: 50 users cần khoảng 10 giây, 100 users cần khoảng 20 giây. Đợi toàn bộ login/socket connect và handler sẵn sàng; kiểm tra active membership đã chuẩn bị cho đúng room. Client không gửi lệnh join Socket.IO room tùy ý: việc xác thực và audience do server quản lý. Ghi timeout readiness trong manifest.
3. Ready barrier đóng danh sách user/socket tham gia. Nếu thiếu client thì lượt **không hợp lệ**, không âm thầm đo với ít user hơn mục tiêu.
4. Warm-up 60 giây sau khi đạt đủ user. Sau warm-up, chờ các thao tác đang bay kết thúc trong timeout hữu hạn trước khi reset thống kê; ghi thời điểm bắt đầu đo thực tế. Reset cả Locust stats và custom counters/registry cần thiết, không chỉ một trong hai.
5. Measurement 180 giây; không tạo/join/leave thêm user trong khoảng này. Đánh dấu phase cho từng thao tác để setup/warm-up không chảy vào kết quả measurement.
6. Dừng phát send/request mới; chờ drain tối đa 10 giây, resolve timeout, đối chiếu DB/events rồi xuất artifact. Latency/outcome của thao tác phát trong measurement được tính về lượt đó; throughput dùng đúng 180 giây, không cộng drain vào mẫu số.
7. Lưu dữ liệu kiểm chứng và log trước khi cleanup. Đóng client/process thuộc run; dọn đúng fixture/root của run nếu yêu cầu. Chuẩn bị lại seed trước lần lặp tiếp theo.

Không chỉ dùng `locust -t 180s --reset-stats`: thời gian chạy đó chưa bao gồm ready barrier + warm-up 60 giây và reset ngay sau spawn không tự loại warm-up. Runner phải điều khiển rõ các phase và timestamp, hoặc cấu hình LoadTestShape/hooks tương đương có test xác minh.

## 6. Đo HTTP, socket ack và delivery riêng biệt

### 6.1. HTTP và ack

- HTTP: count, success/error theo status và DTO, RPS, p50/p95/p99, timeout. Chuẩn hóa name như `/api/chatrooms/:id/history` để không tạo một dòng cho mỗi UUID. HTTP 200 có body lỗi/DTO sai vẫn phải đánh dấu failure.
- HTTP send: ghi riêng attempts, success/error/timeout/indeterminate và RTT từ trước POST đến response đầy đủ; dùng MessageDTO.id từ response thành công để ghép delivery. Không gọi RTT HTTP là socket ack và không gộp POST message với các request history/search khi báo latency gửi.
- Socket connect: số attempt/success/failure, thời gian kết nối và disconnect/reconnect. Tách khỏi steady-state send stats.
- Socket send ack: từ ngay trước emit đến khi ack của command đó tới; ghi latency p50/p95/p99, ack ok, ack lỗi nghiệp vụ, timeout, exception. Phản hồi `{ok:false,...}` là failure của send baseline, không tính thành công vì callback đã tới.
- Timeout HTTP send, socket ack và delivery mặc định cho runner là 5 giây, ghi trong manifest. Đây là thời hạn quan sát của bài thử, **không phải SLO sản phẩm**. Có thể thay đổi bằng tham số nhưng phải giữ cùng giá trị khi so các lượt.

### 6.2. Từ gửi đến người nhận khác

Không dùng RTT HTTP hoặc socket ack làm thay thế thời gian nhận message. Cần ghi `send → OTHER recipient` cho cả hai đường gửi, bao gồm mọi peer receiver kỳ vọng, với cùng message ID.

Quy trình correlation phía load client, không thêm trường benchmark vào production DTO/schema:

1. Trước emit hoặc POST, sender tạo bản ghi đo cục bộ gồm `runId`, transport `socket`/`http`, sender/socket/room, sequence cục bộ, `t_send`, phase và danh sách peer recipients đã ready. Mỗi sender chỉ có một command gửi đang chờ kết quả.
2. Ack socket hoặc response HTTP thành công trả MessageDTO có `id`; registry ghép bản ghi gửi với server message ID. Cùng lúc, mọi receiver lưu `{messageId, receiverId, t_receive}` vào buffer ngay khi thấy `MESSAGE_CREATED`.
3. Event đến trước ack/response vẫn được ghép sau; không làm mất event vì chưa biết ID ở thời điểm callback. Registry/buffer giới hạn kích thước và được dọn sau deadline/drain.
4. Với mỗi `(messageId, expectedReceiverId)`, lấy lần nhận hợp lệ đầu tiên và tính `t_receive - t_send` bằng cùng monotonic clock của process. Bản sao thứ hai trở đi tăng duplicate counter. Event cho chính sender không được tính là peer delivery; kết quả vẫn được nhóm theo transport của lần gửi.
5. Socket disconnect sau ready barrier không làm giảm danh sách recipients hồi tố. Các delivery thiếu vẫn xuất hiện trong thống kê và được chú thích cùng disconnect. Không thay expected audience bằng số người thực tế đã nhận.
6. Ack/response mất khiến không ghép được server ID thì attempt là `indeterminate`, được tính failure/timeout của đúng transport; không tự resend và không tự coi DB chưa ghi. Các event chưa ghép được có counter riêng. Phân bố peer latency/delivery rate chỉ áp dụng tập send có ID đã xác định; báo rõ số attempt indeterminate nằm ngoài mẫu đó, tách HTTP và socket.

Không cần nhét correlation token thêm vào `content` hoặc vượt giới hạn 4000 code points. Nếu một phép thử bổ sung lựa chọn marker trong nội dung thì marker là một phần message và phải tính trong giới hạn đó. Cả HTTP/socket trong Locust và E2E dùng cùng nguyên tắc correlation; attempts, timestamp phase và outcome luôn gắn transport.

Các số bắt buộc:

| Chỉ số | Cách tính/ý nghĩa |
| --- | --- |
| Send attempts / success / errors / timeout | Đếm command của measurement theo transport; HTTP dùng response, socket dùng ack |
| Indeterminate sends | Ack/response không xác định được kết quả, tách transport; không đổi tên thành mất message |
| Expected peer deliveries | Tổng số peer recipients đã chốt của các message xác định ID |
| Unique peer deliveries | Cặp `(messageId, receiverId)` nhận lần đầu trong deadline |
| Missing / late / duplicate | Không nhận trong deadline; nhận sau deadline; nhận nhiều lần cho cùng cặp. Late là phân loại bổ sung của delivery trễ, không cộng lần nữa vào unique đúng hạn |
| Peer delivery rate | Unique đúng hạn / expected; luôn kèm mẫu số và số indeterminate sends |
| Peer latency p50/p95/p99/max | Mẫu lần nhận đầu đã ghép, tách đúng hạn/trễ; không điền timeout thành latency thành công |
| Disconnect/reconnect / unauthorized events | Mất kết nối, nối lại và event nhận trái expected room/audience |

HTTP send, socket ack và delivery phải khác tên/type trong thống kê; HTTP vẫn dùng request events của HttpUser, không phát thêm một event request trùng cho cùng POST. Một send có thể có 99 delivery samples; không cộng HTTP request + socket ack + 99 deliveries rồi gọi là API RPS. Xuất bảng theo từng nhóm/transport và rate riêng. Percentile delivery có thể thấp dù mất nhiều message; luôn đọc kèm delivery rate và timeout.

### 6.3. Hậu kiểm và tài nguyên

`load:verify` kiểm tra DB message count/IDs cho các send ack ok hoặc HTTP thành công, nội dung và sender/room đúng; không có message của user không có quyền hoặc duplicate ID. Với timeout ack/response, kiểm tra theo dữ liệu có thể truy vết và ghi “không xác định” nếu thiếu bằng chứng; không sửa kết quả thành thành công dựa trên tổng count xấp xỉ.

Lưu CPU/RSS app, CPU/RSS load generator, CPU/RAM PostgreSQL, số kết nối DB, dung lượng database/file và event-loop lag nếu instrumentation base đã có. Nếu chưa có metric thì ghi thiếu, không tự dựng giá trị. Quan sát log exception, deadlock/retry và giới hạn connection pool. Cùng một host chạy app + DB + generator có tranh chấp tài nguyên; nếu generator bão hòa, kết quả không đủ để kết luận giới hạn của backend.

## 7. Cách chạy local

Compose tải tại [`load/compose.yaml`](../../load/compose.yaml) gồm đúng ba service: `db`, `app`, `locust`. Compose development ở gốc vẫn gồm `db` và `app`; hai cấu hình có project/volume riêng. Giao diện được phục vụ bởi app, không cần thêm service frontend, Redis, MinIO, worker queue hoặc load balancer ở base này.

Thiết lập Node/Python và bốn biến `LOAD_*` theo [`load/README.md`](../../load/README.md) trước khi chạy. Ví dụ một lượt chuẩn:

```bash
npm run load:prepare -- --environment local --run-id local-shared-50-r1 --seed 20261206
npm run load:run -- --environment local --run-id local-shared-50-r1 --scenario shared-rooms-chat --users 50 --spawn-rate 5 --warmup-seconds 60 --measure-seconds 180 --drain-seconds 10
npm run load:verify -- --run-id local-shared-50-r1
npm run load:report -- --run-id local-shared-50-r1
npm run load:cleanup -- --run-id local-shared-50-r1
```

Các suite test tự tạo/start app riêng với cấu hình test. Sau khi PostgreSQL sẵn sàng, `load:prepare` chốt database thử và `UPLOAD_ROOT` theo run, áp dụng migration vào DB mới rồi mới seed; nếu app của lượt trước còn dùng chúng thì dừng app đó trước khi reset. `load:run` chỉ start/restart service `app` sau prepare thành công, với đúng `DATABASE_URL`/`UPLOAD_ROOT` đã ghi trong manifest và chờ readiness, không tận dụng app đang chạy với cấu hình phát triển. Không reset database hoặc file root phát triển.

Wrapper local chạy Locust trong service `locust` với host nội bộ `http://app:3000`; browser/HTTP smoke từ host dùng `http://127.0.0.1:3004`. Database dùng service name `db:5432` trong network; port publish lấy từ `LOAD_DATABASE_URL`. Volume/file root và output được đặt theo run; CLI không đọc `.env` development. Điều kiện network/port và biến bắt buộc đã ghi tại [`load/README.md`](../../load/README.md).

Lặp với `read-api`, `hot-room-chat`, 100 users và ba repetition, hoặc dùng `npm run load:matrix -- --environment local --matrix-id <id> --seed 20261206`. Matrix ghi trước 18 hàng `NOT RUN`, chạy tuần tự rồi verify/report/cleanup từng lượt, dừng và giữ trạng thái khi lỗi. Thêm `--smoke` để kiểm tra ba workload với 3 users và khoảng đo ngắn. `load:cleanup` chỉ dọn fixture/root/volume được manifest xác nhận; không dùng `docker compose down -v` mặc định để dọn dữ liệu development.

## 8. Notebook Kaggle

[`messenger_load.ipynb`](../../load/kaggle/messenger_load.ipynb) và [`bootstrap.py`](../../load/kaggle/bootstrap.py) dựng **Node.js và PostgreSQL 16 ngay trong notebook**, không chỉ chạy Locust gọi máy local và không chạy Java của reference. Mã notebook/codecells đã được kiểm tra syntax và bootstrap guards đã được kiểm tra local; cài package và ma trận Kaggle **chưa chạy**, 18 lượt đều `NOT RUN`. Không giả định có Docker daemon hoặc systemd. Notebook dùng process do nó tạo và theo dõi, không cần mở cổng/tunnel/public endpoint.

### 8.1. Trình tự cell

1. Tạo thư mục riêng dưới `/kaggle/working`; ghi CPU, RAM, OS, kernel, Python và thời gian. Bật Internet nếu cần tải repository/package; ghi trạng thái và cách lấy source trong manifest.
2. Lấy đúng commit của `https://github.com/tuld1806/messenger.git`, cùng lockfile và script/dataset. Cell bắt buộc điền đủ SHA 40 ký tự đã push, không dùng clone HEAD/branch làm định danh phiên bản. Không đưa secret/đăng nhập Git vào notebook được chia sẻ.
3. Cài Node.js **24.23.0**, PostgreSQL **16**, Python **3.10.19** trong venv và các dependency khóa. Python patch khác được thay bằng toolchain 3.10.19 riêng; không tự thay Python hệ thống. PostgreSQL package mặc định của notebook không đương nhiên là major 16: kiểm tra `node --version`, `postgres --version`, `psql --version`, Python và `pip freeze`; dừng nếu sai. Ghi nguồn package và version thực tế.
4. Khởi tạo PostgreSQL bằng công cụ PostgreSQL 16 dưới user không phải root và data directory notebook riêng; start process PostgreSQL do notebook theo dõi, chờ `pg_isready`, tạo database thử. Nếu notebook chạy root, cell phải chuyển quyền/chạy dưới user DB thay vì chạy `initdb` bằng root.
5. Chạy `npm ci`; generate Prisma, áp dụng migration vào database thử mới sau khi PostgreSQL đã sẵn sàng. Việc seed/reset chỉ nhắm database notebook của run.
6. Start app Node bằng `subprocess.Popen`, truyền env qua object, redirect log ra file; lưu handle/PID của chính process đó. Bind loopback, chờ readiness có timeout và kiểm tra process còn sống. Không dùng `pkill` chung để dừng tiến trình không thuộc run.
7. Chạy smoke API/socket 2–3 clients, rồi đúng `load:prepare`, `load:run`, `load:verify`, `load:report` với `--environment kaggle`. Runner dừng app trước reset và start lại với DB/`UPLOAD_ROOT` của lượt như local. Ứng dụng, PostgreSQL và Locust đều nằm trong notebook; host đo là loopback tới app.
8. Lặp ma trận 18 lượt nếu thời lượng/quota cho phép; lượt không chạy phải ghi `NOT RUN`, không nội suy từ 50 lên 100 users. Lưu artifact và tổng hợp trước khi dọn.
9. Trong `finally`, dừng đúng Locust/app/DB process đã tạo, đóng file log; giữ artifact trong `/kaggle/working`. Export artifact là file đầu ra notebook; việc publish/chia sẻ notebook hoặc báo cáo là thao tác riêng của người dùng.

Không nhúng một bản sao locustfile khác vào cell rồi quên cập nhật repository. Notebook phải gọi file trong cùng commit. Ghi package cache/network, số core thực tế và giới hạn CPU/RAM; không mặc định môi trường luôn đúng cấu hình 2 vCPU/13 GB được báo cáo Java cũ mô tả.

### 8.2. Điều kiện để so local và Kaggle

Cùng commit, seed/checksum dataset, số user/phòng/message, payload, pacing, phiên bản dependency, transport, ramp, barrier, warm-up, measurement, deadline và cách tính thống kê. Ghi riêng khác biệt tài nguyên/container/process/network và pool DB. Hai môi trường có phần cứng khác nhau không cho phép quy chênh lệch RPS cho việc refactor code.

## 9. Artifact và báo cáo cần bàn giao

Mỗi run xuất tối thiểu:

```text
artifacts/load/<runId>/
  manifest.json
  phase-times.json
  fixture-summary.json
  locust-stats.csv
  locust-history.csv
  locust-failures.csv
  locust-report.html
  socket-summary.json
  delivery-summary.json
  delivery-samples.jsonl
  verification.json
  resources.csv
  app.log
  runner.log
```

Đây là tên đầu ra chuẩn hóa của wrapper; nếu Locust sinh tên mặc định khác, wrapper map/copy có chủ đích và ghi rõ trong manifest. `resources.csv` có thể vắng khi chưa thu được, nhưng báo cáo phải ghi thiếu. `delivery-samples.jsonl` chỉ giữ ID và timestamp đo cần thiết, không token hoặc nội dung chat ngoài fixture.

Manifest gồm: commit/tree dirty state, timestamp UTC, environment, OS/CPU/RAM, Node/PG/Prisma/Socket.IO/Python/Locust/client versions, app configuration cần thiết không có secret, pool, transport, scenario, run seed, users/ramp, timeout, khoảng đo, số client thực tế, fixture checksum và lệnh chạy đã che secret.

Bảng tổng hợp một dòng mỗi environment/scenario/users/repetition, tách các nhóm chỉ số:

| Nhóm | Cột tối thiểu |
| --- | --- |
| Hợp lệ | Setup thành công, đủ ready users, đo đủ 180 giây, kết quả verify, lý do invalid nếu có |
| HTTP | Requests, failures theo nhóm, RPS, p50/p95/p99 |
| HTTP send | Attempts, success/error/timeout/indeterminate, successful sends/s, RTT p50/p95/p99 |
| Socket send | Attempts, ack ok/error/timeout/indeterminate, successful sends/s, ack p50/p95/p99 |
| Delivery, tách transport gửi | Expected, unique đúng hạn, missing, late, duplicates, unmatched, peer delivery rate, latency p50/p95/p99 |
| Kết nối/tài nguyên | Disconnect/reconnect, CPU/RSS app/generator/DB, pool/retry, metric còn thiếu |

Ba lần lặp phải hiện riêng. Có thể thêm median và min–max của RPS/p95 giữa các lần, nhưng không lấy trung bình ba p95 rồi gọi là p95 gộp. Muốn percentile gộp cần raw histogram/sample tương ứng và nêu cách tính. Không bỏ một lần xấu trừ khi chứng minh run invalid bằng tiêu chí đã định trước.

**Chưa có SLO hiệu năng được chốt.** 50/100 users, 60 giây warm-up, 180 giây đo và timeout 5 giây là cấu hình baseline, không phải lời hứa throughput/latency. Báo cáo phân biệt “đã chạy, kết quả quan sát” với “đạt mục tiêu”: chỉ kết luận đạt mục tiêu khi mục tiêu có trước. Không điền số giả, không dùng số Java thay Node và không tuyên bố tuyến tính chỉ từ hai mức tải.

## 10. Điều kiện hoàn tất và bàn giao

1. Cài sạch từ README trên PostgreSQL mới; migration/seed, `npm test` và smoke thực đều có kết quả lưu được. Giữ nguyên các tài liệu cải tiến tương lai và ghi rõ chúng chưa áp dụng.
2. Luồng base đầy đủ có kiểm chứng: session 24h, user/profile/avatar, phòng public/private/invite, membership/quyền/moderation/ownership, history/search, text/file/edit/delete, 16 event và giao diện tương ứng.
3. Transaction rollback/retry, khóa room và các cạnh tranh quyền đã được test; không broadcast trước commit hoặc phát lại do retry nội bộ.
4. Bộ Locust chạy được local; notebook Kaggle tái sử dụng đúng mã nguồn, có hướng dẫn và trạng thái thực tế. Nếu Kaggle chưa chạy được vì Internet/quota/môi trường, ghi rõ điểm dừng và các lượt `NOT RUN`, không ghi nghiệm thu Kaggle thành công.
5. Mỗi lượt được công bố có manifest, artifact, hậu kiểm và nhận xét giới hạn phép đo. Không còn test treo process hoặc cleanup có thể trỏ nhầm DB/file phát triển.
6. Hướng dẫn khởi động, biến cấu hình, database mới, file root, URL công khai, backup/reset thử, chạy test, đọc báo cáo và danh sách hạn chế đã được cập nhật.
7. Bàn giao bảng trạng thái `DONE / FAILED / NOT RUN` cho các nhóm kiểm thử và từng lượt tải. Những lỗi còn mở có bước tái hiện, tác động và hướng xử lý; người tiếp nhận không phải suy đoán phần nào đã thực hiện.

Hạn chế cần ghi trong README cuối: file URL công khai, local filesystem, một app instance và broadcast trong process; không có durable event replay, distributed queue hoặc cam kết exactly-once. Đây là đặc tính phạm vi base đã chọn, không tự đưa Redis, object storage hay kiến trúc trong `docs` cũ vào triển khai để che kết quả baseline.

<a id="ket-qua-giai-doan-4"></a>

## 11. Kết quả kiểm chứng giai đoạn 4

Phần triển khai và kiểm thử chức năng đã có bằng chứng. Người dùng yêu cầu dừng ma trận local, commit/push để tự chạy Kaggle; baseline local đầy đủ không còn là điều kiện bắt buộc của lần bàn giao mã này. Lượt local đầu đã hủy, 17 lượt còn lại chưa chạy; chưa có số đo local baseline đủ điều kiện công bố. Kaggle chưa có phiên thực thi được kết nối trong môi trường làm việc này; cả 18 lượt chưa đo. Các bảng dưới đây không thay số đo còn thiếu bằng số từ Java reference.

| Nhóm | Trạng thái | Bằng chứng/kết quả |
| --- | --- | --- |
| Cài dependency/generate/migration | `DONE` | Node.js 24.23.0, PostgreSQL 16 và Prisma 7.10.1; bộ test chạy từ source hiện hành trên filesystem Linux và database thử riêng |
| `npm test` — unit | `DONE` | 207 tests đạt; gồm guard/config/fixture/CLI/report/cleanup của tải |
| `npm test` — integration | `DONE` | 241 tests đạt trên PostgreSQL thật; gồm 3 ca system mới |
| `npm test` — Chromium E2E | `DONE` | 6 scenarios đạt; tổng hợp npm dừng nếu bất kỳ suite lỗi |
| Python tải | `DONE` | 24 tests đạt cho correlation/phase/metric, dependency lock cài được và `pip check` đạt |
| Smoke local | `DONE` | 3 workload × 3 users; readiness, DTO, socket/HTTP correlation và DB hậu kiểm thành công; smoke không tính là baseline |
| Baseline local (tùy chọn) | Đã dừng theo yêu cầu | 1 lượt bị hủy, 17 lượt `NOT RUN`; không có baseline local hoàn chỉnh, không công bố số của lượt hủy như kết quả đo |
| Notebook/codecells/guard Kaggle | `DONE` | Notebook JSON và toàn bộ code-cell syntax hợp lệ; SHA/remote/dirty-checkout và subprocess/partial-prepare cleanup đã kiểm tra local |
| Cài đặt/thực thi Kaggle | `NOT RUN` | Chưa chạy trên Kaggle; đủ 18 lượt đều chưa đo. Sau khi commit refactor 4 được push, người dùng nhập SHA đầy đủ vào notebook để chạy |

Bằng chứng được lưu cùng mã: [log npm test](results/phase4-npm-test.log), [log Python](results/phase4-python-test.log) và [trạng thái từng lượt/metric smoke/checksum artifact](results/phase4-status.json). Ma trận local ghi lượt bị hủy là `FAILED` kèm lý do dừng theo yêu cầu, không phải kết luận lỗi hiệu năng. Artifact thô vẫn ở `artifacts/load/` và bị Git ignore; session runtime đã dọn.

Lần chạy tổng hợp thành công dùng bản sao source có checksum trùng trên filesystem Linux, sau khi chạy trực tiếp trên ổ Windows `/mnt/d` gặp lỗi môi trường `uv_cwd/ENOENT` ở tiến trình con. Không tính các lần lỗi môi trường đó là test đạt. Kiểm thử polling còn phát hiện timer Engine.IO khi shutdown; đã sửa thứ tự đóng và ca system với `--detectOpenHandles` kết thúc sạch.

Ba system tests tại [`tests/integration/system.test.js`](../../tests/integration/system.test.js) kiểm tra: restart app giữ session/history/attachment/avatar và nhận tin lại bằng polling; client polling/WebSocket đi qua cấp quyền, mute/ban, chuyển owner và kiểm audience/private read; send giữ khóa room trước ban được commit hợp lệ, ban kế tiếp thành công và send sau đó bị từ chối. PostgreSQL, socket client và filesystem đều thật; barrier ở ranh giới repository chỉ điều khiển thứ tự khóa của ca đồng thời.

Runner và CLI thực hiện dữ liệu nền có checksum, session thử riêng, permission kiểm ở backend, ready barrier, reset cả Locust/custom metrics, theo dõi operation phát trong measurement và drain có giới hạn. `load:verify` đối chiếu từng ID send xác định được với sender/room/content hash; send chưa xác định không được đổi thành thành công từ tổng row count. Báo cáo giữ riêng HTTP, socket ack và peer delivery theo transport, cùng missing/late/duplicate/unauthorized/indeterminate.

Các metric còn thiếu được ghi rõ trong `report.json`: process RSS riêng cho app/PostgreSQL, tổng byte file upload, event-loop lag và counter retry/deadlock. Bộ lấy mẫu Docker cung cấp CPU/cgroup memory của app/DB, kết nối và dung lượng DB khi có; cgroup memory không được gọi là process RSS. Generator có CPU/RSS trong `resources.csv`. Đọc thêm app/DB log trước khi kết luận về exception, retry hoặc nghẽn tài nguyên.

Kết quả hiện tại chứng minh các ca kiểm thử và smoke nêu trên; chưa có SLO hiệu năng và chưa kết luận giới hạn throughput hoặc delivery. Source sẵn sàng bàn giao, giai đoạn vẫn `DANG_THUC_HIEN` để chờ kiểm chứng tải Kaggle. App, database và generator chia sẻ host nên số đo tương lai cần đọc cùng tài nguyên của từng lượt. Phạm vi một app/filesystem/public asset URL và thiếu durable replay vẫn giữ đúng base.
