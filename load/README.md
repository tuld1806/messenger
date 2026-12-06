# Kiểm thử tải Messenger

Bộ tải dùng cùng backend Node.js/PostgreSQL và hợp đồng API của base. Ba workload là `read-api`, `shared-rooms-chat`, `hot-room-chat`; không đo upload hoặc đăng ký/đăng nhập trong khoảng đo. Tên và quyết định được quản lý tại [TERM-059–067](../docs/refactor/00_TU_KHOA_VA_QUY_TAC.md#36-hợp-đồng-giai-đoạn-4).

## Chuẩn bị local

Cần Node.js **24.23.0**, Docker với Compose v2 và Python **3.10.19** (venv local cũng chạy được trên 3.10.12; container baseline và Kaggle dùng 3.10.19). Tạo venv riêng và cài toàn bộ lock; `requirements.in` chỉ ghi dependency trực tiếp, không dùng để cài lại baseline:

```bash
npm ci
DATABASE_URL='postgresql://generate:generate@127.0.0.1:55433/messenger_load' npm run db:generate
python3.10 -m venv load/.venv
load/.venv/bin/python -m pip install -r load/requirements.lock
load/.venv/bin/python -m pip check
load/.venv/bin/python -m unittest discover -s load/tests -v

export LOAD_DATABASE_URL='postgresql://messenger_load:<load-password>@127.0.0.1:55433/messenger_load'
export LOAD_UPLOAD_ROOT="$PWD/artifacts/load-uploads"
export LOAD_ARTIFACT_ROOT="$PWD/artifacts/load"
export LOAD_PYTHON="$PWD/load/.venv/bin/python"
```

Thay password bằng giá trị thử riêng, percent-encode ký tự đặc biệt trong URL. CLI không đọc `.env`, không lấy URL/file root của development làm dự phòng. Database phải có hậu tố `_load`. Local dùng [compose.yaml](compose.yaml) với đúng ba service `db`, `app`, `locust`, project/volume riêng theo run. Port DB trên host lấy từ URL được chỉ định; bên trong network app dùng `db:5432`, Locust gọi `http://app:3000`. Không cần start app development.

Cluster local khởi tạo bằng admin nội bộ `messenger_load_admin`; [localdbinit.sh](localdbinit.sh) tạo role trong URL với `NOSUPERUSER NOCREATEDB NOCREATEROLE`, chỉ sở hữu database `_load` của run và không được CONNECT vào `postgres`/`template1`. App, migration và hậu kiểm dùng role load này. Không đặt username trong URL thành `messenger_load_admin` hoặc tên bắt đầu `pg_`.

## Một lượt chạy

```bash
npm run load:prepare -- --environment local --run-id local-shared-50-r1 --seed 20261206
npm run load:run -- --environment local --run-id local-shared-50-r1 \
  --scenario shared-rooms-chat --users 50 --spawn-rate 5 \
  --warmup-seconds 60 --measure-seconds 180 --drain-seconds 10 --timeout-seconds 5
npm run load:verify -- --run-id local-shared-50-r1
npm run load:report -- --run-id local-shared-50-r1
# Sau khi đã giữ báo cáo: dọn đúng DB/file của run, giữ artifact.
npm run load:cleanup -- --run-id local-shared-50-r1
```

Mỗi `run-id` chỉ dùng cho một lượt; không prepare đè lên dữ liệu/lượt đang chạy. Prepare áp migration rồi tạo 100 user/credential/session, 10 public rooms + một hot room, mỗi phòng 1.000 message nền. ID, timestamp và checksum nền phụ thuộc seed; session thử chỉ nằm trong `runtime.json` mode 0600. Các UUID/token production vẫn dùng cơ chế ngẫu nhiên của ứng dụng.

Runner khởi động app với đúng cấu hình của run, kiểm readiness, ramp đủ user rồi mới warm-up. Sau warm-up, runner ngừng task mới và đợi thao tác cũ hết trước khi reset cả Locust stats lẫn delivery registry. Khoảng đo 180 giây kết thúc bằng drain 10 giây; outcome của thao tác đã phát trong measurement vẫn thuộc measurement. Thiếu client tại barrier hoặc lỗi hậu kiểm làm lượt không hợp lệ.

Trước baseline, chạy smoke 2–3 user với thời gian ngắn bằng `--smoke`, ví dụ `--users 3 --warmup-seconds 2 --measure-seconds 5 --drain-seconds 5`. Smoke xác minh kết nối/DTO/correlation và không được trình bày như baseline 50/100 user. Ma trận chuẩn gồm ba scenario × 50/100 users × ba repetition, chạy tuần tự trên cùng máy; giữ seed và mọi tham số giữa các lượt. Có thể gọi `npm run load:matrix -- --environment local --matrix-id baseline1 --seed 20261206`; script ghi trước 18 hàng `NOT RUN`, chạy từng lượt qua cùng CLI, thu thêm metric Docker/DB, hậu kiểm, report rồi cleanup. Lỗi dừng ma trận và giữ các hàng chưa chạy. Thêm `--smoke` để chạy ba smoke.

## Đọc artifact

Đầu ra ở `$LOAD_ARTIFACT_ROOT/<run-id>/`; giữ `manifest.json`, `fixture-summary.json`, `phase-times.json`, `locust-stats.csv`, `locust-history.csv`, `locust-failures.csv`, `locust-report.html`, `socket-summary.json`, `delivery-summary.json`, `delivery-samples.jsonl`, `send-attempts.jsonl`, `verification.json`, `resources.csv`, `app.log`, `runner.log`. Manifest chứa commit/dirty tree, môi trường/versions, fixture, users, deadline và thời gian thực tế. Thư mục artifact và runtime chứa session không đưa vào Git.

HTTP sử dụng đúng một request event cho mỗi request, có kiểm status và DTO. `SOCKET/connect` là setup; `SOCKET/message:send` là ack. Delivery được tính riêng từ lúc sender gửi đến peer khác; không cộng fan-out vào API RPS. Percentile của HTTP POST, socket ack, peer delivery là ba phân bố khác nhau.

Registry giữ event đến trước ack/HTTP response rồi ghép bằng MessageDTO.id; danh sách peer được chốt tại barrier. Disconnect không làm giảm mẫu số. `missing` là không nhận đúng deadline, `late` ghi riêng lần nhận đầu sau deadline, `duplicate` là lần nhận thêm. Sender không tính vào peer delivery. Báo tỷ lệ luôn kèm expected và indeterminate sends; timeout/response mất không chứng minh DB chưa lưu và runner không tự gửi lại.

Hậu kiểm dùng từng message ID đã xác định, sender/room/content hash và DB thật. Send chưa xác định ID vẫn ghi indeterminate. Không suy ra thành công từ tổng row count gần đúng. Report đánh dấu `DONE`, `FAILED`, `NOT RUN`, hiển thị riêng từng repetition; không lấy trung bình p95 làm p95 gộp.

`resources.csv` chứa mẫu generator; các metric app/DB bổ sung được ghi rõ nguồn khi có. Metric chưa đo, bao gồm event-loop lag nếu app không instrument, phải được liệt kê thiếu. App, PostgreSQL và generator cùng host có tranh chấp tài nguyên; baseline quan sát không tự chứng minh giới hạn backend. Deadline 5 giây là cấu hình bài thử, chưa phải SLO sản phẩm.

## Kaggle

Mở [messenger_load.ipynb](kaggle/messenger_load.ipynb), bật Internet nếu cần cài package và nhập **commit đã push** của `https://github.com/tuld1806/messenger.git`. Notebook dùng file trong commit này, không nhúng một bản locustfile khác và không chạy Java reference. Node.js, PostgreSQL 16 và Locust chạy trong notebook bằng các process được quản lý, không yêu cầu Docker/systemd hoặc tunnel.

Theo lựa chọn hiện hành, chỉ cần kiểm thử chức năng và smoke local trước khi commit/push; ma trận local đầy đủ là tùy chọn. Import notebook lên Kaggle, điền `COMMIT` bằng SHA đủ 40 ký tự được bàn giao và đặt `RUN_MATRIX = True` để chạy ba smoke rồi 18 lượt chuẩn. Giá trị mặc định `False` chỉ chạy smoke. Ma trận vẫn mất hơn một giờ, cộng thời gian cài toolchain; chuyển sang Kaggle giúp dành tài nguyên máy local. Xem [trạng thái kiểm chứng](../docs/refactor/04_KIEM_THU_TAI_VA_BAN_GIAO.md#ket-qua-giai-doan-4).

Đầu ra nằm dưới `/kaggle/working`. Notebook chạy smoke trước ma trận; `finally` dừng đúng process đã tạo và giữ artifact. Lượt chưa chạy vì chưa thực thi notebook/quota/Internet phải là `NOT RUN`. Việc publish notebook/artifact do người dùng thực hiện riêng.
