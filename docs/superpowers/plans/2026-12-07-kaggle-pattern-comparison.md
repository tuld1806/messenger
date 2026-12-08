# Kaggle Short Baseline/Combined Comparison — Implementation Plan

Ngày cập nhật: 08/12/2026. Ứng dụng baseline/combined đã có mã và phần mở rộng đã được kiểm thử native; xem [VALIDATION](../../../extensions/cloud/VALIDATION.md). Bootstrap tái tạo môi trường, bộ tải so sánh và notebook trong kế hoạch này chưa triển khai; chưa chạy tải mới. Lượt cập nhật này bổ sung yêu cầu bàn giao một repo, không tạo notebook hoặc công cụ chạy.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** So sánh baseline (B) với bản kết hợp Rate Limiting + Valet (RV) bằng đúng bốn lượt của một kịch bản chat/upload/spam, ngân sách mục tiêu 15–20 phút sau khi cài môi trường.

**Architecture:** Một repo `tuld1806/messenger` chứa ứng dụng, bootstrap native dùng chung, profile comparison-v1 và notebook. Notebook ghim commit, gọi bootstrap rồi hai worker ghi evidence theo cohort/phase, quản lý file workflow và kiểm chất lượng ngay trong từng lượt. Notebook mới chạy B → RV → RV → B, dùng precheck nhỏ trong setup, không gọi ma trận/preflight hot-room của notebook cũ.

**Tech Stack:** Node.js 24.23.0; Python Kaggle 3.10.19; PostgreSQL 16; Locust/gevent/psutil/requests pin từ lock v2 trong lịch sử Git vào lock mới; Redis/MinIO pin version/checksum trước đo.

**Spec:** [Thiết kế và kịch bản đã chốt](../specs/2026-12-07-rate-limiting-valet-kaggle-design.md), mục 4–5 và 8–10. Phần app theo [Rate plan](2026-12-07-rate-limiting.md) và [Valet plan](2026-12-07-valet-key.md).

## Global Constraints

- Công cụ đo mới nằm trong `load/comparison/`, tham khảo v2 trong lịch sử Git; không tự khôi phục bộ tải đã xóa.
- Phép đối chiếu chính thức chỉ nhận `baseline` và `combined`, một profile `chat-upload-spam-short`, bốn lượt B → RV → RV → B.
- Node.js 24.23.0; PostgreSQL major 16; Python Kaggle 3.10.19. Phiên bản npm gốc giữ theo lockfile.
- Giữ `poolMax = 10`, mức cô lập/khóa phòng và cách phân quyền baseline.
- Mỗi lượt dùng fixture và namespace tài nguyên riêng; chỉ cleanup dữ liệu do lượt đó sở hữu.
- Artifact công khai không chứa session, mật khẩu, Authorization, URL ký sẵn đầy đủ hoặc form credentials.
- Giữ gate CPU mỗi worker >=90% trong 10s liên tiếp, scheduler lag p99 >=50ms; kiểm cả stress phase.
- Execution/evidence/correctness/generator/workload validity và kết quả hiệu năng là các kết quả riêng.
- Không phụ thuộc binary, credential, database hoặc service đã tạo sẵn trong `/tmp` của máy phát triển. Bootstrap tạo mới mọi tài nguyên trong runtime root tường minh, pin nguồn tải/checksum và không cần Docker/systemd.
- Một file notebook bàn giao được cấu hình sẵn repo/commit chứa ứng dụng cùng bộ tải; người dùng bật Internet rồi Run All. Công cụ/runtime được tải/tạo từ repo và artifact có phiên bản, không cần repo thứ hai. Repo private cần cấu hình secret cấp quyền đọc riêng.

## Task K0: Bootstrap tái tạo môi trường và phát hành từ một repo

Đây là prerequisite mới trước khi nghiệm thu K1–K5; chưa có installer hoặc lệnh lifecycle tương ứng. Xem [yêu cầu bàn giao local/Kaggle](../../BAN_GIAO_LOCAL_KAGGLE.md). Môi trường native dùng kiểm thử ứng dụng trước đây không thay thế nghiệm thu từ clone sạch.

**Files dự kiến:** Create `tools/native/bootstrap.py`, `tools/native/versions.json`, `tools/native/README.md`, `tools/native/tests/test_bootstrap.py`. `load/comparison/bootstrap.py` ở K5 chỉ là adapter Kaggle gọi bootstrap dùng chung, không sao chép installer. Update `extensions/cloud/runtime-versions.json`, `extensions/cloud/scripts/run-unit.js`, `extensions/cloud/tests/packaging.test.js` và tài liệu để metadata/test lane khớp nguồn artifact đã chọn; không thay mã baseline.

**Interfaces:** Bootstrap nhận runtime root và mode demo/test/load tường minh; chuẩn bị toolchain, private config, database/root/scope riêng, trả manifest cùng thông tin service do nó sở hữu. Runtime root local là thư mục bền vững do người dùng chọn; Kaggle dùng thư mục workspace của phiên notebook. Thao tác dừng/cleanup kiểm ownership, không kill process theo tên chung hoặc xóa database/bucket dùng chung. Cấu hình riêng và PID/credential không nằm trong artifact công khai.

- [ ] Viết test cho clone/runtime root sạch; thiếu binary/config không được âm thầm dùng `/tmp/messenger-*`, PATH hoặc service cũ. Cache nếu có chỉ được tái sử dụng sau kiểm version/checksum/ownership. Kiểm OS/architecture, quyền cài, port, Internet và dung lượng ở filesystem thực dùng trước tải/cài; thiếu điều kiện thì dừng có lý do.
- [ ] Ghim URL/version/SHA-256 và provenance cho Node, PostgreSQL, Redis, MinIO, cùng hai npm lockfile và Python lock. Xử lý nguồn phân phối MinIO trước khi viết notebook nghiệm thu: nếu official binary không tải được, chuẩn bị artifact build từ source đã ghim, có license/provenance/checksum, có thể đặt GitHub Releases của chính repo. Không giả định binary native của phiên phát triển đã có trên máy khác; không mặc định build MinIO nặng mỗi lần đo hoặc đổi storage giữa hai variant.
- [ ] Thực hiện bootstrap native tạo env riêng, credential ngẫu nhiên, migrate baseline/extension và seed demo khi mode cho phép. Demo giữ dữ liệu qua stop/start; test dùng DB `_test`, load dùng DB `_load`, mỗi run có scope/prefix/fixture mới. Service readiness là điều kiện trước migrate/precheck; app startup không tự migrate.
- [ ] Tách test lane native/Kaggle khỏi kiểm cấu hình Compose đang nằm trong `packaging.test.js`; native không yêu cầu Docker CLI/daemon, test đóng gói Docker vẫn được chạy tường minh trong môi trường phù hợp. Đối chiếu `runtime-versions.json` với artifact native và Compose thực tế; image Quay cũ không được giữ như metadata của image source-build mới.
- [ ] Nghiệm thu từ bản sao repo sạch, runtime root mới, không dùng `/tmp` cũ: chuẩn bị → migrate → precheck B/RV với text/file/SHA-256 → test native → stop/start. Lỗi setup không được đưa vào mẫu đo hoặc báo thành kết quả benchmark thành công. Ghi thời gian bootstrap/cài riêng, ngoài ngân sách 17–20 phút đối chiếu.
- [ ] Chuẩn bị commit/release trên **một repo** chứa source, bootstrap, lock/checksum, bộ tải và notebook nguồn. Sau khi có commit SHA đã push, xuất notebook bàn giao được điền SHA40 app/harness đó, kiểm checkout; có thể phân phối qua GitHub Releases của cùng repo. Không yêu cầu notebook nguồn tự chứa SHA của chính commit tạo ra nó. Người nhận bản notebook bàn giao không phải sửa code trước Run All; không cần repo phụ. Chỉ công bố khả năng chạy Kaggle sau khi nghiệm thu phiên Kaggle mới; trước đó giữ NOT RUN.

## Điểm bắt đầu khi thư mục load đã vắng

Trong lượt rà soát 08/12, `load/` đã bị xóa bởi thay đổi khác trong workspace. Các file Create dưới đây là đầu ra triển khai tương lai; không có công cụ mới được tạo trong lượt sửa tài liệu. Đọc nguồn v2 từ commit `c9a8a9668297869941c7085e9ab54424d5b115ac` để port fixture/safety/capture cần thiết, không khôi phục toàn bộ tooling cũ. Ví dụ đọc `git show c9a8a9668297869941c7085e9ab54424d5b115ac:load/scripts/helpers.js`.

Hai suite `tests/unit/load.test.js` và `tests/unit/loadCleanup.test.js` cần migrate sang module comparison mới trước khi dùng `npm run test:unit` để nghiệm thu. Lệnh npm load cũ trỏ module đã xóa không phải đường chạy của profile này; hướng dẫn mới dùng CLI comparison tường minh.

## Task K1: Chốt một profile và chỉ hai entrypoint

**Files:** Create `load/comparison/app-variants.js`, `load/comparison/app-process.js`, `load/comparison/fixture.js`, `load/comparison/checksums.js`, `load/comparison/profiles.json`, `load/comparison/contract.md`, `load/requirements.in`, `load/requirements.lock`, `load/tests/comparison-variants.test.js`; migrate `tests/unit/load.test.js`, `tests/unit/loadCleanup.test.js` khỏi imports tới module đã xóa.

**Interfaces:** `resolveVariant(name)` chỉ nhận baseline/combined, trả `{module,exportName,features}`. `runtimeChecksums(root)` trả appCoreChecksum/extensionChecksum/harnessChecksum. `startComparisonApp(config,{variant='baseline'})` giữ IPC ready/graceful shutdown theo hợp đồng đã khảo sát, module được chọn từ allowlist. `prepareComparisonFixture(config,{seed,scope})` trả manifest/privateRuntime; `cleanupComparisonFixture(config,manifest)` kiểm quyền sở hữu DB/root/scope rồi cleanup fixture tương ứng. Contract mới có measurementVersion=3, comparisonProtocol=comparison-v1; monitor có schema v2 riêng, không đổi version artifact lịch sử.

- [ ] Viết failing tests public registry chỉ có hai variant, core/extension/harness checksum tách biệt, chuẩn bị variant nào phải chạy đúng variant đó.

```js
assert.equal(resolveVariant('baseline').module, 'src/server.js');
assert.equal(resolveVariant('combined').module, 'extensions/cloud/server.js');
for (const invalid of ['ratelimit', 'valet', '../../server']) {
  assert.throws(() => resolveVariant(invalid));
}
```

- [ ] Chạy `node --test load/tests/comparison-variants.test.js`, xác nhận fail trước triển khai.
- [ ] Thực hiện registry/checksums và ghi manifest commit/lock hashes, policy, scope, fixture/workload hashes, CPU allocation và topology. SourceChecksum cũ chưa bao phủ extension và có lẫn load nên không thay thế ba checksum mới.
- [ ] Tạo profiles.json chứa một profile dưới đây; profile hash lấy từ JSON canonical. Không đổi mức tải/deadline cho riêng phiên bản chậm hơn.

```json
{
  "id": "chat-upload-spam-short",
  "seed": 20261206,
  "variants": ["baseline", "combined"],
  "runOrder": ["baseline", "combined", "combined", "baseline"],
  "activeUsers": 50,
  "activeRooms": 5,
  "workers": 2,
  "timing": {
    "spawnRate": 5,
    "warmupSeconds": 15,
    "quiesceSeconds": 30,
    "measureSeconds": 150,
    "observationSeconds": 30
  },
  "phases": [
    {"name": "normal", "start": 0, "end": 30},
    {"name": "upload", "start": 30, "end": 60},
    {"name": "stress", "start": 60, "end": 120},
    {"name": "recovery", "start": 120, "end": 150}
  ],
  "cohorts": {
    "normal": {"users": 40, "intervalSeconds": 2, "start": 0, "end": 150},
    "uploader": {"users": 5, "intervalSeconds": 10, "start": 30, "end": 120, "offsetsSeconds": [0, 2, 4, 6, 8], "fileBytes": 5242880},
    "spammer": {"users": 5, "intervalSeconds": 0.05, "start": 60, "end": 120}
  },
  "textTransportCycle": ["http", "socket", "socket", "socket"],
  "messageTimeoutSeconds": 5,
  "uploadTimeoutSeconds": 30,
  "peerObservationSeconds": 30,
  "maxInFlightTextPerUser": 128,
  "maxInFlightCommands": 2048,
  "maxInFlightUploadsPerUser": 2,
  "policies": {
    "messageUser": {"ratePerSecond": 5, "burst": 10},
    "messageRoom": {"ratePerSecond": 80, "burst": 160},
    "uploadTicket": {"ratePerSecond": 2, "burst": 4}
  }
}
```

- [ ] Port fixture UUID/checksum/schema seed, guard DB `_load`/root tuyệt đối và cleanup ownership từ nguồn Git sang fixture.js; không import file `load/scripts/*` không còn tồn tại. Migrate hai suite unit tích hợp load sang exports mới, giữ test chặn DB/root/scope sai. Tạo requirements.in/lock mới với versions đã xác minh từ lock lịch sử; kiểm pip check và không cài unpinned trong benchmark.
- [ ] Test parser không cho profile rơi về defaults 60s/180s của v2 hoặc nhận variant ngoài allowlist. B không khởi tạo SDK/kết nối cloud. Giữ NODE_ENV=test/pool=10 ở B/RV. Chạy tests tương thích v2 và commit K1.

## Task K2: Lịch phát theo cohort và bốn phase

**Files:** Create `load/comparison/runner.py`, `load/comparison/worker.py`, `load/comparison/schedule.py`, `load/comparison/capture.py`, `load/comparison/reconcile.py`, `load/tests/test_comparison_schedule.py`, `load/tests/test_comparison_rate.py`.

**Interfaces:** `select_cohorts(runtime)` trả 50 fixture indices và room/cohort map. `build_schedule(profile,seed,cohorts,measurement_start)` trả operations `{operationId,userIndex,cohort,phase,roomId,transport,scheduledAt,content}`. `reconcile_comparison(output,snapshots)` join toàn bộ hai worker, outcome/DB/peer bằng marker; không gọi reader v2 cho stream mới.

- [ ] Test chọn fixture index `i % 10 < 5`: normal là 40 index dưới 80, uploader 80..84, spammer 90..94; 5 phòng, mỗi phòng 8/1/1. Manifest phân biệt fixtureUserCount=100 và activeUsers=50; giữ fixture 11.000 tin, không sửa verifier gốc chỉ để giảm người.
- [ ] Test số operation, phase boundaries nửa mở và paired schedule không phụ thuộc delay phản hồi:

```python
schedule = build_schedule(profile, 20261206, cohorts, 100.0)
self.assertEqual(sum(op['cohort'] == 'normal' for op in schedule), 3000)
self.assertEqual(sum(op['cohort'] == 'spammer' for op in schedule), 6000)
self.assertEqual(sum(op['cohort'] == 'uploader' for op in schedule), 45)
self.assertEqual(schedule, build_schedule(profile, 20261206, cohorts, 100.0))
```

- [ ] Chạy `python -m unittest discover -s load/tests -p 'test_comparison_*.py' -v`, xác nhận fail trước triển khai.
- [ ] Thực hiện open-loop schedule: normal offsets trong [0,2), spammer trong [0,0.05), uploader offsets 0/2/4/6/8. Global fixture index và marker không bị renumber khi chia xen kẽ hai worker. Text trộn 25% HTTP/75% Socket; uploader dùng HTTP ở cả B/RV.
- [ ] Stream scheduled/dispatches ghi dự kiến/thực phát/không phát, cohort và phase. Attempts/responses/deliveries giữ một primary outcome; ACK/DB muộn là bằng chứng bổ sung. 429 không làm worker phát nhanh hơn và không tự retry message.
- [ ] Worker lấy tReceive lúc callback vào trước validate/serialize; scheduler giữ expectedAt, phase gốc. Giữ frozen peer denominator 9 peer trong mỗi phòng; disconnect không giảm mẫu số.
- [ ] Capture HTTP body.error.code, HTTP status và Socket error.status. Reconciler phân biệt RATE_LIMITED/429, RATE_LIMIT_UNAVAILABLE/503, 4xx khác, timeout/indeterminate. 429 có marker trong DB hoặc event là correctness failure; không tính rejection latency vào accepted ACK p95.
- [ ] Test giữ outcome qua boundary, quota user gom HTTP/Socket, room quota không chủ ý chặn profile này. Giữ trần in-flight theo profile; bỏ operation, dispatch lag p99>=50ms hoặc bất kỳ lag>1s làm workloadValid=false. Không tự hạ tải hoặc mở rộng run count.
- [ ] Chạy tests và commit K2; chưa chạy benchmark chính thức trong task lập lịch.

## Task K3: Upload hai đường đi và kiểm byte tệp

**Files:** Create `load/comparison/uploads.py`, `load/comparison/files.py`, `load/comparison/snapshots.js`, `load/tests/test_comparison_uploads.py`, `load/tests/test_comparison_files.py`, `load/tests/comparison-snapshots.test.js`; update comparison worker/capture/reconcile.

**Interfaces:** `build_file_fixture(seed,size)` trả bytes/base64/sha256 chuẩn bị trước measurement. `run_upload_workflow(client,variant,operation,file_fixture)` trả stage/deadline evidence và message result. `snapshotCloudArtifacts(config,run)` join ticket/asset/message và inventory scope; không chứa signed URL/credential.

- [ ] Test B/RV cùng file 5 MiB, room/content và scheduledAt. B: HTTP messages base64; RV: issue -> storage POST -> complete -> HTTP messages refs. Một workflow chỉ tạo tối đa một tin, không retry POST khi mất ACK.

```python
fixture = build_file_fixture(20261206, 5242880)
self.assertEqual(len(fixture['bytes']), 5242880)
self.assertEqual(base64.b64decode(fixture['base64']), fixture['bytes'])
self.assertEqual(hashlib.sha256(fixture['bytes']).hexdigest(), fixture['sha256'])
```

- [ ] Chạy failing tests, rồi thực hiện workflow budget 30s từ scheduledAt, command ACK min(5s, remaining budget). Nhóm uploader chỉ bắt đầu trong [30,120); recovery dừng phát workflow mới nhưng vẫn thu completion đang chạy.
- [ ] Upload cuối scheduled ở giây118, hết budget ở148; command peer horizon muộn nhất178. Normal gửi cuối trước150 có horizon trước180. Observation 30s sau measurement là đủ theo các deadline đã chốt; không thêm 60s tail mặc định cho mọi lượt.
- [ ] Ghi workflows/upload-stages/object-checks riêng, logical body bytes từ prepared request thực phát tới app/storage. 45 workflows =225MiB raw offered/lượt; B base64 khoảng300MiB nếu đều dispatch. Báo actual dispatched/completed bytes riêng, không gọi offered bytes là goodput hoặc logical body bytes là NIC bandwidth.
- [ ] Check mỗi file đã lưu/gắn bằng download sau measurement, đúng size/SHA-256; giữ failed/unresolved của workflow không hoàn tất. Không dùng checksum client metadata thay byte download. Đọc kiểm tra không phải thời gian file-ready tại receiver.
- [ ] Snapshot gồm ordered message attachments, asset metadata và cloud tickets; phát hiện missing/corrupt object, duplicate, ACK thành công thiếu DB. Chi phí encode/hash lớn ngoài measurement để tránh nghẽn generator giả.
- [ ] Integration chức năng nhỏ B/RV với DB/Redis/MinIO test riêng; giữ core app không đổi. Chạy tests và commit K3.

## Task K4: Bốn lượt có lifecycle và quality gate

**Files:** Create `load/comparison/cli.js`, `load/comparison/sequence.js`, `load/comparison/native-services.py`, `load/tests/comparison-cli.test.js`, `load/tests/test_comparison_services.py`; create `load/comparison/process-monitor.py`, `load/comparison/database-monitor.js` và monitor tests mới; port nguyên tắc gate từ lịch sử v2, không import monitor đã bị xóa.

**Interfaces:** CLI comparison prepare/run/verify/report/cleanup nhận profile/variant/run-id tường minh. `runSequence(config)` tạo index đúng bốn dòng B/RV/RV/B, pair1=(1,2), pair2=(4,3); từng dòng NOT RUN trước chạy. Monitor nhận optional extraRoots Redis/MinIO/GC. Capture barrier giữ receivers tới horizon cuối, snapshot, release, shutdown và reconcile.

- [ ] Failing test thứ tự và số lượt chính xác, fresh namespace/fixture từng lượt, không ghi đè run ID, thiếu component metric là incomplete. Một lỗi gate giữ dòng sau NOT RUN, không tự chạy bù hoặc gọi matrix cũ.
- [ ] Thực hiện lifecycle với fixture.js đã port ở K1; version3 có manifest/report/verify riêng, không gọi module verify/report v2 đã bị xóa. Migrates schema extension khi RV; B không bật Redis/MinIO. `native-services.py` dùng service lifecycle/manifest của K0: PID/port/data-dir riêng, pin binary/checksum, không cần Docker/systemd và không kill theo tên chung.
- [ ] Precheck nhỏ nằm trong setup lượt đầu mỗi phiên bản: health/auth, một text, một file và xác minh byte. Ghi setup markers/evidence, hoàn tất trước warm-up, không tính vào measurement hoặc thêm một lượt đo. Các lượt sau kiểm readiness/health; warm-up text 15s rồi quiesce30s.
- [ ] Không gọi KaggleLoad.run() hoặc require_qualification() của notebook cũ vốn bắt buộc ba smoke và hot-room100 calibration. Gate comparison riêng giữ cùng nguyên tắc: execution/evidence, CPU worker>=90%/10s, scheduler lag p99>=50ms, workload schedule validity; kiểm toàn measurement và stress phase. Không sửa/bỏ gate v2.
- [ ] Monitor app/Postgres/two workers/coordinator và Redis/MinIO/GC khi có, tránh overlap process trees. Báo CPU/RSS app và tổng hệ thống; shared RSS không phải tổng bộ nhớ vật lý duy nhất, một lõi CPU=100%.
- [ ] Kiểm graceful shutdown, forced termination và exit status/signal riêng; snapshot bổ sung DB/tệp trước cleanup scope. Tài liệu cũ ghi test SIGTERM timeout tại load/tests/cli-v2.test.js:110: reproduce có deadline và xác định nguyên nhân trước khi nghiệm thu lifecycle, không skip để coi là đạt.
- [ ] Chạy Node/Python tests và functional precheck B/RV bằng tài nguyên test; commit K4. Không tự chạy bốn lượt Kaggle trong task phát triển tooling.

## Task K5: Notebook ngắn và ba biểu đồ báo cáo

**Files:** Create `load/kaggle/messenger_patterns_comparison.ipynb`, `load/comparison/bootstrap.py`, `load/comparison/report.js`, `load/comparison/compare.js`, `load/tests/comparison-report.test.js`, `load/docs/pattern-comparison.md`; create `load/README.md` cho đường chạy mới; notebook v2 cũ tiếp tục là nguồn tham khảo Git.

**Interfaces:** Notebook bàn giao cấu hình sẵn URL repo `https://github.com/tuld1806/messenger` và commit app/harness SHA40 ký tự đã phát hành, tạo workspace mới và dùng seed đã chốt. `bootstrap.py` gọi K0; index có profile/hash, 4 run IDs/order, precheck/quality status, elapsed/overhead. `compare(runs)` chỉ ghép cùng core checksum/protocol/profile/fixture/toolchain/topology/policy, B/RV flags là khác biệt có chủ đích. `summarizeRate(attempts)` không cộng429 vào accepted. Notebook hiển thị kết quả và liên kết tải ZIP gồm report, biểu đồ, dữ liệu thô, manifest môi trường và trạng thái kiểm tra đã loại secret.

- [ ] Failing tests comparator từ chối artifact lịch sử v1/v2 ghép với comparison-v1, profile/size/deadline/checksum khác, index sai thứ tự hoặc thiếu run; missing metric không thành0.

```js
assert.throws(() => compare([historicalV1Run, combined1, combined2, baseline2]), /protocol/);
assert.throws(() => compare([baseline1, combined1, {...combined2, workloadChecksum: 'different'}, baseline2]), /workload/);
assert.equal(summarizeRate([{outcome: 'rejected', errorCode: 'RATE_LIMITED'}]).accepted, 0);
```

baseline1/combined1/combined2/baseline2 là fixtures đầy đủ theo bốn dòng của sequence, chỉ đổi đúng trường đang kiểm; validation error phải nêu protocol/workload tương ứng thay vì pass do thiếu run.

- [ ] Thực hiện notebook chỉ một profile, mặc định precheck rồi đúng bốn lượt; không có RUN_MATRIX, sweep sizes/user-count, third repetition hoặc variant riêng. Không dùng các default60/180s hoặc calibration100users của v2 cho đường chạy ngắn.
- [ ] Người nhận chỉ tải một `.ipynb` lên Kaggle, bật Internet và Run All với repo/artifact đọc được bằng cấu hình bàn giao. Kiểm cell clone đúng commit → K0/bootstrap → migrate/precheck → sequence → verify/report/ZIP; notebook không đọc binary/config từ `/tmp` có sẵn. Phiên mới tự chuẩn bị lại, không yêu cầu thêm file env/dataset thủ công hoặc repo thứ hai.
- [ ] Ghi time budget trong report: spawn10 + warmup15 + quiesce30 + measurement150 + observation30 =235s/lượt; 4lượt=940s=15m40. Thêm overhead fixture/app/precheck/snapshot/hash/shutdown/cleanup, dự kiến17–20min khi đã cài toolchain. Ghi elapsed thực, không gọi235s là tổng wall time hoặc âm thầm cắt deadline để đủ20min.
- [ ] Tạo đúng ba biểu đồ chính: normal accepted ACK p95/peer timely% qua4phase; actual upload body bytes tới Node so storage; spam accepted/429/timeout/unresolved/lỗi khác. Bảng phụ: file stage/workflow, size/hash, CPU/RSS app và tổng, receive-time backlog/recovery.
- [ ] Giữ số mẫu, unsuccessful/unresolved và delivery denominator kèm latency có điều kiện. Hiển thị riêng cả bốn run, delta từng cặp; median/range nếu có chỉ mô tả hai repetitions. Không lấy trung bình p95 làm p95 gộp, không suy giới hạn công suất hoặc tách contribution hai pattern.
- [ ] Nếu baseline không chậm hơn, report vẫn giữ kết quả đó; khả năng chặn spam/offload byte phải dựa evidence thật. Không hứa mức giảm CPU/latency hoặc bandwidth90%. Tổng hệ thống gồm thêm Redis/MinIO nên có thể dịch chuyển tài nguyên.
- [ ] Parse code cells, chạy unit/integration tooling và quét ZIP để loại password/session/Authorization/URL ký sẵn/form credentials trước bàn giao. Nghiệm thu Run All từ phiên Kaggle sạch, ghi phiên bản/checksum/topology, bootstrap elapsed và benchmark elapsed riêng. Notebook/công cụ mới chưa chạy Kaggle phải ghi NOT RUN; execution không đủ/quality fail vẫn giữ artifact và không tự chạy bù. Commit K5 sau review.

## Lệnh kiểm tra khi đã triển khai bộ tải

```bash
python -m unittest discover -s load/tests -p 'test_*.py' -v
node --test load/tests/*.test.js
node node_modules/jest/bin/jest.js --runInBand tests/unit/load.test.js tests/unit/loadCleanup.test.js
```

Dùng virtualenv dependency lock, Node24.23.0 và LOAD_MONITOR_TEST_PYTHON đúng Python có dependency để không skip monitor. Đây là các bước kiểm chứng cho triển khai sau; lượt cập nhật tài liệu08/12 không chạy lại app tests hoặc benchmark.

## Nghiệm thu phần đo

Chỉ B/RV, một profile, phases30/30/60/30,50activeusers/5rooms,4runs đúng thứ tự. Cùng lịch logical operations/byte/seed và fixture mới; đủ quality evidence, size/hash, ba biểu đồ và bảng per-run. Có runtime/overhead thực và giới hạn colocated/two repetitions. Tài liệu này thay kế hoạch ma trận dài trước đó; không tự mở rộng workload khi chưa có yêu cầu mới.

Để bàn giao, K0 phải đạt trên clone sạch và notebook phải đạt Run All trong phiên Kaggle mới bằng một file đã cấu hình repo/commit, trả ZIP không chứa secret. Cài môi trường nằm ngoài mục tiêu 17–20 phút của bốn lượt. Trạng thái hiện tại: ứng dụng có kiểm thử native; K0–K5, clone-sạch bootstrap và thực thi Kaggle **chưa hoàn thành/NOT RUN**.
