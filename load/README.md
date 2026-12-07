# Kiểm thử tải Messenger — baseline v2

Bộ tải chỉ còn baseline v2, dùng backend Node.js/PostgreSQL của base và ba workload `read-api`, `shared-rooms-chat`, `hot-room-chat`. Không đo upload hoặc đăng ký/đăng nhập trong khoảng đo. CLI mặc định `measurementVersion: 2`; có thể ghi rõ `--measurement-version 2`. Version 1, `--drain-seconds` và cờ `--smoke` của lệnh `load:run` đã bị loại bỏ; dùng `--kind smoke` cho lượt ngắn. Artifact cũ không bị xóa, nhưng không còn được runner/verify/report hỗ trợ.

## Chạy trên Kaggle CPU

Mở [messenger_load.ipynb](kaggle/messenger_load.ipynb), bật Internet và nhập **commit đã push** từ `https://github.com/tuld1806/messenger.git`. Notebook lấy đúng mã nguồn trong commit đó. Node.js 24.23.0, Python 3.10.19, PostgreSQL 16 và Locust chạy bằng process được quản lý; không cần Docker, systemd hoặc tunnel. Hai worker phát tải trên cùng máy, tổng spawn rate 5 user/s; deadline phản hồi **5 s**, observation horizon **30 s** cho mọi loại run.

Với `RUN_MATRIX=False`, notebook chạy ba smoke 3 users (warm-up 2 s/đo 5 s, sau đó vẫn quan sát 30 s) rồi qualification `hot-room-chat` 100 users (warm-up 15 s/đo 30 s). Chỉ đặt `RUN_MATRIX=True` để chạy tiếp 18 lượt chuẩn warm-up 60 s/đo 180 s. Không tự vào ma trận nếu evidence thiếu hoặc qualification thất bại: CPU mỗi worker ≥90% trong 10 giây đo liên tiếp hoặc scheduler lag p99 ≥50 ms. Mỗi baseline cũng được kiểm tra gate trước lượt kế. Gate đọc cả quality summary, final report và monitor summary: execution phải `DONE`, evidence/monitor đầy đủ và generator qualified; không chỉ dựa vào coordinator quality. `FAILED` chỉ do correctness của app không tự chặn gate này. Timeout/delivery miss của app không bị đổi thành lỗi generator.

Ví dụ CLI v2 trên host Linux có PostgreSQL riêng (bootstrap đặt các biến cấu hình và `LOAD_POSTGRES_PID` cho bạn):

```bash
node load/scripts/cli.js prepare --environment kaggle --run-id v2-qualification --seed 20261206
node load/scripts/cli.js run --environment kaggle --run-id v2-qualification --kind calibration
node load/scripts/cli.js verify --run-id v2-qualification
node load/scripts/cli.js report --run-id v2-qualification
node load/scripts/cli.js cleanup --run-id v2-qualification
```

Calibration mặc định hot-room-chat 100 users, warm-up 15 s/đo 30 s. Baseline yêu cầu `--scenario` và tùy chọn `--users 50` hoặc `100`; smoke dùng `--kind smoke --scenario read-api --users 3`. V2 local dùng app/generator host và DB đã prepare qua Compose; cần đúng PID postmaster host trong `LOAD_POSTGRES_PID` để monitor hoàn chỉnh. Bootstrap đọc PID thật từ `postgres/data/postmaster.pid`, không dùng PID `runuser`.

`capture-manifest.json.selectedIndices` ghi index gốc của user trong fixture theo thứ tự spawn toàn cục. Lượt chuẩn chọn `0..users-1`; smoke shared-rooms nhỏ chọn `0,10,20,...` để các peer ở cùng phòng và kiểm tra fan-out qua cả hai worker. Chia xen kẽ vị trí trong danh sách cho hai worker nhưng giữ nguyên fixture index trong marker/RNG; không đánh số lại thành `0,1,2`. Các `assignedIndices` phải rời nhau và phủ đúng danh sách đã chọn.

Trước thời điểm measurement đã lên lịch, socket disconnect/session loss ngoài ý muốn làm readiness không hợp lệ và dừng run, kể cả thông báo đến muộn nhưng timestamp xảy ra trước boundary. Sau khi bắt đầu measurement, disconnect được giữ làm kết quả và không giảm frozen peer denominator. Giữa warm-up và measurement có thêm quiesce 30 s để hoàn tất observation của warm-up; sau measurement lại có observation 30 s riêng.

`scheduler.jsonl` ghi `expectedAt` (tick dự kiến), `at` (lúc worker thực sự thức dậy) và `lagMs`. Phase và việc thuộc measurement được xác định theo `expectedAt`; stall bắt đầu trong measurement vẫn được tính dù worker thức dậy sau khi measurement kết thúc. Nhờ vậy scheduler lag không biến mất chỉ vì vượt boundary.

CLI chờ `capture-ready.json` đúng nonce khi receivers còn kết nối, chụp `database-before-shutdown.json`, lấy tối đa 5 s quiescence samples (ba mẫu quiet liên tiếp), rồi ghi `release-workers.json`. Sau khi clients đóng, CLI shutdown app, chụp `database-after-shutdown.json`, dừng monitor và reconcile. Hai snapshot chỉ chứa rows thêm sau fixture và kiểm tra fixture không đổi. Snapshot/quiescence không chứng minh commit latency hoặc app drain. App và coordinator phải thoát bình thường với exit code 0, không signal/forced kill, để execution thành công; exit code/signal vẫn được giữ nếu process đã thoát trước cleanup. Forced termination và lỗi shutdown giữ riêng trong manifest/report, không tự đổi correctness hoặc generator qualification.

V2 giữ các stream gốc dưới `workers/worker-N/`, `capture-manifest.json`, `worker-pids.json`, `phase-state.json`, `external-processes.jsonl`, `postgres-observations.jsonl`, `monitor-summary.json`, `measurement-quality.json` cùng các summary/CSV/HTML. Report đọc riêng `executionStatus`, `evidenceComplete`, `correctnessPassed`, `generatorQualified`; `baseline=true` cần đầy đủ evidence, correctness và qualification đạt. Thiếu monitor là thiếu evidence, không coi là CPU bằng 0. CPU/RSS tách app/PostgreSQL/coordinator/hai worker; cộng RSS process có thể đếm shared pages nhiều lần. Pool wait, event-loop lag, retry nội bộ, lock acquisition latency và commit-to-publish chưa đo.

`timely`, `late`, `unobserved` là ba phần rời nhau của expected. DB-persisted send vẫn vào mẫu số dù ACK timeout; peer map chốt toàn bộ worker, sender echo không tính peer. Business duplicate khác duplicate delivery. Outcome timeout/indeterminate giữ nguyên khi có ACK/DB evidence muộn; không suy ra rejected chỉ vì chưa thấy ACK/DB. Payload marker v2 vẫn đúng 128 codepoints/163 UTF-8 bytes.

Trạng thái ma trận ghi atomically vào `kaggle-matrix-status.json`; lượt chưa chạy giữ `NOT RUN`. Run ID có prefix ngẫu nhiên; mỗi lượt prepare fixture mới và cleanup sau khi giữ artifact. Không tự ghi đè trạng thái/run/cluster cũ. Muốn retry phần thiếu: tạo **workspace mới**, đặt `RUN_MATRIX=True` và `SUBSET=["hot-room-chat-100-r2", ...]`. CLI bootstrap tương đương `--matrix --subset hot-room-chat-100-r2`. Những key không chọn vẫn `NOT RUN`; ba smoke + qualification vẫn chạy. ID/fixture mới ngăn trộn evidence giữa các lần.

Chỉ kiểm thử chức năng và smoke local trước bàn giao; chưa chạy ma trận đầy đủ/Kaggle không được ghi đạt. Đầu ra giữ dưới `/kaggle/working`; người dùng tự chọn báo cáo không có secret để export. `runtime.json` và private monitor roots không publish. Nếu kernel chết, kiểm tra PID/log đúng cluster trước khi retry bằng workspace mới; không kill theo tên chung.

Chạy test v2 bằng `node --test load/tests/cli-v2.test.js` và `python -m unittest discover -s load/tests -v` trong môi trường dependency lock. Không cần thay đổi `src/` hoặc monkeypatch app runtime để thu metric bên ngoài.

## Môi trường local và CLI ma trận

Đường chạy local dùng Node.js/Python trên host và [compose.yaml](compose.yaml) chỉ để tạo PostgreSQL riêng. Container `app`, `locust` và Dockerfile của bộ tải cũ đã được bỏ. Cần Docker Compose v2, Node.js 24.23.0, Python 3.10 cùng dependency lock; smoke đã được xác minh với Python 3.10.12, Kaggle pin 3.10.19.

```bash
npm ci
DATABASE_URL='postgresql://generate:generate@127.0.0.1:55433/messenger_load' npm run db:generate
python3.10 -m venv load/.venv
load/.venv/bin/python -m pip install -r load/requirements.lock
load/.venv/bin/python -m pip check

export LOAD_DATABASE_URL='postgresql://messenger_load:<load-password>@127.0.0.1:55433/messenger_load'
export LOAD_UPLOAD_ROOT="$PWD/artifacts/load-uploads"
export LOAD_ARTIFACT_ROOT="$PWD/artifacts/load"
export LOAD_PYTHON="$PWD/load/.venv/bin/python"

npm run load:prepare -- --environment local --run-id local-smoke --seed 20261206
# Sau khi DB khởi động: đặt LOAD_POSTGRES_PID thành PID postmaster THẬT nhìn thấy từ host.
# Không dùng PID bên trong container/VM nếu process sampler trên host không nhìn thấy nó.
export LOAD_POSTGRES_PID='<actual-postmaster-pid>'
npm run load:run -- --environment local --run-id local-smoke --kind smoke --scenario hot-room-chat
npm run load:verify -- --run-id local-smoke
npm run load:report -- --run-id local-smoke
npm run load:cleanup -- --run-id local-smoke
```

Thay password và PID mẫu trước khi chạy, percent-encode ký tự đặc biệt trong URL. Mỗi run ID chỉ dùng một lần. CLI yêu cầu database tên kết thúc `_load` cùng các root tuyệt đối riêng, không dùng `.env` development làm dự phòng. [localdbinit.sh](localdbinit.sh) tạo role app `NOSUPERUSER NOCREATEDB NOCREATEROLE`; không dùng `messenger_load_admin` hoặc tên role bắt đầu `pg_`. Không có PID postmaster hợp lệ/quan sát được thì evidence không đầy đủ, không được coi là CPU bằng 0. Với Docker Desktop/VM không quan sát được process PostgreSQL, ưu tiên Kaggle notebook.

`npm run load:matrix` chỉ tự động hóa đường chạy native `--environment kaggle` với cluster tồn tại xuyên các lượt và `LOAD_POSTGRES_PID` đúng; không hỗ trợ tự động ma trận `--environment local` do mỗi run Compose tạo postmaster mới. Trong môi trường native đã cấu hình, lệnh dưới chạy ba smoke và calibration trước 18 baseline:

```bash
npm run load:matrix -- --environment kaggle --matrix-id baseline-v2 --seed 20261206
# Chỉ preflight: ba smoke + calibration, không chạy 18 baseline.
npm run load:matrix -- --environment kaggle --matrix-id preflight-v2 --seed 20261206 --smoke
```

Ưu tiên notebook để tự quản lý toolchain, PostgreSQL, PID và retry subset. Cờ `--smoke` ở CLI ma trận chỉ chọn preflight; từng run vẫn dùng `--kind smoke`. Không chạy ma trận tự động khi generator chưa đủ điều kiện.
