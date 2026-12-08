# Messenger: Rate Limiting + Valet Key

Extension bổ sung hai pattern cùng bật trong `combined` (RV). `baseline` (B) gọi entrypoint gốc. Mã trong `src/`, `public/`, `prisma/` và package/lock/Dockerfile/Compose gốc được giữ nguyên. Lần triển khai này không tạo bộ tải hoặc chạy benchmark Kaggle.

Ứng dụng, bootstrap và bộ tải dự kiến được bàn giao trong cùng repo `tuld1806/messenger`. **Bootstrap tự dựng môi trường và notebook so sánh mới chưa triển khai**; các kiểm thử native đã chạy không đồng nghĩa người nhận có thể clone rồi Run All trên Kaggle. Xem [hợp đồng bàn giao local/Kaggle](../../docs/BAN_GIAO_LOCAL_KAGGLE.md) và [bằng chứng đã xác minh](VALIDATION.md).

## Cài đặt và chạy native

Xem [LOCAL_QUICKSTART.md](LOCAL_QUICKSTART.md) để cấu hình thủ công trên Linux/Ubuntu/WSL2 với dịch vụ đã cài. Hướng dẫn dùng endpoint local và PATH của máy chạy; không yêu cầu các công cụ đã chuẩn bị trong `/tmp` trên máy phát triển.

Dùng Node.js **24.23.0** và PostgreSQL **16**. Cài dependency theo hai lockfile riêng:

```bash
npm ci
npm ci --prefix extensions/cloud
npm run db:generate
```

Sao chép `.env.example` của extension vào một file env riêng, điền credential và nạp vào môi trường tiến trình. Ví dụ Bash: `set -a`, `source extensions/cloud/.env.local`, `set +a` từ thư mục gốc repo. Node `--env-file` chỉ nạp vào tiến trình Node, không làm shell có giá trị `"$DATABASE_URL"` cho lệnh migration. Khi chạy native, đổi hostname `db`/`redis`/`minio` thành địa chỉ dịch vụ thực. `DATABASE_URL` phải trỏ tới database dành cho phiên bản đang chạy; `UPLOAD_ROOT` là thư mục dữ liệu riêng.

```bash
# Cấu hình DATABASE_URL trước khi chạy các lệnh này.
npm run db:deploy
node extensions/cloud/scripts/migrate.js --database-url "$DATABASE_URL"

# Chạy một phiên bản tại một thời điểm.
CLOUD_VARIANT=baseline node extensions/cloud/server.js
CLOUD_VARIANT=combined node extensions/cloud/server.js
```

B chỉ cần cấu hình ứng dụng gốc. RV yêu cầu `CLOUD_SCOPE`, `REDIS_URL`, `S3_INTERNAL_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. Scope chỉ gồm chữ thường, số, `_`, `-`, tối đa80 ký tự. Mỗi deployment/fixture dùng scope riêng; cùng deployment phải dùng cùng scope để chia sẻ quota.

`S3_PUBLIC_ENDPOINT` phải truy cập được từ trình duyệt. URL ký cho public endpoint; Node thực hiện HEAD/copy qua internal endpoint. Bucket phải private, có CORS đúng origin ứng dụng. Với MinIO, đặt `MINIO_API_CORS_ALLOW_ORIGIN` và `STORAGE_CORS_ORIGINS` bằng cùng danh sách origin cụ thể, `S3_PROVIDER=minio`, `S3_CORS_MANAGED_EXTERNALLY=1`. Với Amazon S3 dùng `S3_PROVIDER=s3`, `S3_CORS_MANAGED_EXTERNALLY=0` để setup bucket CORS.

```bash
# Chạy tường minh trước khi mở ứng dụng combined lần đầu.
node extensions/cloud/scripts/storage-preflight.js --setup
# Lần sau chỉ kiểm capability, không đổi policy bucket.
node extensions/cloud/scripts/storage-preflight.js
```

Preflight cấp ticket thử trong namespace ngẫu nhiên, kiểm size/key/expiry, private download, CORS, conditional copy và SHA-256; dọn đúng các object nó tạo. CLI chỉ báo kết quả capability, không in URL ký sẵn hoặc credential. Migration extension có version/checksum, chạy lặp an toàn; app startup không tự chạy migration.

## Chạy bằng Compose riêng

Dùng file env riêng đã điền `POSTGRES_*`, `DATABASE_URL=postgresql://...@db:5432/...` và các biến cloud khi chạy RV. Credential trong file này là của bạn, không đưa vào Git. `CLOUD_VARIANT` ở service được profile chọn tường minh.

```bash
# Baseline: PostgreSQL và app, không cần Redis/MinIO.
docker compose --env-file <private-env-file> -f extensions/cloud/compose.yaml --profile baseline run --rm baseline-migrate
docker compose --env-file <private-env-file> -f extensions/cloud/compose.yaml --profile baseline up -d baseline

# Dừng app B trước khi dùng cùng cổng cho RV.
docker compose --env-file <private-env-file> -f extensions/cloud/compose.yaml --profile baseline stop baseline
# Setup RV chạy migration baseline + extension và storage preflight.
docker compose --env-file <private-env-file> -f extensions/cloud/compose.yaml --profile combined run --rm setup
docker compose --env-file <private-env-file> -f extensions/cloud/compose.yaml --profile combined up -d combined
```

Port app/MinIO/console chỉ bind loopback; PostgreSQL và Redis ở mạng nội bộ Compose. Dockerfile extension cài hai lockfile riêng, sinh Prisma client gốc, chạy bằng user `node`. Cấu hình Compose đã được kiểm tra bằng CLI; trạng thái build/chạy container thực được ghi trong [VALIDATION.md](VALIDATION.md).

Compose hiện build MinIO từ source đã ghim qua `Dockerfile.minio`, do image registry đã chọn không tải được trong môi trường kiểm tra. Build container chưa hoàn thành; đây chưa phải đường chạy đã nghiệm thu. Setup ký và kiểm URL nội bộ `http://minio:9000`, còn app ký endpoint public theo env; vẫn cần kiểm upload/download từ browser phía host. Hợp đồng bootstrap Kaggle dùng tiến trình native và không phụ thuộc Compose.

## Hành vi mới

Quota mặc định: user5 tin/giây, burst10; phòng80 tin/giây, burst160; cấp upload2 batch/giây, burst4. Redis Lua dùng thời gian Redis, kiểm user/phòng và trừ token nguyên tử. Quota user chia sẻ giữa nhiều phòng, session và HTTP/Socket. Mặc định áp policy ở mọi instance RV dùng cùng scope/Redis; chỉ hỗ trợ Redis single instance. `RATE_USER_PER_SECOND`, `RATE_USER_BURST`, `RATE_ROOM_PER_SECOND`, `RATE_ROOM_BURST`, `RATE_TICKET_PER_SECOND`, `RATE_TICKET_BURST` cho phép cấu hình policy được kiểm tra hợp lệ.

Hết quota trả `RATE_LIMITED`/429; Redis lỗi/timeout trả `RATE_LIMIT_UNAVAILABLE`/503. Lượt bị từ chối không gọi service ghi tin hoặc phát sự kiện. Không tự gửi lại message khi mất ACK.

Luồng tệp của RV:

1. `POST /api/cloud/uploads`, Bearer session, body `{roomId,files:[{fileName,size,contentType}]}`. Mỗi batch1–5 tệp, mỗi tệp1byte–5MiB. Response `{data:{uploads:[{uploadId,fileName,method,url,fields,expiresAt,ticketExpiresAt}]}}`.
2. Trình duyệt POST multipart trực tiếp tới `url`, gồm toàn bộ `fields` và trường `file` ở cuối. Presigned policy sống120giây, ràng buộc đúng key/size.
3. `POST /api/cloud/uploads/:uploadId/complete` kiểm size thật, conditional copy staging sang object cố định, sniff media type từ byte và trả `{data:{uploadId,attachmentRef,fileName}}`. Ticket sống900giây. Complete lặp lại trả cùng ref, không copy lại. Xử lý đồng thời trả `UPLOAD_BUSY`/409.
4. Gửi API tin nhắn gốc với `{content,uploadedFiles:[{attachment:"valet:<uuid>",fileName}]}`. Transaction gốc khóa phòng/session/user rồi khóa ticket theo UUID, kiểm quyền/mute/owner/phòng/hạn, ghi asset/message/attachments và trạng thái ATTACHED cùng transaction; chỉ phát sự kiện sau commit. Không trộn base64 và Valet trong một message.
5. URL được lưu vẫn là `/api/assets/<uuid>`. Cloud asset GET redirect `no-store` tới URL ký60giây; local asset vẫn stream từ filesystem. Upload lại staging còn hạn không thay byte READY đã được gắn vào tin.

Frontend RV thay module `/js/uploads.js` qua outer route, dùng các module state/session/API gốc và tái sử dụng ghi âm/validateFiles. Timeout hoặc thay đổi phiên/phòng hủy upload; draft được giữ khi gửi bị từ chối. Avatar vẫn theo luồng local gốc. Endpoint baseline vẫn hoạt động như trước, bao gồm attachment base64; RV cũng giữ tương thích với client base64 cũ.

## Dọn tệp

Edit bỏ attachment, xóa tin và xóa phòng dọn cả asset local/cloud. Nếu storage tạm lỗi, deterministic key chứa scope cho phép GC tìm orphan kể cả khi FK room cascade đã xóa ticket. GC khóa/recheck ticket và các tham chiếu DB, có grace5phút; không xóa asset còn được dùng chỉ vì ticket hết hạn. Cần lên lịch GC bằng cron/job theo deployment; app không tự mở timer GC.

```bash
# Mặc định chỉ liệt kê, không xóa.
node extensions/cloud/scripts/gc.js --database-url "$DATABASE_URL" --scope "$CLOUD_SCOPE"
# Xóa đúng namespace đã cấu hình và không còn tham chiếu.
node extensions/cloud/scripts/gc.js --database-url "$DATABASE_URL" --scope "$CLOUD_SCOPE" --apply
```

Scope CLI phải trùng `CLOUD_SCOPE`. URL download đã cấp có thể còn hiệu lực tới60giây nếu xóa vật lý thất bại. Không dùng GC với scope của deployment khác.

## Kiểm thử chức năng

`npm --prefix extensions/cloud test` hiện bao gồm `packaging.test.js`, cần **Docker Compose CLI** để parse config (không cần daemon cho kiểm tra này). Lane unit native tách khỏi Compose còn cần triển khai trước bàn giao bootstrap/Kaggle; không giả định kernel có Docker CLI. `verify:baseline` không cần kết nối dịch vụ.

```bash
npm --prefix extensions/cloud test
npm --prefix extensions/cloud run verify:baseline
```

Integration yêu cầu database dùng riêng, tên kết thúc `_test`, cùng Redis/MinIO thử nghiệm. Deploy migration baseline và extension vào database này trước. Các test extension tạo fixture/namespace riêng, không reset database phát triển. Cấu hình S3 ứng dụng và biến test phải trỏ cùng dịch vụ/bucket khi kiểm luồng kết hợp:

```bash
export NODE_ENV=test
export TEST_DATABASE_URL='<postgresql URL ending in _test>'
export CLOUD_TEST_REDIS_URL='<isolated Redis URL>'
export REDIS_URL="$CLOUD_TEST_REDIS_URL"
export CLOUD_TEST_S3_ENDPOINT="$S3_INTERNAL_ENDPOINT"
export CLOUD_TEST_S3_PUBLIC_ENDPOINT="$S3_PUBLIC_ENDPOINT"
export CLOUD_TEST_S3_BUCKET="$S3_BUCKET"
export CLOUD_TEST_S3_ACCESS_KEY="$S3_ACCESS_KEY_ID"
export CLOUD_TEST_S3_SECRET_KEY="$S3_SECRET_ACCESS_KEY"
export CLOUD_TEST_S3_EXTERNAL_CORS=1
export CLOUD_TEST_S3_PROVIDER=minio
export CLOUD_TEST_ORIGIN=http://127.0.0.1:3107
npm --prefix extensions/cloud run test:integration
npm --prefix extensions/cloud run test:browser
```

Cổng3107 dành riêng cho browser smoke; storage phải cho phép origin này và app local khác không được chiếm cổng. Cài Chromium bằng `npx playwright install chromium` trên môi trường chạy test; migration baseline/extension phải có sẵn trên database test. Browser suite chạy Chromium, kiểm upload1/5MiB, batch5tệp, file-only, tải lại byte, preview/ghi âm, đổi phiên/phòng giữa upload, giữ draft khi429 và reconnect/edit/delete. Không có tạo tải hoặc đo hiệu năng trong các test này.

Các suite unit load cũ ở `tests/unit/load*.test.js` phụ thuộc `load/` đã bị xóa trước triển khai. Phạm vi hiện tại không sửa hoặc khôi phục bộ tải; kiểm regression ứng dụng loại hai suite này. Bằng chứng kiểm thử và giới hạn xác minh nằm trong [VALIDATION.md](VALIDATION.md).

## Bàn giao cho bộ tải sau này

Entrypoint `startCloudServer({variant,env,host,logger})` trả `{app,server,io,dependencies,shutdown}`; lifecycle không tự cài signal handler khi import. Chỉ CLI sở hữu signal handler. B dùng original startServer; RV có outer app trước catch-all gốc, cùng original realtime và DTO. `dependencies.cloudServices` cung cấp `uploadRepository`, `uploadService`, `store`, `quota`, `garbageCollector` để quan sát/cleanup theo scope.

Luồng HTTP base64 của B và issue/directPOST/complete/send-ref của RV sẵn sàng cho harness riêng. Lần này chưa tạo scheduler, fixture tải, notebook Kaggle, bộ so sánh hay số liệu hiệu năng. Kịch bản B→RV→RV→B và profile150giây vẫn theo tài liệu thiết kế đã chốt.

Đầu ra dự kiến là một notebook `.ipynb` cấu hình sẵn repo/commit: upload lên Kaggle → cho phép Internet → Run All → tải ZIP chứa báo cáo, CSV/JSON và biểu đồ. Điều kiện trước đó là công bố đủ mã lên cùng remote, bootstrap tái tạo được toolchain/dịch vụ từ môi trường sạch, chốt nguồn MinIO có checksum, và hoàn thành K0–K5. Thời gian khoảng 17–20 phút áp dụng sau cài môi trường; kết quả Kaggle còn `NOT RUN`.
