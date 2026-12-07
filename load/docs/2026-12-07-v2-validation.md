# Xác minh bộ đo Kaggle CPU v2 — 07/12/2026

Đây là kiểm tra chức năng local, không phải kết quả sức tải trên Kaggle. Chỉ thay đổi file trong `load/`; backend, schema, API và pool không đổi.

## Kiểm tra tự động

| Bộ kiểm tra | Kết quả |
| --- | --- |
| Python: `python -m unittest discover -s load/tests -p "test_*.py" -q` | 103 đạt |
| Node: `LOAD_MONITOR_TEST_PYTHON=<venv-python> node --test load/tests/*.test.js` | 20 đạt, không bỏ qua |
| Jest: `node node_modules/jest/bin/jest.js --runInBand tests/unit/load.test.js tests/unit/loadCleanup.test.js` | 33 đạt, 2 suite |
| Notebook | 4 code cell parse thành công; chưa thực thi trên Kaggle |

Runtime local: Node.js 24.23.0, Python 3.10.12, PostgreSQL 16.16. Notebook vẫn pin Python 3.10.19. Không dùng thời gian phản hồi của smoke để suy ra khả năng chịu tải.

## Smoke với PostgreSQL thật

Mỗi lượt dùng fixture mới, hai worker, 3 user, warm-up 1 giây, measurement 3 giây, deadline 5 giây và observation 30 giây. App và bộ phát tải chạy bằng process được CLI quản lý; monitor lấy mẫu process thật và PostgreSQL thật. Sau mỗi lượt đã cleanup đúng fixture, giữ artifact để kiểm tra.

| Kịch bản | Execution | Evidence đầy đủ | Correctness |
| --- | --- | --- | --- |
| `hot-room-chat` | DONE | True | True |
| `shared-rooms-chat` | DONE | True | True |
| `read-api` | DONE | True | True |

`generatorQualified` là `null` trong smoke theo thiết kế; smoke không được dùng thay cho calibration hoặc baseline. Bản tóm tắt có số đếm lấy từ report thật nằm trong [2026-12-07-v2-validation.json](2026-12-07-v2-validation.json).

## Các lỗi đã được bắt và kiểm tra lại

- Shared-room smoke giữ đúng index fixture gốc `0,10,20` khi chia hai worker và merge evidence.
- Socket mất kết nối trước measurement làm readiness thất bại; sự kiện trong measurement không giảm mẫu số peer. Kiểm tra cả race trong lúc chờ phase ACK.
- Scheduler giữ `expectedAt` và thời điểm thức dậy thật; stall vượt cuối measurement không bị bỏ khỏi số liệu.
- Kiểm tra sự nhất quán giữa request/response, cửa sổ thời gian, writer stats; exit code/signal và gate của báo cáo cuối.

## Phần chưa chạy

Chưa chạy ba smoke, calibration 100 user hoặc ma trận 18 lượt trên Kaggle. Sau khi push commit chứa các thay đổi này, mở notebook và chạy với `RUN_MATRIX=False` trước; chỉ bật ma trận khi evidence và generator qualification đạt. Các metric nội bộ ứng dụng chưa được instrument vẫn được liệt kê là chưa đo.

## Xác minh bổ sung sau khi gỡ bộ tải cũ

Ngày 07/12/2026, theo yêu cầu xóa v1: CLI/runner/verify/report chỉ hỗ trợ v2. Đã xóa sáu file triển khai/test v1, giữ validator cần thiết tại `v2/dto.py`. Fixture seed/checksum giữ nguyên thuật toán để dữ liệu thử vẫn tái lập. Hai file unit test tích hợp trong `tests/unit/` được chuyển sang hợp đồng v2.

- Python: **88 bài đạt**.
- Node load: **44 bài đạt**, không bỏ qua.
- Unit test tích hợp bộ tải: **42 bài đạt**, 2 suite.
- Smoke mặc định v2 với PostgreSQL thật: **DONE**, evidence đầy đủ và correctness đạt; đã cleanup fixture.
- Notebook chặn ngay khi một smoke thiếu evidence hoặc artifact không phải version 2; review độc lập đã xác nhận hai trường hợp này.

Lượt bổ sung vẫn chỉ là kiểm tra chức năng local. Chưa thực thi calibration hoặc ma trận đầy đủ trên Kaggle. Các số đếm ở phần đầu ghi nhận lượt kiểm tra trước khi gỡ v1; phần bổ sung này là kết quả hiện tại.
