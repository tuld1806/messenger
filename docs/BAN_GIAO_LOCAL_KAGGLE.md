# Bàn giao một repo cho local và Kaggle

Cập nhật: 08/12/2026. Repo đích: `https://github.com/tuld1806/messenger.git`.
Tài liệu này mô tả mã nguồn và trạng thái nghiệm thu hiện tại. Có mã K0–K5
trong repo, nhưng chưa có kết quả benchmark thành công.

## Trạng thái hiện tại

| Hạng mục | Hiện có | Trạng thái nghiệm thu |
| --- | --- | --- |
| Baseline và combined | Ứng dụng gốc, Rate Limiting + Valet, entrypoint hai variant và kiểm thử chức năng | Có kiểm thử native; chưa nghiệm thu clone sạch |
| K0 native bootstrap | `tools/native/bootstrap.py`, `versions.json`, test và README | Hỗ trợ Linux/amd64; full PostgreSQL lifecycle **NOT RUN** vì chưa có binary PostgreSQL 16 đã ghim |
| K1–K4 comparison tooling | `load/comparison/` gồm profile, schedule, worker, capture, reconcile, runner, monitor, report và CLI helpers | Tooling/unit tests đã chạy; chưa chạy lượt đo thực |
| K5 report/notebook | Comparator, public ZIP exporter và một notebook tại `load/kaggle/messenger_patterns_comparison.ipynb` | Notebook nguồn còn SHA placeholder; chưa chạy Kaggle |
| Kaggle | Không có tài khoản/quyền phiên Kaggle trong lần bàn giao này | Benchmark bốn lượt **NOT RUN** |

Mã đã có không đồng nghĩa với đường chạy đã được nghiệm thu. Các test tooling
chỉ kiểm tra logic, artifact và các nhánh `NOT RUN`; chúng không cung cấp số
liệu hiệu năng cho baseline hoặc combined.

## Cấu trúc trong repo

```text
src/, public/, prisma/       Ứng dụng baseline
extensions/cloud/            Rate Limiting + Valet (variant combined)
tools/native/                Bootstrap runtime native, manifest và lifecycle
load/comparison/             K0–K5 harness, profile, monitor và báo cáo
load/kaggle/                 Notebook nguồn một file
load/docs/                   Hợp đồng và giới hạn report/export
docs/                        Thiết kế, kế hoạch và tài liệu bàn giao
```

Mọi thành phần nằm trong một repo. Không đưa `node_modules`, database, runtime
root, dữ liệu object storage, `.env`, session, credential hoặc process state
vào Git. Không dựa vào `/tmp/messenger-*` hay dịch vụ còn chạy trên máy phát
triển.

## Bootstrap native local

`tools/native/` dùng một runtime root tuyệt đối do người dùng chọn; file, port,
PID và process group được bootstrap sở hữu theo root đó. Bootstrap không tự
dùng daemon hệ thống, service trong PATH, Docker hoặc systemd. Phiên bản và
checksum nằm trong [`versions.json`](../tools/native/versions.json).

Đường chạy được hỗ trợ hiện tại là **Linux/amd64** (Ubuntu/WSL2 trên kiến trúc
tương thích). PostgreSQL 16 chưa có binary chạy kèm repo. Khi chuẩn bị đủ
binary PostgreSQL 16 đã ghim, đặt `NATIVE_POSTGRES_BIN` tới `postgres` và để
`initdb` tương ứng cạnh binary đó; nếu thiếu, `prepare` phải dừng rõ ràng.
Do điều kiện này chưa hoàn tất, prepare/start/migrate/preflight đầy đủ với
PostgreSQL và stop/start giữ dữ liệu **chưa chạy**.

Ví dụ API/lifecycle (chỉ thực hiện sau khi đã có binary PostgreSQL phù hợp):

```bash
export NATIVE_POSTGRES_BIN=/opt/postgresql-16/bin/postgres
python3 -m tools.native.bootstrap prepare \
  --repo "$PWD" --runtime /absolute/runtime/messenger-test \
  --mode test --services postgresql,redis,minio
python3 -m tools.native.bootstrap start \
  --repo "$PWD" --runtime /absolute/runtime/messenger-test \
  --mode test --services postgresql,redis,minio
python3 -m tools.native.bootstrap preflight \
  --repo "$PWD" --runtime /absolute/runtime/messenger-test \
  --mode test --services postgresql,redis,minio
python3 -m tools.native.bootstrap stop \
  --repo "$PWD" --runtime /absolute/runtime/messenger-test \
  --mode test --services postgresql,redis,minio
```

Các test hiện có dùng runtime tạm và kiểm ownership/checksum/private config;
test không chứng minh PostgreSQL đã được tải, khởi tạo hay chạy thành công.
Đường cấu hình thủ công cho extension khi đã có dịch vụ là
[`LOCAL_QUICKSTART.md`](../extensions/cloud/LOCAL_QUICKSTART.md).

## Comparison tooling K1–K5

Harness dùng duy nhất profile `chat-upload-spam-short`:

- 50 active users trong 5 rooms;
- cohort chat thường, upload và spam;
- 150 giây measurement mỗi lượt, phase 30/30/60/30 giây;
- thứ tự cố định **baseline → combined → combined → baseline**;
- artifact giữ evidence theo run, report, CSV, SVG và public ZIP đã lọc secret.

Các module có thể được kiểm tra bằng các lệnh sau trong môi trường có Python
phù hợp:

```bash
python3 -m unittest discover -s tools/native/tests -v
python3 -m unittest discover -s load/tests -p 'test_comparison_*.py' -v
```

Đây là kiểm thử tooling, không phải benchmark. Khi thiếu workspace/commit,
runtime hoặc dependency, adapter ghi bốn dòng `NOT RUN` thay vì bịa số liệu.

## Notebook Kaggle và SHA nguồn

Repo có đúng một notebook nguồn:
[`load/kaggle/messenger_patterns_comparison.ipynb`](../load/kaggle/messenger_patterns_comparison.ipynb).
Notebook đang giữ:

```python
SOURCE_COMMIT = '0000000000000000000000000000000000000000'
```

Vì vậy notebook nguồn không thể clone và chạy benchmark. Sau khi commit chứa
đủ source đã được công bố trên remote, tạo file bàn giao bằng exporter:

```bash
python3 load/comparison/export-notebook.py \
  load/kaggle/messenger_patterns_comparison.ipynb \
  /tmp/messenger_patterns_comparison-published.ipynb \
  --repo https://github.com/tuld1806/messenger.git \
  --commit <40-character-lowercase-sha>
```

File xuất phải được kiểm tra lại rồi mới tải lên Kaggle. Người dùng cần bật
Internet, có quyền clone repo và có tài nguyên/tài khoản Kaggle phù hợp; không
đưa token vào notebook. Notebook phải dừng với `NOT RUN` khi không đạt điều
kiện, không biến lỗi setup thành benchmark thành công.

## Tiêu chí nghiệm thu còn lại

1. Cung cấp và kiểm tra binary PostgreSQL 16 cùng `initdb`, có version/checksum
   được ghi trong manifest; chạy lifecycle native từ clone sạch trên Linux/amd64.
2. Chạy precheck baseline/combined gồm health, auth, message, upload và kiểm
   byte/SHA-256; xác nhận stop/start và cleanup chỉ chạm tài nguyên sở hữu.
3. Export notebook với SHA đã công bố, chạy **Run All** trên phiên Kaggle mới
   có quyền truy cập repo và giữ report/ZIP công khai không có secret.
4. Chỉ sau khi bốn lượt B → RV → RV → B hoàn thành với evidence/quality gate
   hợp lệ mới ghi kết quả benchmark; hiện tất cả lượt Kaggle là **NOT RUN**.

Không dùng kết quả baseline lịch sử hoặc test local để thay cho benchmark
comparison mới. Không tuyên bố tốc độ, CPU, bandwidth hay mức cải thiện của
combined khi chưa có evidence từ bốn lượt này.
