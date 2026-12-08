# Thiết kế Rate Limiting, Valet Key và phép đo đối chiếu trên Kaggle

Ngày tạo: 07/12/2026. Thiết kế kịch bản được người dùng chốt ngày 08/12/2026; cập nhật yêu cầu bàn giao cùng ngày. Rate Limiting + Valet đã được triển khai trong `extensions/cloud/` và kiểm thử native. Bootstrap dùng trên máy mới, bộ tải so sánh và notebook Kaggle mới chưa được triển khai; chưa chạy phép đo Kaggle mới. Xem [bằng chứng kiểm thử ứng dụng](../../../extensions/cloud/VALIDATION.md) và [yêu cầu bàn giao local/Kaggle](../../BAN_GIAO_LOCAL_KAGGLE.md).

## 1. Quyết định và thứ tự thực hiện

Triển khai **Rate Limiting** và **Valet Key cho tệp đính kèm tin nhắn** bằng một bản chạy bổ sung trong `extensions/cloud/`. Giữ nguyên file nguồn ứng dụng baseline. So sánh đúng **hai phiên bản B = baseline và RV = combined**, dùng **một kịch bản 50 người trong 5 phòng**, có **150 giây đo mỗi lượt**, chạy **4 lượt B → RV → RV → B**. Ngân sách mục tiêu 15–20 phút, dự kiến khoảng 17–20 phút khi đã cài môi trường; thời lượng thực tế phụ thuộc setup/hậu kiểm. Avatar tiếp tục dùng luồng hiện hành trong giai đoạn này; không đưa Pub/Sub, cache đọc hoặc hàng đợi ghi tin vào phạm vi.

Ba phần có đầu ra và kiểm thử riêng:

1. [Kế hoạch Rate Limiting](../plans/2026-12-07-rate-limiting.md): lớp kiểm soát gửi tin dùng Redis, hoạt động với cả HTTP và Socket.IO.
2. [Kế hoạch Valet Key](../plans/2026-12-07-valet-key.md): upload trực tiếp, hoàn tất upload, gắn tệp bằng giao dịch và frontend bổ sung.
3. [Kế hoạch bộ tải đối chiếu](../plans/2026-12-07-kaggle-pattern-comparison.md): chọn B/RV, chạy kịch bản ngắn, hậu kiểm và tạo ba biểu đồ báo cáo.

Lưu mốc baseline và hợp đồng kịch bản trước. Kiểm thử riêng từng service trong quá trình phát triển; bản chạy công khai và phép đo chỉ có baseline/combined. Valet dùng lại composition root và quota service. Hoàn thiện bộ tải trước khi thu số liệu chính thức. Phép đối chiếu đánh giá bản kết hợp, không tách mức đóng góp riêng của mỗi pattern.

### Bàn giao bằng một repo

Chỉ cần repo `https://github.com/tuld1806/messenger`: mã baseline, `extensions/cloud/`, bootstrap dùng chung dự kiến trong `tools/native/`, bộ tải `load/comparison/`, notebook `load/kaggle/messenger_patterns_comparison.ipynb` và tài liệu cùng được quản lý phiên bản. Các đường dẫn bootstrap/bộ tải/notebook là đầu ra còn phải xây, không phải công cụ đang có sẵn. Khi phát hành, chốt commit chứa source/bộ tải/notebook nguồn rồi xuất bản notebook bàn giao đã điền URL repo và commit đầy đủ 40 ký tự đó; không yêu cầu file nguồn tự chứa SHA của chính commit tạo ra nó. Bản notebook bàn giao có thể đặt trong GitHub Releases của cùng repo. Notebook kiểm checkout/checksum trước khi chạy; không tải `HEAD` hoặc trộn mã giữa nhiều commit. Nếu repo private, phải có cách cấp quyền đọc qua secret; mục tiêu chỉ tải notebook và chạy mặc định áp dụng khi repo cùng artifact tải được bằng cấu hình đã bàn giao.

Người dùng cuối tải lên **một file `.ipynb`**, bật Internet và chọn Run All. Notebook phải tự bootstrap công cụ, cấu hình riêng, database/namespace, migrate, precheck, chạy B → RV → RV → B rồi xuất báo cáo/biểu đồ/dữ liệu thô trong ZIP đã loại secret. Thao tác này là tiêu chí nghiệm thu tương lai, chưa phải khả năng hiện tại.

Không đưa `node_modules`, database, runtime, `/tmp` hoặc credential thật vào Git. Bootstrap nhận runtime root tường minh: local dùng thư mục dữ liệu bền vững được chọn; Kaggle dùng workspace riêng của notebook. Thư mục tạm chỉ là nơi bootstrap tạo dữ liệu/công cụ trong phiên mới, không phải tài nguyên phải tồn tại sẵn trên máy người viết. Phiên bản, checksum và nguồn tải phải nằm trong repo; nếu phân phối MinIO binary đã build, có thể dùng GitHub Releases của chính repo với provenance/checksum, không cần repo thứ hai. Phải giải quyết nguồn artifact này trước nghiệm thu; không mặc định compile MinIO nặng trong mỗi phiên đo.

## 2. Bằng chứng đã đọc

- `Bao_cao_phan_tich_kiem_thu_Messenger.docx`, đặc biệt mục 4.4, 5 và 6.
- `messenger-load-result/bootstrap-metadata.json`, trạng thái 18 lượt chuẩn và `report.json`, `verification.json`, `resources.csv` của các lượt.
- `docs/GIAI_THICH_CLOUD_DESIGN_PATTERNS.md`.
- `src/dependencies.js`, `src/server.js`, `src/app.js`, MessageService, AssetService, AvatarService, roomSupport, repositories, schema, frontend gửi tệp.
- `load/README.md`, notebook/bootstrap, coordinator/worker/capture/reconciler/monitor v2, CLI, matrix, qualification và tài liệu xác minh v2 tại thời điểm khảo sát; các file này hiện chỉ còn là nguồn tham khảo trong lịch sử Git.

Mốc HEAD khi lập kế hoạch: `c9a8a9668297869941c7085e9ab54424d5b115ac`. Artifact cũ đo commit `981e2748a43933b03d33a9ae7eb3fb2f80e627ae`. Khi thực thi, ghi lại commit và checksum thực tế của cả ứng dụng và bộ đo.

### Kết luận về dữ liệu cũ

Read-api 100 users có trung vị p50 khoảng 22 ms, p95 41 ms. Shared-rooms-chat 50/100 users giao đúng hạn 100%. Hot-room-chat 100 users có khoảng 97,1% lượt gửi Socket chưa xác định kết quả trong 5 giây, đồng thời Locust đơn tiến trình đạt 99,1–99,5% CPU một lõi. Các thống kê Socket thành công chỉ đại diện cho khoảng 2,9% lượt gửi.

Đây là dữ liệu measurement v1, không phải đối chứng trực tiếp cho phép đo cải tiến dùng v2 hoặc giao thức đối chiếu mới. Giữ làm lịch sử; đo lại baseline bằng đúng bộ đo và workload sẽ dùng cho bản cải tiến.

## 3. Khảo sát bộ tải Kaggle v2 và trạng thái workspace

**Thay đổi workspace trong lúc cập nhật 08/12:** lúc khảo sát ban đầu, `load/` còn hiện diện; khi kiểm tra cuối, toàn bộ thư mục này đã vắng và Git ghi các file là deleted. Các nhận định v2 trong mục này và kết quả ngày 07/12 là lịch sử khảo sát, không khẳng định tooling đang tồn tại. Lượt cập nhật tài liệu không xóa/khôi phục thư mục đó. Khi triển khai, tạo bộ tải ngắn mới theo kế hoạch; đọc nguồn tham khảo ở commit `c9a8a9668297869941c7085e9ab54424d5b115ac`, không tự phục hồi toàn bộ notebook/ma trận cũ.

| Năng lực | Hiện trạng đọc từ code | Kết luận sử dụng |
| --- | --- | --- |
| Đọc và chat văn bản | Ba workload, 50/100 users, hai worker | Tái sử dụng primitives/validator; ba workload cũ không thuộc chương trình chạy ngắn |
| Chất lượng bộ sinh tải | CPU từng worker, scheduler lag, bằng chứng đầy đủ, snapshot DB, peer map toàn cục | Nền tảng phù hợp; vẫn phải qualification trên Kaggle thật |
| Chọn ứng dụng baseline/cải tiến | `startOwnedApp()` gọi cố định `./src/server`; bootstrap chạy một commit | Cần registry entrypoint và metadata variant |
| Rate Limiting | HTTP 4xx/Socket lỗi đã được phân loại rejected; chưa tách chính sách 429, cohort hoặc offered load | Cần workload spam và báo cáo riêng; HTTP hiện ghi mã lỗi chung `http_status_or_dto` |
| Valet Key | Không gửi tệp, không gọi presign/complete, không kiểm object | Chưa đánh giá được hiệu quả Valet |
| Tải độc lập tốc độ trả lời | Người dùng chờ kết quả và nghỉ 0,5–2 giây | Phù hợp hồi quy; chưa đủ cho đối chiếu chống spam vì 429 nhanh sẽ làm phát thêm yêu cầu |
| Đo Redis/MinIO | Monitor roots cố định app/PostgreSQL và worker/coordinator | Cần thêm process roots, tài nguyên và lifecycle storage |
| Dấu vết mã nguồn | `sourceChecksum()` duyệt src/public/prisma/load, chưa duyệt extensions | Cần checksum core, extension và harness riêng |
| Chạy Kaggle thực tế | Tài liệu v2 ghi mới kiểm tra local, chưa chạy calibration/ma trận Kaggle | Chưa được tuyên bố bộ đo đủ sức tại 100 users |

**Kết luận:** v2 là nền tảng có thể mở rộng để so sánh; chạy nguyên trạng chưa đủ để chứng minh hiệu quả của hai pattern.

Ngưỡng chất lượng hiện có phải giữ: **CPU mỗi worker >=90% trong 10 giây đo liên tiếp**, hoặc **scheduler lag p99 >=50 ms**, làm generator không qualified. Thiếu metric bắt buộc là thiếu bằng chứng. `executionStatus`, `evidenceComplete`, `correctnessPassed`, `generatorQualified` và hiệu năng là các kết quả riêng.

## 4. Ràng buộc toàn dự án

- Giữ nguyên file trong `src/`, `public/`, `prisma/`, cùng `package.json`, `package-lock.json`, `Dockerfile`, `compose.yaml` gốc.
- Code bổ sung nằm trong `extensions/cloud/`; package/lock, SQL, Dockerfile và Compose của extension nằm riêng.
- Công cụ đo mới nằm trong `load/comparison/`, tham khảo v2 trong lịch sử Git; không tự khôi phục bộ tải đã xóa.
- Phép đối chiếu chính thức chỉ nhận `baseline` và `combined`, một profile `chat-upload-spam-short`, bốn lượt B → RV → RV → B.
- Node.js 24.23.0; PostgreSQL major 16; Python Kaggle 3.10.19. Phiên bản npm gốc giữ theo lockfile.
- Giữ `poolMax = 10`, mức cô lập/khóa phòng và cách phân quyền baseline.
- Kích thước mỗi tệp: tối thiểu 1 byte, tối đa 5 MiB; tối đa 5 tệp mỗi tin. Không nâng giới hạn baseline.
- Tin thành công phải được commit trước khi phát sự kiện/ACK. Không phát trước rồi ghi DB sau.
- Không tự gửi lại lệnh tạo tin khi mất ACK. Timeout tiếp tục là chưa xác định kết quả cho tới bằng chứng bổ sung, không bị đổi thành rejected.
- Mỗi lượt dùng fixture và namespace tài nguyên riêng; chỉ cleanup dữ liệu do lượt đó sở hữu.
- Artifact công khai không chứa session, mật khẩu, Authorization, URL ký sẵn đầy đủ hoặc form credentials.

## 5. Cấu trúc bản chạy và giao diện ổn định

| Variant | Tên CLI | Rate limit | Upload |
| --- | --- | --- | --- |
| B | `baseline` | Tắt | Base64 qua Node.js, filesystem gốc |
| RV | `combined` | Bật | Direct upload |

RV bật đồng thời quota gửi tin và quota cấp ticket; đây là các policy khác nhau và đều phải ghi trong manifest. Nhóm người dùng thường/uploader ở dưới quota user; quota phòng 80/s không được chủ ý chặn tải trong kịch bản này. Không có public CLI hoặc benchmark cho bản chỉ Rate Limiting hoặc chỉ Valet; unit/integration có thể kiểm riêng service.

`startCloudServer({variant, env, host, logger})` trả `{app, server, io, dependencies, shutdown}`. Chỉ chấp nhận baseline/combined. Với B gọi lại `startServer()` gốc. Với RV tạo outer Express, gắn route upload/static/asset trước `createApp()` gốc, truyền service có quota/Valet rồi dùng `createRealtime()` gốc. `createApp()` có catch-all 404 nên không append route mới sau khi ứng dụng đã được tạo.

`createCloudDependencies({config, cloudConfig, database, clock, logger})` trả các dependency baseline cộng các adapter mới. Kết nối Redis/storage phải đóng khi shutdown, không để timer giữ process sống. Route API gốc giữ response envelope `{data}` / `{error:{code,message}}`; Socket giữ ACK envelope hiện hành.

```mermaid
flowchart LR
    C[Client] -->|HTTP hoặc Socket| Q[Quota gửi tin]
    Q --> M[Message service]
    M --> D[(PostgreSQL)]
    C -->|Xin quyền upload| U[Upload control API]
    U -->|URL và policy ngắn hạn| C
    C -->|Byte tệp trực tiếp| S[(MinIO)]
    C -->|Complete rồi gửi tham chiếu| M
    M -->|Sau commit| E[Dispatcher baseline]
```

## 6. Rate Limiting

Token bucket dùng Redis single instance; Lua kiểm tra và trừ token của các bucket trong một thao tác. Dùng thời gian Redis, không dựa vào đồng hồ từng Node.js. Khi một bucket thiếu token, không trừ bucket còn lại. Namespace có run/deployment scope và TTL.

Policy khởi đầu để thử nghiệm, cấu hình và đóng băng trước khi đo:

| Policy | Tốc độ | Burst |
| --- | --- | --- |
| Theo user, gộp mọi phòng và HTTP/Socket | 5 tin/giây | 10 tin |
| Theo phòng | 80 tin/giây | 160 tin |
| Cấp batch ticket theo user | 2 batch/giây | 4 batch |

Đây là tham số thử nghiệm, chưa phải hạn mức sản phẩm được suy ra từ phép đo cũ. Mỗi lệnh gửi tính một token, không tính theo số người nhận. Avatar không thuộc policy trong giai đoạn này.

`quota.consume({scope, userId, roomId, kind, cost})` trả `{allowed, retryAfterMs}`. `kind` là `message` hoặc `upload-ticket`; `cost=1`. `RateLimitedMessageService.send(sessionId, roomId, input)` xác thực danh tính, kiểm tra quota, rồi gọi service được bọc đúng một lần. Các method khác được delegate và giữ đúng `this`.

Vượt quota: `AppError('RATE_LIMITED', message, 429)` trước khi ghi tin hoặc phát sự kiện; Socket nhận cùng code/status qua handler gốc. Redis không sẵn sàng: `RATE_LIMIT_UNAVAILABLE`, status 503; không âm thầm bỏ hạn mức. Service guard bảo vệ luồng ghi/phát tin; nó không tự bảo vệ chi phí nhận/phân tích body HTTP đã diễn ra trước đó.

## 7. Valet Key

### 7.1 API và frontend bổ sung

1. `POST /api/cloud/uploads`: Bearer session; body `{roomId, files:[{fileName,size,contentType}]}`. Kiểm session, quyền gửi và trạng thái mute; trả `{data:{uploads:[{uploadId,method:'POST',url,fields,expiresAt}]}}`.
2. Client gửi multipart POST **trực tiếp** tới object storage. Policy khóa staging key, hạn 120 giây, content-length-range 1..5 MiB. File phải được append sau các form fields.
3. `POST /api/cloud/uploads/:uploadId/complete`: kiểm owner, phòng, hạn và object thật; xác minh kích thước rồi promote sang key mà URL upload không thể ghi đè. Trả `{data:{uploadId,attachmentRef:'valet:<uuid>',fileName}}`.
4. Client gửi API messages hiện hành với `{content,uploadedFiles:[{attachment:'valet:<uuid>',fileName}]}`. Đây là extension của **variant combined**, không được gửi cho B. Wrapper nhận diện refs; payload base64 vẫn đi nhánh tương thích để kiểm tra hồi quy.

Để giữ file frontend gốc, outer app phục vụ module mới tại `/js/uploads.js`; module này export lại `validateFiles`, ghi âm và các hàm còn lại từ alias `/cloud/base/uploads.js` trỏ tới file gốc. Chỉ `encodeFiles(files)` đổi sang xin ticket/upload/complete. Nó lấy room và session hiện hành từ các module state/session đang được dùng, chụp danh tính trước upload, hủy nếu danh tính/phòng đổi trước khi trả refs. Không sửa app.js và không thay global fetch.

### 7.2 Trạng thái và giao dịch

Thêm SQL schema `cloud_extensions`, bảng `uploads`: `id`, `scope`, `owner_id`, `room_id`, `staging_key`, `object_key`, `original_name`, `expected_size`, `actual_size`, `etag`, `media_type`, `state`, `expires_at`, `attached_message_id`, `created_at`, `completed_at`. UUID và tên cột dùng nhất quán trong repository mới. Public Prisma schema giữ nguyên; dùng SQL tham số hóa từ Prisma transaction client cho bảng bổ sung.

Trạng thái chính: `ISSUED -> READY -> ATTACHED`; nhánh hết hạn `EXPIRED`. Ticket liên kết owner/phòng, hạn tham chiếu 15 phút từ khi cấp. Complete lặp khi đã READY trả cùng ref; ticket ATTACHED không được tạo tin lần nữa.

URL ký sẵn là bearer credential và có thể dùng lại trong thời hạn. Không coi nó là single-use. Keys có dạng `scopes/<scope>/staging/<uploadId>` và `scopes/<scope>/objects/<uploadId>`. Complete phải copy object bên trong storage từ staging sang key đích với điều kiện ETag của nguồn đã kiểm tra, rồi xác minh metadata đích trước khi READY. Client không có quyền ghi key đích. Upload lại staging sau complete không được thay byte của tệp READY/ATTACHED. Một upload có lifecycle lock giữa complete/GC; không cho hai completion ghi đè key đích của nhau. Lệnh complete đồng thời khi đang xử lý trả 409 và cho phép thử complete lại, không tạo ticket thứ hai.

Nhánh Valet của `ValetMessageService.send()` dùng lại `createRoomSupport()`, `MessageRepository` và DTO gốc. Trong **cùng một transaction**: khóa phòng/user, kiểm lại session/quyền/mute, khóa ticket theo thứ tự UUID, kiểm owner/phòng/READY/hạn, tạo AttachmentAsset + message + attachments, chuyển ticket sang ATTACHED và lưu message ID. Sau commit mới phát event. Không gọi storage trong lúc giữ transaction khóa phòng; READY đã trỏ object bất biến.

Asset row dùng `id=uploadId`, `filePath='cloud:<scope>:<uuid>'`, URL vẫn `/api/assets/<uuid>` để renderer hiện hành chấp nhận. Scope trong descriptor cho phép cleanup dựng lại key sau khi ticket bị cascade-delete do xóa phòng. Không nhét URL ký sẵn vào DB vì URL dài và có hạn.

### 7.3 Đọc, sửa, xóa và thu hồi tài nguyên

Outer asset route kiểm row cloud trước: trả redirect no-store tới signed GET 60 giây, dùng media type đã kiểm từ prefix nhỏ hoặc ép download với loại chưa nhận diện. Với asset local, chuyển về controller gốc. Bucket private, không public-read. Quyền truy cập link asset không được mở rộng hơn hợp đồng capability URL hiện hành của baseline.

Recompose MessageService bằng class gốc với `HybridAssetService` cho nhánh legacy/edit/delete; adapter delegate filesystem local và xử lý cleanup cloud. RoomService nhận cleanup hook thông qua `createDependencies()` ngay lúc khởi tạo. Chỉ thay property trả về `dependencies.assetService` là chưa đủ vì MessageService/RoomService đã giữ dependency cũ trong constructor.

Xóa metadata gắn với tin trong transaction; xóa object sau commit và có sweep đối soát namespace. Khi xóa storage thất bại, giữ dấu vết để retry; không biến một mutation đã commit thành lỗi gửi lại. GC lấy lifecycle lock của ticket và recheck trạng thái/reference trước khi xóa, không đua với send/complete. Staging quá hạn và READY không dùng được dọn sau hạn ticket + grace 5 phút. Chỉ owner run được cleanup prefix của run; không xóa bucket chung.

Download link đã cấp có thể còn hiệu lực tối đa 60 giây nếu object chưa xóa xong. Đây là khác biệt cần kiểm thử/ghi nhận so với phục vụ file local.

### 7.4 Đóng gói và môi trường

SDK Redis/S3 đặt trong package/lock riêng của extension, cài save-exact, kiểm khả năng tương thích trước benchmark. Chốt version và checksum binary Redis/MinIO trong toolchain manifest trước phép đo.

Local demo có thể dùng native hoặc Compose bổ sung; bản native trên máy mới cần bootstrap bàn giao bên dưới. Kaggle dùng process native do notebook sở hữu; không giả định Docker/systemd. Object storage signing endpoint phải là địa chỉ client thật truy cập, độc lập endpoint nội bộ nếu cần; không sửa host của URL sau khi ký. Trên Kaggle worker dùng 127.0.0.1, không cần tunnel hoặc mở bucket ra Internet.

Bàn giao trên máy khác cần bootstrap native dùng chung ở `tools/native/` theo K0 của [kế hoạch bộ tải](../plans/2026-12-07-kaggle-pattern-comparison.md). Bootstrap phải tự chuẩn bị phiên bản đã ghim từ môi trường sạch, kiểm dung lượng ở filesystem thực dùng trước tải/cài, tạo private config, quản lý đúng PID/port/data-dir và dừng chỉ service do nó sở hữu. Local/Kaggle không được phụ thuộc vào binary hoặc dịch vụ đã chuẩn bị thủ công trong `/tmp`. Luồng test native phải tách kiểm cấu hình Docker Compose để không cần Docker.

Compose là lựa chọn đóng gói riêng; build/start Docker hoàn chỉnh chưa được xác minh do lỗi hết dung lượng trong lần thử. `runtime-versions.json` cần đối chiếu lại với nguồn native artifact và cấu hình Compose thực tế trước phát hành; metadata cũ không thay thế bằng chứng build/chạy trên môi trường mới. Hiện chưa có bộ bootstrap được nghiệm thu từ clone sạch.

Trước bốn lượt đối chiếu, xác minh binary MinIO pin có thể cài/chạy trong kernel và presigned POST/CORS/copy/read hoạt động thật. Nếu không đạt, đánh dấu phép so sánh chưa chạy và chuyển sang môi trường hỗ trợ cùng topology; không thay storage giữa các lượt cùng phiên bản. Precheck chức năng nhỏ không tự kích hoạt ba smoke và hot-room calibration 100 người của notebook cũ.

## 8. Kịch bản ngắn đã chốt: chat có upload và spam

### 8.1 Hai phiên bản, một hợp đồng đo

Chỉ chạy B (`baseline`) và RV (`combined`), cùng profile `chat-upload-spam-short`, seed `20261206`. Không chạy benchmark từng pattern riêng hoặc ma trận nhiều kịch bản/mức tải. Notebook v2 chỉ còn là nguồn tham khảo trong Git; chương trình đối chiếu ngắn có entrypoint/notebook riêng, không gọi hoặc tự phục hồi luồng ma trận cũ.

Giao thức `comparison-v1`, `measurementVersion:3` ghi cohort, lịch dự kiến/thực phát, các phase và file workflow. Có thể dùng lại capture/monitor primitives của v2, nhưng không nhét POST cấp ticket/upload/complete vào reconciler v2 vốn coi POST là gửi tin. Monitor giữ schema riêng được khai báo trong contract. Không đổi version của artifact lịch sử để đưa vào phép đối chiếu.

Manifest ghi appVariant, appCoreChecksum, extensionChecksum, harnessChecksum, commit/lock hashes, fixture checksum, workload checksum, seed, topology, CPU allocation, process roots, quota, file hash/size và deadline. B/RV dùng cùng mã core, pool=10, NODE_ENV=test, logical operation schedule và byte tệp; số HTTP request giữa hai workflow được phép khác nhau có chủ đích. Mỗi lượt fresh fixture/Redis namespace/storage prefix; các lượt chạy nối tiếp trên cùng kernel.

### 8.2 Người dùng và dữ liệu

50 người dùng hoạt động, 5 phòng, mỗi phòng đúng 10 kết nối:

| Cohort | Tổng | Mỗi phòng | Lịch hoạt động trong measurement |
| --- | --- | --- | --- |
| Normal | 40 | 8 | 0,5 tin/s/user trong `[0,150)` |
| Uploader | 5 | 1 | Một tệp 5 MiB/workflow, mỗi 10s, bắt đầu trong `[30,120)` |
| Spammer | 5 | 1 | 20 tin/s/user trong `[60,120)` |

Có thể giữ fixture hiện hành 100 users/11 rooms/11.000 tin nền và chọn index `i % 10 < 5` trong 100 users để lấy 50 users ở 5 shared rooms. Normal là các index được chọn dưới 80, uploader là 80..84, spammer là 90..94. Manifest phân biệt fixtureUserCount=100 và activeUsers=50; peer denominator chỉ dùng 50 user kết nối, không giảm khi có disconnect trong measurement. Hot room và users khác không phát tải.

Normal gửi theo interval 2s, offset cố định phân tán trong một interval. Spammer gửi theo interval 0,05s. Trộn text 25% HTTP/75% Socket theo lịch xác định trước; tệp luôn gửi message qua HTTP ở cả B/RV. Payload text vẫn 128 codepoints/163 UTF-8 bytes và có marker duy nhất. Không phát nhanh hơn khi nhận 429, không tự retry tạo tin.

Uploader bắt đầu tại `30 + offset + 10*k`, với offsets `[0,2,4,6,8]`, k=0..8. Tổng chính xác **45 file workflows/lượt**, **225 MiB byte tệp được chào tải**, cùng 3.000 lệnh normal và 6.000 lệnh spam được lên lịch. Tổng 9.045 logical message operations là lịch đầu vào, không phải số tin thành công. Nếu toàn bộ upload được dispatch, phần base64 của B vào Node xấp xỉ **300 MiB**, chưa cộng metadata; RV gửi payload tệp tới MinIO và chỉ gửi metadata/ref tới Node. Báo byte thực phát/hoàn tất, không trình bày offered bytes như goodput.

Tạo byte, base64 và SHA-256 trước measurement, cùng seed ở B/RV. Workflow đo thời gian mạng, không đo FileReader/base64 của browser. Giới hạn in-flight 128 text commands/user, 2048 commands toàn run và 2 file workflows/uploader; chạm trần hoặc bỏ operation phải ghi bằng chứng, làm workloadValid=false. Không âm thầm giảm nhịp.

### 8.3 Bốn giai đoạn trong cùng một lượt

| Phase | Khoảng measurement | Thời lượng | Tải và mục tiêu quan sát |
| --- | --- | --- | --- |
| normal | `[0,30)` | 30s | Chỉ normal: độ trễ ban đầu và chi phí thêm của RV |
| upload | `[30,60)` | 30s | Normal + uploader: byte vào Node, CPU/RSS, độ trễ normal |
| stress | `[60,120)` | 60s | Normal + uploader + spammer: hạn chế spam và phục vụ normal |
| recovery | `[120,150)` | 30s | Dừng operation upload/spam mới; tiếp tục normal, quan sát tồn đọng |

Thời điểm của operation lấy theo lịch gửi, không theo lúc ACK/event quay về. Giữ cohort, phase gốc khi hoàn tất ở giai đoạn sau. Báo thêm receive-time throughput/backlog để thấy tác động chuyển tiếp; không coi recovery hoàn toàn hết tải chỉ vì đã dừng phát mới.

Quota RV giữ user 5/s burst 10, room 80/s burst 160 và cấp ticket 2 batch/s burst 4. Phòng có đầu vào khoảng 24,1 tin/s khi stress nên room quota không chủ ý trở thành điểm chặn; kiểm lại bằng evidence. Normal/uploader dưới quota user. Năm spammer chào tổng 100 tin/s; RV giới hạn user về khoảng 25 tin/s sau burst. Giá trị accepted thực tế vẫn phải đo, không điền từ công thức vào report.

### 8.4 Bốn lượt và ngân sách 15–20 phút

| Lượt | Phiên bản | Cặp đối chiếu |
| --- | --- | --- |
| 1 | B | Cặp 1: B trước |
| 2 | RV | Cặp 1: RV sau |
| 3 | RV | Cặp 2: RV trước |
| 4 | B | Cặp 2: B sau |

Không shuffle thứ tự này hoặc tự mở rộng repetitions. Với mỗi lượt: spawn 50 người ở 5 user/s khoảng 10s, warm-up text 15s, quiesce 30s, measurement 150s, observation 30s: **235s = 3 phút 55 giây/lượt**. Bốn lượt có **940s = 15 phút 40 giây các pha cố định**. Ngân sách còn lại dành cho fixture, start app, precheck nhỏ, snapshot, hash checks, shutdown/reconcile/cleanup; dự kiến khoảng 17–20 phút khi môi trường đã cài. Ghi elapsed thực, không hứa trần 20 phút trong mọi kernel và không rút deadline khi chuẩn bị chậm.

Không gọi ba smoke + hot-room-100 calibration của bootstrap cũ vì tốn thời gian và không kiểm chứng đúng workload. Thay bằng precheck chức năng nhỏ nằm trong setup của lượt đầu từng phiên bản: health/auth, một text command và một file workflow tới khi kiểm byte hoàn tất; ghi marker setup và loại khỏi mẫu đo. Không thêm lượt đo vào bốn lượt. Precheck upload phải hoàn tất trước warm-up; warm-up chỉ text để quiesce 30s không còn workflow tệp kéo qua measurement.

Kiểm CPU worker, scheduler/dispatch lag và đủ evidence trên từng lượt, cả toàn measurement lẫn phase stress. Bị lỗi precheck/lifecycle/quality thì dừng và ghi trạng thái thực/NOT RUN cho lượt sau; không tự chạy một loạt bù hoặc tắt gate để đủ kết quả. Binary/toolchain được cài trước ngân sách benchmark, không tính thời gian tải/cài dependency vào 17–20 phút.

### 8.5 Deadline và hậu kiểm

Text command có response deadline 5s, peer horizon 30s từ command send. File workflow deadline tổng 30s từ scheduledAt; request dùng phần thời gian còn lại, command ACK deadline min(5s, remaining budget). File workflow cuối được lên lịch ở giây 118, hết budget chậm nhất giây 148; peer horizon muộn nhất giây 178. Observation tới giây 180 sau measurement start bao phủ cả file cuối và normal gửi cuối measurement. Lệnh đã dispatch có thể persist muộn: timeout giữ nguyên outcome, snapshot bổ sung bằng chứng, không tự đổi thành rejected.

DB snapshot join ticket/AttachmentAsset/message và ordered attachments; kiểm mỗi file đã được lưu/gắn bằng download ngoài measurement, đúng size và SHA-256. Không dùng checksum metadata client gửi làm chứng minh byte object. Upload thất bại phải hiện failed/unresolved cùng ticket/object state; không loại khỏi mẫu. Download kiểm tra sau đo chỉ chứng minh correctness, không chứng minh thời gian file sẵn sàng cho người nhận. Signed URL/private credentials không xuất vào artifact công khai.

429 có marker trong DB hoặc MESSAGE_CREATED là correctness failure. Phân biệt 429 RATE_LIMITED, 503 RATE_LIMIT_UNAVAILABLE, 4xx khác, timeout và indeterminate. Zero duplicates, không phát trái quyền, ACK thành công phải có message trong DB. GC/cleanup không xóa tệp còn được tham chiếu hoặc prefix của lượt khác.

### 8.6 Số liệu và ba biểu đồ trình bày

1. **Trải nghiệm normal qua bốn phase:** accepted ACK p95 và tỷ lệ peer delivery trong 5s, B/RV cạnh nhau. Độ trễ là tập mẫu thành công có điều kiện, luôn kèm n, timeout/unresolved và denominator; thêm receive-time backlog khi có.
2. **Byte upload đi vào Node:** logical HTTP request body bytes thực phát tới app và tới storage, theo phase/cohort; B base64 so RV metadata/ref. Ghi rõ chưa phải NIC bandwidth. Không gộp control response/signed URL thành payload tệp.
3. **Spam được nhận/bị chặn/khác:** counts hoặc tốc độ theo thời gian, tách accepted, RATE_LIMITED/429, timeout/unresolved và lỗi khác. Không cộng 429 vào successful messages/s.

Bảng phụ ghi file workflow completion, latency từng stage/tổng workflow, correctness size/hash, CPU/RSS app và tổng app+Postgres+Redis+MinIO+generator. Redis/MinIO cùng Kaggle có thể dịch chuyển CPU/RAM thay vì giảm tổng; không chỉ chọn metric thuận lợi. Giữ sample count của phase upload ngắn: 15 workflows/lượt trước stress, 30 trong stress.

Hiển thị riêng hai kết quả B và hai kết quả RV; tính delta cùng cặp và giữ bảng raw per-run. Có thể dùng median/range mô tả hai lần lặp, nhưng không lấy trung bình p95 thành p95 gộp hoặc khẳng định độ tin cậy thống kê cao. Không đặt trước kết luận baseline phải chậm hoặc RV phải giảm CPU; nếu baseline vẫn khỏe thì nêu rõ kết quả null về latency và trình bày capability chặn spam/offload byte đã quan sát. Không suy ra khả năng chịu tải tối đa hoặc mức đóng góp riêng của từng pattern.

### 8.7 Điều kiện dùng phép đối chiếu

Mỗi lượt cần execution DONE, evidence đầy đủ, generator qualified, workloadValid và contract/checksum/topology khớp cặp. Correctness app được báo riêng và luôn giữ trong bảng, không đổi thành lỗi generator hoặc âm thầm loại khỏi báo cáo. Hạn mức không phải SLO sản phẩm.

Giữ gate CPU mỗi worker >=90% trong 10s liên tiếp, scheduler lag p99 >=50ms; kiểm cả stress phase. Dispatch lag p99 >=50ms, một operation trễ >1s hoặc có operation không phát làm workloadValid=false. Thiếu component metric là thiếu bằng chứng, không phải CPU=0. Monitor thêm Redis/MinIO/GC khi có, tránh double-count process trees. Lỗi shutdown SIGTERM đã ghi ở mục 10 phải được kiểm lại trước khi nghiệm thu lifecycle.

## 9. Tiêu chí nghiệm thu

1. Chạy B đúng entrypoint gốc và RV bật đồng thời Rate Limiting/Valet; public variant khác bị từ chối. Checksum core không đổi, baseline functional regression đạt.
2. Profile đúng 50 active users/5 rooms; phases 30/30/60/30s, 3.000 normal, 6.000 spam và 45 file workflows được lên lịch. B/RV dùng cùng schedule/byte/seed và thứ tự đúng B → RV → RV → B.
3. Quota chung HTTP/Socket/nhiều session, nguyên tử; 429 không lưu/phát tin. Normal không bị gộp với spam trong thống kê thành công/độ trễ.
4. Valet upload trực tiếp, xác minh quyền/hạn/kích thước, object READY bất biến, attach nguyên tử và cleanup đúng. Browser/ghi âm giữ hoạt động, không sửa file baseline.
5. Ba biểu đồ và bảng hậu kiểm/tài nguyên có đầy đủ mẫu, lỗi và unresolved; không giả định cải thiện latency/CPU khi chưa đo.
6. Precheck nhỏ trong setup, quality gate trên bốn lượt và thời lượng thực được ghi. Không tự kích hoạt ma trận cũ; nếu chưa thực thi Kaggle thì giữ NOT RUN.
7. Một commit trên repo `tuld1806/messenger` chứa ứng dụng, bootstrap, bộ tải và notebook; notebook bàn giao ghim commit đó. Nghiệm thu từ clone/workspace sạch không dùng binary/dịch vụ của phiên phát triển: bootstrap → migrate/precheck → chức năng B/RV → dừng/chạy lại; local giữ dữ liệu demo, test/load dùng tài nguyên riêng.
8. Chạy notebook từ phiên Kaggle mới bằng Run All, lưu đủ log phiên bản/checksum, thời gian cài riêng, bốn lượt và ZIP kết quả không chứa session/credential/URL ký sẵn. Thiếu artifact, capability, dung lượng hoặc chất lượng bộ sinh tải phải dừng có lý do và giữ trạng thái thực; trước lượt Kaggle thật vẫn ghi NOT RUN, không suy từ kiểm thử local.

## 10. Kết quả kiểm tra local lịch sử ngày 07/12/2026

Phần này giữ nguyên kết quả kiểm chứng bộ tải cũ của lượt lập kế hoạch ngày 07/12, không phải bằng chứng kiểm thử phần mở rộng hoặc bootstrap mới. Kết quả triển khai ứng dụng ngày 08/12 được ghi riêng trong [VALIDATION](../../../extensions/cloud/VALIDATION.md); lượt cập nhật tài liệu bàn giao không chạy lại benchmark. Runtime local của lượt cũ: Node.js 24.23.0, Python 3.10.12 với virtualenv dependency hiện có. Không dùng số đo local làm kết quả hiệu năng Kaggle.

| Kiểm tra thực chạy | Kết quả |
| --- | --- |
| Python `unittest discover -s load/tests -p 'test_*.py' -q` | 88 đạt |
| Jest `tests/unit/load.test.js`, `tests/unit/loadCleanup.test.js` | 42 đạt, 2 suites |
| Node runner mặc định `node --test load/tests/*.test.js` | Không hoàn tất; đã ngắt để kiểm tra có deadline |
| Node không tách test process, `--test-isolation=none --test-timeout=15000 --test-concurrency=1` | 43 đạt, 1 cancelled do timeout; lệnh ngoài hết hạn 30s, exit 124 |
| Notebook baseline v2 | 4 code cells parse thành công; chưa thực thi Kaggle |
| Rà soát tài liệu | Link nội bộ, code fences, task headers và số lượt ma trận hợp lệ |
| Diff src/public/prisma/load và cấu hình ứng dụng gốc | Không thay đổi trong lượt lập kế hoạch |

Test chưa hoàn tất là `load/tests/cli-v2.test.js:110`, kiểm một process có SIGTERM handler thoát nonzero và không được qualify shutdown thành công. Chưa xác định nguyên nhân gốc của timeout; không coi 43 test còn lại là toàn bộ suite đạt. Trước khi dùng lifecycle gate để chốt kết quả Kaggle, cần làm rõ test này trên môi trường thực chạy và kiểm lại toàn bộ Node suite. Tài liệu xác minh v2 trước đây ghi 44 test Node đạt là kết quả của lượt trước, không thay cho kết quả kiểm lại hiện tại.
