# Bộ công cụ so sánh Messenger K0–K5

Thư mục này chứa harness comparison-v1 cho hai variant của Messenger:
`baseline` (B) và `combined` (RV: Rate Limiting + Valet). Mã K0–K5 đã có trong
`tools/native/`, `load/comparison/` và `load/kaggle/`; các test tooling đã chạy.
Đây chưa phải bằng chứng benchmark: full PostgreSQL lifecycle và Kaggle Run
All **chưa chạy**.

## Trạng thái và giới hạn

- Native bootstrap hỗ trợ **Linux/amd64** và sở hữu runtime root, process,
  port, PID, database scope và private config theo root đó.
- Bootstrap cần binary PostgreSQL 16 đã ghim qua `NATIVE_POSTGRES_BIN`, cùng
  `initdb` tương ứng cạnh binary. Repo hiện chưa có binary này, vì vậy
  prepare/start/migrate/preflight đầy đủ với PostgreSQL là **NOT RUN**.
- Harness dùng một profile `chat-upload-spam-short`: 50 active users, 5
  rooms, chat/upload/spam, measurement 150 giây mỗi lượt, bốn lượt
  `baseline → combined → combined → baseline`.
- Có một notebook nguồn tại
  [`kaggle/messenger_patterns_comparison.ipynb`](kaggle/messenger_patterns_comparison.ipynb).
  Nó còn `SOURCE_COMMIT = '0000000000000000000000000000000000000000'` và phải
  được export với SHA 40 ký tự của commit đã công bố trước khi tải lên Kaggle.
- Không có tài khoản/quyền Kaggle trong lần bàn giao này. Không có số liệu
  benchmark thành công; mọi lượt chưa chạy phải giữ trạng thái `NOT RUN`.

Kết quả test tooling không chứng minh app đã chạy đủ workload. Không dùng
kết quả baseline lịch sử để suy ra kết quả combined hoặc mức cải thiện.

## Kiểm tra logic harness

Chạy từ thư mục gốc repo với Python phù hợp:

```bash
python3 -m unittest discover -s tools/native/tests -v
python3 -m unittest discover -s load/tests -p 'test_comparison_*.py' -v
```

Các test trên bao phủ bootstrap ownership/checksum/private config và các module
schedule, worker, capture, upload, reconcile, report/export. Chúng không tải
PostgreSQL, không khởi động Redis/MinIO, không chạy app live và không gọi Kaggle.

## Chuẩn bị runtime native

Đọc [`tools/native/README.md`](../tools/native/README.md) và
[`docs/BAN_GIAO_LOCAL_KAGGLE.md`](../docs/BAN_GIAO_LOCAL_KAGGLE.md) trước khi
chuẩn bị môi trường. Sau khi có PostgreSQL 16 pinned binary và `initdb`:

```bash
export NATIVE_POSTGRES_BIN=/opt/postgresql-16/bin/postgres
python3 -m tools.native.bootstrap prepare \
  --repo "$PWD" --runtime /absolute/runtime/messenger-load \
  --mode load --services postgresql,redis,minio
python3 -m tools.native.bootstrap start \
  --repo "$PWD" --runtime /absolute/runtime/messenger-load \
  --mode load --services postgresql,redis,minio
python3 -m tools.native.bootstrap preflight \
  --repo "$PWD" --runtime /absolute/runtime/messenger-load \
  --mode load --services postgresql,redis,minio
```

Migrate/precheck phải dùng database, upload root, bucket và scope riêng của
lượt đo. Không dùng `.env` development, database đang chạy hoặc `/tmp` cũ.
Khi hoàn tất, dừng bằng lệnh `stop` của bootstrap; không kill theo tên process.

## CLI comparison

`load/comparison/cli.js` tạo sequence fail-stop và artifact `NOT RUN` trước khi
có runtime. Ví dụ chuẩn bị report directory:

```bash
node load/comparison/cli.js prepare --output comparison-output
node load/comparison/cli.js verify --output comparison-output
node load/comparison/cli.js report --output comparison-output
```

`run` cần runtime JSON private và app live; thiếu runtime/evidence không được
đổi thành kết quả đạt. Public exporter chỉ cho phép report, chart, manifest,
summary và verification đã lọc; không đưa credential, session, Authorization,
runtime JSON hoặc signed URL vào ZIP.

## Notebook và SHA commit

Notebook nguồn chỉ là template. Sau khi commit chứa app, bootstrap, harness và
notebook đã được push lên remote, export bản bàn giao bằng:

```bash
python3 load/comparison/export-notebook.py \
  load/kaggle/messenger_patterns_comparison.ipynb \
  /tmp/messenger_patterns_comparison-published.ipynb \
  --repo https://github.com/tuld1806/messenger.git \
  --commit <40-character-lowercase-sha>
```

Exporter kiểm tra SHA có đúng 40 ký tự hex thường và, mặc định, phải được
remote quảng bá. Bản exported mới có thể clone đúng commit; notebook template
với SHA toàn số 0 sẽ in `NOT RUN`.

Khi đủ binary và quyền truy cập, quy trình nghiệm thu là: tải **một** notebook
đã export lên Kaggle, bật Internet, Run All, giữ report/CSV/JSON/SVG/ZIP công
khai, kiểm tra evidence/quality gate của đủ bốn lượt và ghi thời gian setup
riêng với thời gian measurement. Nếu setup, dependency, quyền hoặc quality
gate thất bại, giữ artifact và `NOT RUN`/incomplete reason; không báo benchmark
thành công.

Xem thêm [hợp đồng comparison](comparison/contract.md),
[tài liệu report/export](docs/pattern-comparison.md) và
[bàn giao local/Kaggle](../docs/BAN_GIAO_LOCAL_KAGGLE.md).
