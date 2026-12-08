# Xác minh Rate Limiting + Valet Key

Ngày thực hiện: 2026-12-08. Đây là kiểm thử chức năng và đóng gói; chưa xây bộ tải, chạy benchmark hoặc kết luận về mức tăng hiệu năng.

## Ứng dụng

Kết quả các lượt xác minh native trong quá trình triển khai:

| Phạm vi | Kết quả |
| --- | --- |
| Extension unit/HTTP | 55 đạt, 0 lỗi, 0 bỏ qua |
| Extension integration với PostgreSQL, Redis và MinIO thật | 23 đạt |
| Extension Chromium | 6 đạt |
| Baseline unit | 174 đạt |
| Baseline integration | 241 đạt |
| Baseline Chromium | 6 đạt |

Hai suite unit của bộ tải cũ phụ thuộc thư mục `load/` đã bị xóa trước triển khai nên được loại khỏi lượt regression baseline. Không khôi phục hoặc thay đổi bộ tải trong công việc này.

Lượt extension unit/HTTP được chạy lại khi chuẩn bị Docker và vẫn đạt 55/55. Bộ Chromium native kiểm tra upload trực tiếp 1 MiB, 5 MiB, batch 5 tệp, SHA-256 khi tải lại, preview/ghi âm, hủy upload khi đổi quyền/phiên, giữ draft khi 429, reconnect, edit/delete và mất kết nối trong issue/complete.

Storage preflight native đạt các kiểm tra exact POST policy, conditional copy, byte READY bất biến, download private, CORS, policy hết hạn và SHA-256. Garbage collector dry-run chạy được, không phát sinh lỗi.

Lệnh xác minh chính:

```bash
npm --prefix extensions/cloud test
npm --prefix extensions/cloud run verify:baseline
# Với môi trường kiểm thử riêng theo README:
npm --prefix extensions/cloud run test:integration
npm --prefix extensions/cloud run test:browser
```

## Baseline

`scripts/verify-baseline.js` đối chiếu SHA-256 với commit `c9a8a9668297869941c7085e9ab54424d5b115ac`: **67/67 file giữ nguyên**. Không sửa source, frontend, Prisma hoặc Docker/package/Compose gốc. Các file xóa sẵn trong workspace được giữ nguyên.

## Local dùng thử

Đã chuẩn bị `.env.local` riêng cho app development cổng 3107, database `messenger_local_dev`, bucket `messenger-local-demo`, scope `local-demo`. Tận dụng các dịch vụ native sẵn có: PostgreSQL 55439, Redis 16379, MinIO 19000. Migration baseline/extension, seed gốc 3 tài khoản và storage preflight đều thành công.

Lượt smoke HTTP trên app local ngày 2026-12-08 đạt: health `OK`, đăng nhập, tạo phòng, direct upload với CORS thật, complete/Valet ref, gửi tin có attachment và tải lại đúng SHA-256. Xóa phòng cũng xóa attachment; URL asset trả 404. Fixture smoke được dọn và app kiểm tra đã dừng. Đây là kết quả trên các dịch vụ của phiên phát triển, không phải nghiệm thu máy mới. [LOCAL_QUICKSTART.md](LOCAL_QUICKSTART.md) hiện mô tả cấu hình thủ công với dịch vụ đã cài và không phụ thuộc binary `/tmp` của phiên đó. Không chạy benchmark.

## Trạng thái bàn giao và Kaggle

Bootstrap local/Kaggle, bộ tải comparison và notebook mới chưa triển khai; chưa thử cài từ clone sạch, chưa chạy bốn lượt Kaggle. Xem [yêu cầu bàn giao một repo](../../docs/BAN_GIAO_LOCAL_KAGGLE.md). Thay đổi README/hướng dẫn không làm các mục này thành đã nghiệm thu.

Lệnh unit extension hiện còn cần Docker Compose CLI cho `packaging.test.js`; cần tách test đóng gói khỏi lane native trong K0. `runtime-versions.json` còn ghi image Quay cũ trong khi Compose hiện build MinIO từ source; metadata cần đồng bộ và kiểm chứng trong K0 trước khi dùng làm manifest kết quả. Không dùng cờ/image trong manifest cũ để tuyên bố container đã chạy.

## Docker

Build Docker chưa hoàn thành; ứng dụng Docker chưa sẵn sàng dùng thử. PostgreSQL và Redis đã từng đạt healthy trong deployment riêng `messenger-cloud-demo`, nhưng Docker Desktop dừng giữa lúc build ứng dụng và MinIO.

Chẩn đoán ngày 2026-12-08: ổ C chứa dữ liệu Docker đầy 100%, chỉ còn khoảng 235–296 MiB. Log Docker Desktop ghi `ENOSPC`/không đủ dung lượng; log VM có lỗi ghi filesystem rồi dockerd `SIGBUS`. Các tác vụ build đã dừng. Chưa xóa image, cache, volume hoặc tự khởi động lại Docker. Cần xử lý dung lượng ổ chứa Docker trước khi tiếp tục. Chưa xác minh migration, storage preflight hoặc browser trên deployment Docker này.

Image MinIO từ registry Quay/Docker Hub không tải được trong môi trường này. `Dockerfile.minio` thay bằng build từ cùng upstream commit đã ghim, kiểm Go module checksum, chạy bằng user không phải root và có readiness healthcheck. Dockerfile-specific ignore giữ source storage của extension trong build context, đồng thời loại credential và dependency trên host. Setup storage dùng endpoint nội bộ; ứng dụng cấp URL dành cho trình duyệt theo endpoint public.
