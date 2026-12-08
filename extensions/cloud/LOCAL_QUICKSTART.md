# Chạy thử combined trên local

Hướng dẫn cấu hình thủ công cho bản **Rate Limiting + Valet Key**, từ thư mục gốc repo, bằng Bash trên Linux/Ubuntu/WSL2. Máy cần có sẵn **Node.js 24.23.0, PostgreSQL 16, Redis và MinIO**; kiểm `node --version`, `psql --version`, `redis-server --version`, `minio --version` trước khi bắt đầu. Các binary phải nằm trong PATH của cùng môi trường Linux, tránh dùng npm Windows để chạy Node WSL.

Ứng dụng đã được kiểm thử native với Redis 6.0.16 và MinIO từ source release `RELEASE.2025-04-22T22-12-26Z`. Nguồn tải MinIO có checksum cho bản bàn giao tự động còn cần được chốt; hướng dẫn này giả định bạn đã có binary tương thích. Không cần hoặc sử dụng thư mục công cụ `/tmp` đã tạo trên máy phát triển. Bộ bootstrap máy mới chưa triển khai; xem [tài liệu bàn giao](../../docs/BAN_GIAO_LOCAL_KAGGLE.md).

## 1. Tạo database và cấu hình riêng

PostgreSQL phải đang chạy. Tạo role và database development mới bằng tài khoản quản trị của bản cài PostgreSQL. Ví dụ trên Ubuntu, khi role/database chưa tồn tại:

```bash
sudo -u postgres createuser --pwprompt messenger_native
sudo -u postgres createdb --owner=messenger_native messenger_native_dev
```

Trong thư mục gốc repo, sao chép mẫu nếu chưa có file riêng:

```bash
test -e extensions/cloud/.env.local || cp extensions/cloud/.env.example extensions/cloud/.env.local
```

Sửa `extensions/cloud/.env.local` thành các giá trị native dưới đây. Thay hai mật khẩu mẫu bằng mật khẩu local của bạn; mật khẩu trong URL PostgreSQL phải khớp role vừa tạo và percent-encode nếu chứa ký tự đặc biệt. Không dùng hostname Compose `db`, `redis`, `minio` khi các dịch vụ chạy native.

```dotenv
NODE_ENV=development
PORT=3000
DATABASE_URL=postgresql://messenger_native:replace-with-db-password@127.0.0.1:5432/messenger_native_dev
SESSION_TTL_SECONDS=86400
UPLOAD_ROOT=./storage/cloud-native
CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
CLOUD_VARIANT=combined
CLOUD_SCOPE=local-demo
REDIS_URL=redis://127.0.0.1:6379
S3_INTERNAL_ENDPOINT=http://127.0.0.1:9000
S3_PUBLIC_ENDPOINT=http://127.0.0.1:9000
S3_BUCKET=messenger-native-demo
S3_REGION=us-east-1
S3_PROVIDER=minio
S3_CORS_MANAGED_EXTERNALLY=1
STORAGE_CORS_ORIGINS=http://localhost:3000,http://127.0.0.1:3000
S3_ACCESS_KEY_ID=messenger-local-admin
S3_SECRET_ACCESS_KEY=replace-with-storage-password
```

File `.env.local` được Git bỏ qua. Các lệnh sau nạp file này vào môi trường shell; giữ cú pháp `KEY=value` và quote giá trị chứa ký tự shell. Mọi dịch vụ dùng endpoint/cổng/credential đúng với file của bạn. Có thể đổi cổng nếu trùng dịch vụ đã cài, nhưng phải cập nhật URL và origin tương ứng.

## 2. Chạy Redis và MinIO

Nếu đã có Redis đang chạy đúng endpoint thì dùng dịch vụ đó; nếu chưa, mở terminal riêng:

```bash
redis-server --bind 127.0.0.1 --port 6379 --save '' --appendonly no
```

Mở terminal khác tại thư mục gốc repo cho MinIO. Thư mục dữ liệu dưới đây được Git bỏ qua:

```bash
set -a
source extensions/cloud/.env.local
set +a
mkdir -p storage/cloud-native-minio
MINIO_ROOT_USER="$S3_ACCESS_KEY_ID" \
MINIO_ROOT_PASSWORD="$S3_SECRET_ACCESS_KEY" \
MINIO_API_CORS_ALLOW_ORIGIN="$STORAGE_CORS_ORIGINS" \
minio server ./storage/cloud-native-minio \
  --address 127.0.0.1:9000 --console-address 127.0.0.1:9001
```

MinIO API là `http://127.0.0.1:9000`, console là `http://127.0.0.1:9001`. Nếu dùng MinIO đã chạy, cấu hình exact CORS origins ở tiến trình MinIO trước; chỉ sửa biến ở app không thay CORS server. Endpoint public phải truy cập được từ trình duyệt, không đổi hostname của URL sau khi ký.

## 3. Cài dependency, migrate và seed

Trong terminal thứ ba, tại thư mục gốc repo:

```bash
set -a
source extensions/cloud/.env.local
set +a
npm ci
npm ci --prefix extensions/cloud
npm run db:generate
npm run db:deploy
node extensions/cloud/scripts/migrate.js --database-url "$DATABASE_URL"
node extensions/cloud/scripts/storage-preflight.js --setup
SEED_DATABASE_URL="$DATABASE_URL" node prisma/seed.js
```

`--setup` tạo/chuẩn bị bucket private của deployment và kiểm exact policy, CORS, download và byte tệp. Nó phải thành công trước khi thử upload. Seed chỉ chấp nhận database tên kết thúc `_dev`, không chạy ở `NODE_ENV=production`; chỉ upsert tài khoản demo, không reset dữ liệu. Mỗi deployment dùng bucket/scope riêng.

## 4. Chạy ứng dụng và dùng thử

```bash
node --env-file=extensions/cloud/.env.local extensions/cloud/server.js
```

Chờ `server_started`, truy cập **http://localhost:3000**. Giữ các terminal dịch vụ mở; `Ctrl+C` dừng tiến trình tương ứng, dữ liệu PostgreSQL/MinIO vẫn nằm trong thư mục đã cấu hình. Lần sau chỉ cần khởi động các dịch vụ và app; không cần cài dependency hoặc seed lại nếu môi trường không đổi.

| Tên đăng nhập | Mật khẩu sau seed |
| --- | --- |
| `tuandl` | `demo-password-123` |
| `minhth` | `demo-password-123` |
| `lanhuong` | `demo-password-123` |

Đăng nhập hai tài khoản bằng cửa sổ thường và ẩn danh, tạo phòng rồi cùng tham gia để thử chat realtime. Có thể đăng ký tài khoản mới trên giao diện.

- **Valet Key:** gửi ảnh/tệp tối đa 5 MiB/tệp, tối đa 5 tệp/tin. DevTools → Network hiển thị byte tệp POST trực tiếp tới endpoint MinIO; app chỉ nhận metadata và tham chiếu `valet:...`. Tải lại tệp, xem trước ảnh hoặc ghi âm.
- **Rate Limiting:** khi vượt quota, server trả `RATE_LIMITED` và giữ draft để chủ động gửi lại. Socket.IO báo lỗi trong ACK/UI; REST gửi tin trả HTTP 429. Mặc định user 5 tin/giây, burst 10; phòng 80 tin/giây, burst 160. Để thao tác demo dễ hơn, thêm `RATE_USER_PER_SECOND=1`, `RATE_USER_BURST=2` vào file env rồi khởi động lại app. Sau demo, xóa hai dòng, khởi động lại và chờ bucket cũ hết hạn để trở về mặc định; không dùng cấu hình demo này cho benchmark đã chốt.

Kiểm HTTP và storage readiness:

```bash
curl -fsS http://localhost:3000/api/health
curl -fsS http://127.0.0.1:9000/minio/health/ready
```

Health app trả `OK` chỉ xác nhận HTTP, không thay cho preflight hoặc kiểm thử upload. Kiểm thử tự động dùng database `_test`, bucket/scope/root riêng theo [README extension](README.md#kiểm-thử-chức-năng). Browser suite hiện dành cổng 3107; MinIO cần thêm exact origin của suite và cổng này phải trống. Quy trình cấu hình thủ công này chưa được nghiệm thu trên máy sạch; kết quả đã chạy được ghi riêng trong [VALIDATION.md](VALIDATION.md).
