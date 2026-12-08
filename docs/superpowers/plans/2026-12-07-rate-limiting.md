# Rate Limiting cho bản combined — Implementation Plan

> Tiến độ triển khai 08/12/2026: phần mở rộng ứng dụng đã được thực hiện tại `extensions/cloud/` và có bằng chứng kiểm thử native. Xem [hướng dẫn chạy](../../../extensions/cloud/README.md) và [VALIDATION](../../../extensions/cloud/VALIDATION.md). Bootstrap trên máy mới, bộ tải/notebook Kaggle và bước phát hành commit còn phải thực hiện theo [K0–K5](2026-12-07-kaggle-pattern-comparison.md). Các checkbox dưới đây giữ checklist triển khai gốc, không phải bảng tiến độ đã nghiệm thu; kết quả thực tế được ghi riêng trong VALIDATION. Docker build/start hoàn chỉnh chưa được xác minh.

Ngày cập nhật: 2026-12-08. Lượt cập nhật tài liệu này bổ sung yêu cầu bàn giao một repo và khả năng tái tạo môi trường; không triển khai bootstrap/bộ tải hoặc chạy benchmark mới.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Bổ sung quota gửi tin dùng chung cho HTTP/Socket bằng Redis vào bản combined (RV), giữ nguyên file ứng dụng baseline (B).

**Architecture:** Composition root của RV kết hợp RateLimitedMessageService với luồng Valet Key. Redis Lua kiểm nguyên tử bucket user và room trước khi gọi message service. RV tạo outer app có route Valet/static trước createApp gốc và dùng createRealtime gốc; B tiếp tục dùng startServer gốc không có wrapper. Chỉ có hai variant công khai `baseline` (B) và `combined` (RV).

**Tech Stack:** Node.js 24.23.0, CommonJS, Redis single instance, node:test, PostgreSQL 16 và Socket.IO hiện hành.

**Spec:** [Thiết kế và hợp đồng đối chiếu](../specs/2026-12-07-rate-limiting-valet-kaggle-design.md), mục 4–6 và 9.

## Global Constraints

- Giữ nguyên file trong `src/`, `public/`, `prisma/`, cùng `package.json`, `package-lock.json`, `Dockerfile`, `compose.yaml` gốc.
- Code bổ sung nằm trong `extensions/cloud/`; package/lock, SQL, Dockerfile và Compose của extension nằm riêng.
- Node.js 24.23.0; PostgreSQL major 16; Python Kaggle 3.10.19. Phiên bản npm gốc giữ theo lockfile.
- Giữ `poolMax = 10`, mức cô lập/khóa phòng và cách phân quyền baseline.
- Tin thành công phải được commit trước khi phát sự kiện/ACK. Không phát trước rồi ghi DB sau.
- Artifact công khai không chứa session, mật khẩu, Authorization, URL ký sẵn đầy đủ hoặc form credentials.
- Public CLI, cấu hình và benchmark chỉ nhận `baseline`/`combined`. Test có thể tạo limiter/service riêng trong nội bộ; không yêu cầu entrypoint hoặc benchmark R-only/V-only.
- Một repo `tuld1806/messenger` chứa mã baseline, extension, bootstrap native dự kiến ở `tools/native/` và bộ tải/notebook mới. Khi phát hành phải ghim commit/checksum của source và toolchain; không dùng binary/config/Redis đã có sẵn trong `/tmp` của máy phát triển làm điều kiện chạy trên máy khác hoặc Kaggle. Xem [yêu cầu bàn giao](../../BAN_GIAO_LOCAL_KAGGLE.md).

## Hợp đồng đối chiếu ngắn đã duyệt

Một profile gồm **50 user trong 5 phòng**, mỗi phòng có 8 user thường, 1 uploader và 1 spammer. 40 user thường gửi 0,5 tin/s/user suốt 150 giây đo. 5 uploader gửi một tệp 5 MiB mỗi 10 giây, lệch nhau 0/2/4/6/8 giây và chỉ bắt đầu workflow trong `[30,120)`. 5 spammer gửi 20 tin/s/user trong `[60,120)`.

| Thời gian đo | Tải hoạt động |
| --- | --- |
| `[0,30)` | User thường |
| `[30,60)` | User thường + upload |
| `[60,120)` | User thường + upload + spam |
| `[120,150)` | User thường; quan sát phục hồi |

Policy RV: user **5 tin/s, burst 10**; phòng **80 tin/s, burst 160**, không chủ ý chặn tải của profile này; ticket **2 batch/s, burst 4**. B và RV dùng cùng seed, byte tệp, lịch phát và transport; lịch không phụ thuộc ACK/429 và không tự retry. Chạy đúng **4 lượt B → RV → RV → B**, warm-up 15 giây/lượt cùng setup/quiesce/observation cần thiết. Mục tiêu tổng 15–20 phút, dự kiến khoảng 17–20 phút khi đã cài toolchain; không có ma trận lớn hoặc benchmark pattern riêng. So sánh bảo vệ cohort thường và chi phí cả hệ thống; không quy mức cải thiện của RV cho riêng từng pattern.

## Task R1: Khóa cấu hình, package extension và hợp đồng quota

Điểm bắt đầu workspace: `load/` đã vắng ở lần rà soát 08/12. Khi chạy toàn bộ `npm run test:unit`, cần hoàn thành bước migrate hai suite load trong K1 của [kế hoạch bộ tải](2026-12-07-kaggle-pattern-comparison.md); các test limiter nội bộ vẫn độc lập. Không khôi phục module cũ chỉ để làm lệnh test qua.

**Files:** Create `extensions/cloud/package.json`, `extensions/cloud/package-lock.json`, `extensions/cloud/config.js`, `extensions/cloud/tests/config.test.js`, `extensions/cloud/README.md`.

**Interfaces:** `loadCloudConfig(env)` trả `{variant, scope, redisUrl, policies:{messageUser,messageRoom,uploadTicket}, storage?}`. Mỗi policy là `{ratePerSecond,burst}`; profile công khai giữ room policy 80/160, còn việc bỏ room bucket chỉ dùng trong test service nội bộ. Variant chỉ nhận `baseline`/`combined`; B không cần Redis/storage, RV yêu cầu Redis và storage của kế hoạch Valet. Secret không đưa vào object log công khai.

- [ ] Ghi failing tests từ chối variant lạ (gồm `ratelimit`/`valet`), rate không dương, burst không nguyên/dương, RV thiếu Redis URL. Test B không yêu cầu Redis/MinIO; phối hợp kế hoạch Valet để kiểm RV thiếu storage. Test policy mặc định user 5/10, room 80/160, ticket 2 batch/s burst 4.

```js
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {loadCloudConfig} = require('../config');
test('baseline starts without cloud service configuration', () => {
  const config = loadCloudConfig({CLOUD_VARIANT: 'baseline'});
  assert.equal(config.variant, 'baseline');
});
test('invalid quota cannot silently disable protection', () => {
  assert.throws(() => loadCloudConfig({CLOUD_VARIANT: 'combined', RATE_USER_PER_SECOND: '0'}));
});
```

- [ ] Chạy `node --test extensions/cloud/tests/config.test.js`, xác nhận fail vì module/hành vi chưa có.
- [ ] Tạo package CommonJS riêng; chạy `npm install --prefix extensions/cloud --save-exact redis`, lưu lockfile. Cài không làm thay root lockfile. Thực hiện config validation, không kết nối Redis trong parser.
- [ ] Chạy lại test; lưu policy và hướng dẫn chọn B/RV trong README. Chốt dependency version thực cài trước benchmark.
- [ ] Commit riêng các file R1 sau khi review diff và test đạt.

## Task R2: Token bucket nguyên tử trên Redis

**Files:** Create `extensions/cloud/rate/RedisTokenBucket.js`, `extensions/cloud/rate/token-bucket.lua`, `extensions/cloud/tests/rate-store.test.js`, `extensions/cloud/tests/rate-store.integration.test.js`.

**Interfaces:** `new RedisTokenBucket({client,policies})`; `consume({scope,userId,roomId,kind,cost:1}) -> Promise<{allowed:boolean,retryAfterMs:number}>`; `close()` chỉ đóng client do adapter sở hữu. `kind` nhận message/upload-ticket. Adapter đưa keys của cả user/room vào một EVAL và lấy TIME trong Redis. Lua tính token mới cho tất cả bucket trước khi quyết định trừ. TTL ít nhất đủ một chu kỳ refill cộng grace.

- [ ] Viết failing integration test bằng Redis riêng: 30 consume đồng thời, burst 10, refill 0,01/s, timeout test 5s; đúng 10 được nhận. Test user còn token nhưng room hết thì user không bị trừ; user cùng tài khoản qua hai instance adapter dùng cùng bucket; scope khác không ảnh hưởng nhau.

```js
const results = await Promise.all(Array.from({length: 30}, () =>
  quota.consume({scope, userId: 'u1', roomId: 'r1', kind: 'message', cost: 1})));
assert.equal(results.filter(result => result.allowed).length, 10);
// Fixture policy ở test này: user rate=0.01/s, burst=10; room rate=100/s, burst=100.
```

- [ ] Chạy `node --test extensions/cloud/tests/rate-store*.test.js` với Redis test mới và xác nhận fail đúng hành vi. Test integration yêu cầu `CLOUD_TEST_REDIS_URL`; thiếu URL phải hiện NOT RUN/chặn lệnh integration, không ghi thành PASS.
- [ ] Viết Lua/adapter: key namespace theo scope, refill không âm, tổng cost nguyên tử, retryAfterMs là thời gian tối đa phải chờ trong các bucket bị thiếu. Không dùng một GET rồi SET tách rời. Giới hạn input và command timeout Redis 1s.

Lua nhận KEYS là các bucket, ARGV[1] là cost, sau đó rate/burst cho từng key. Thuật toán tối thiểu:

```lua
local parts = redis.call('TIME')
local now = tonumber(parts[1]) * 1000 + tonumber(parts[2]) / 1000
local cost = tonumber(ARGV[1])
local values, wait = {}, 0
for i, key in ipairs(KEYS) do
  local rate, burst = tonumber(ARGV[2*i]), tonumber(ARGV[2*i+1])
  local previous = redis.call('HMGET', key, 'tokens', 'updated')
  local tokens, updated = tonumber(previous[1]) or burst, tonumber(previous[2]) or now
  tokens = math.min(burst, tokens + math.max(0, now-updated) * rate / 1000)
  values[i] = {tokens=tokens, rate=rate, burst=burst}
  wait = math.max(wait, (cost-tokens) / rate * 1000)
end
if wait > 0 then return {0, math.ceil(wait)} end
for i, key in ipairs(KEYS) do
  redis.call('HSET', key, 'tokens', values[i].tokens-cost, 'updated', now)
  redis.call('PEXPIRE', key, math.ceil(values[i].burst / values[i].rate * 1000) + 1000)
end
return {1, 0}
```

Adapter validate rate>0, burst>=cost>=1 trước EVAL, map `[1,0]` thành allowed=true. Server single instance cho phép user/room keys cùng thao tác; chưa hỗ trợ Redis Cluster cross-slot.

- [ ] Test Redis unavailable/timeout, refill thật, TTL và cleanup chỉ key thuộc scope test. Không suy ra pass từ mock Redis.
- [ ] Chạy lại cả unit và integration; commit riêng R2.

## Task R3: Bọc MessageService trong composition của RV

**Files:** Create `extensions/cloud/rate/RateLimitedMessageService.js`, `extensions/cloud/dependencies.js`, `extensions/cloud/server.js`, `extensions/cloud/tests/rate-service.test.js`, `extensions/cloud/tests/rate-http-socket.integration.test.js`, `extensions/cloud/tests/server.test.js`.

**Interfaces:** `new RateLimitedMessageService({delegate,authService,quota,scope})` cung cấp `send/history/search/edit/delete` tương thích. `createCloudDependencies({config,cloudConfig,database,clock,logger})` tạo dependency và `close()`. `startCloudServer({variant,env,host,logger})` trả `{app,server,io,dependencies,shutdown}`; B gọi `startServer()` gốc, RV ghép outer Express trước createApp gốc và dùng createRealtime gốc, nhận dependency Rate + Valet. Không append route sau catch-all của app cũ. Rate wrapper xác thực để lấy user ID, không lấy ID từ body/client; service gửi tin vẫn tự kiểm lại quyền khi mutate. Có thể kiểm wrapper độc lập bằng service test nội bộ trước khi Valet hoàn thành, nhưng không tạo public variant thứ ba.

- [ ] Viết failing unit test quota từ chối thì delegate không được gọi; nhận thì delegate đúng một lần, giữ nguyên DTO; history/edit/delete vẫn có đúng receiver `this`.

```js
let writes = 0;
const guarded = new RateLimitedMessageService({
  delegate: {send: async () => { writes++; }},
  authService: {authenticate: async () => ({userId: 'u1'})},
  quota: {consume: async () => ({allowed: false, retryAfterMs: 200})},
  scope: 'test-rate',
});
await assert.rejects(guarded.send('session', 'room', {content: 'hello'}),
  error => error.code === 'RATE_LIMITED' && error.status === 429);
assert.equal(writes, 0);
```

- [ ] Chạy `node --test extensions/cloud/tests/rate-service.test.js`, xác nhận fail trước triển khai.
- [ ] Thực hiện wrapper/config/dependency/server. Trả AppError gốc với 429; Redis lỗi chuyển thành RATE_LIMIT_UNAVAILABLE/503. Message giải thích thời gian chờ; không tự retry command. Export startCloudServer cho harness, chỉ đăng ký signal handlers trong CLI hoặc caller sở hữu lifecycle.

Core của method send sau khi constructor đã lưu dependency:

```js
async send(sessionId, roomId, input) {
  const context = await this.authService.authenticate(sessionId);
  let result;
  try {
    result = await this.quota.consume({scope: this.scope, userId: context.userId, roomId, kind: 'message', cost: 1});
  } catch {
    throw new AppError('RATE_LIMIT_UNAVAILABLE', 'Tạm thời không thể gửi tin. Hãy thử lại.', 503);
  }
  if (!result.allowed) {
    throw new AppError('RATE_LIMITED', `Bạn gửi quá nhanh. Thử lại sau ${Math.ceil(result.retryAfterMs / 1000)} giây.`, 429);
  }
  return this.delegate.send(sessionId, roomId, input);
}
```

Import AppError từ core. Validate roomId/input cơ bản trước quota bằng validator gốc, nhưng quyền và trạng thái phòng vẫn được service kiểm lại trong transaction.

- [ ] Integration với PostgreSQL/Redis thật và Socket client: cùng user dùng hai session, xen kẽ HTTP và Socket; một hạn mức chung. Room quota dùng chung nhiều user; kiểm tình huống room quota cạn bằng fixture test riêng, không đổi room policy của profile benchmark. Xác minh các lượt 429 không có marker trong DB và không phát MESSAGE_CREATED. Test có thể lắp limiter trực tiếp trong nội bộ, không mở public CLI R-only.
- [ ] Test session hết hạn, user muted/kicked trong khi chờ, Redis chết và shutdown đóng hết Redis/timer/HTTP/socket. Endpoint thường vẫn giữ envelope gốc.
- [ ] Chạy `node --test extensions/cloud/tests/config.test.js extensions/cloud/tests/rate-service.test.js extensions/cloud/tests/server.test.js` rồi integration. Chạy `npm run test:unit` và integration/e2e với DB `_test` riêng, không dùng DB development/load.
- [ ] Commit R3 sau review; limiter đạt kiểm tra service nội bộ, B vẫn khởi động không cần cloud service. RV chỉ được coi là chạy hoàn chỉnh sau khi tích hợp và kiểm tra luồng Valet.

## Task R4: Đóng gói B/RV và bàn giao cho Valet/bộ tải

**Files:** Create `extensions/cloud/Dockerfile`, `extensions/cloud/compose.yaml`, `extensions/cloud/.env.example`, `extensions/cloud/tests/packaging.test.js`; update `extensions/cloud/README.md`.

**Interfaces:** Compose standalone của extension chạy app, PostgreSQL 16 và Redis; phối hợp kế hoạch Valet để bổ sung MinIO cho RV. `CLOUD_VARIANT` chỉ chọn `baseline`/`combined`, `CLOUD_SCOPE` tách namespace. B không cần cloud service; RV có đủ Rate + Valet, không cung cấp cấu hình chạy pattern riêng. Không expose Redis public; test/demo ports bind loopback. Dockerfile bổ sung copy extension và cài package riêng.

- [ ] Test cấu hình không có credential fallback thật, image/runtime dùng Node 24.23.0, B không health-depend Redis. Kiểm `docker compose -f extensions/cloud/compose.yaml config --quiet`.
- [ ] Thực hiện image/Compose và hướng dẫn chạy `node extensions/cloud/server.js` hoặc Compose riêng. Dùng secret được cung cấp qua env; `.env.example` chỉ chứa hướng dẫn đặt biến.
- [ ] Smoke B/RV sau khi tích hợp Valet: thao tác dưới hạn mức thành công; burst ở RV có 429; B cùng fixture không bị wrapper chặn; RV upload trực tiếp thành công. Trước đó dùng test service nội bộ để kiểm limiter. Ghi rõ đây là smoke chức năng, không kết quả hiệu năng.
- [ ] Kiểm `git diff --exit-code c9a8a9668297869941c7085e9ab54424d5b115ac -- src public prisma package.json package-lock.json Dockerfile compose.yaml` so với mốc khi lập kế hoạch, rồi commit riêng packaging. Nếu bắt đầu từ mốc core khác, ghi SHA mới vào manifest và cập nhật lệnh đối chiếu trước khi triển khai.
- [ ] Hoàn thiện bàn giao tái tạo qua K0: bootstrap từ clone sạch, Redis/version/checksum/PID/namespace do runtime sở hữu, env riêng và test lane native không yêu cầu Docker Compose. Đồng bộ metadata với artifact đóng gói thực trước phát hành; chỉ kiểm `compose config` không chứng minh image đã build/chạy được.

## Nghiệm thu phần Rate

Quota nguyên tử và thống nhất HTTP/Socket/nhiều session; 429 không lưu/phát tin; failure policy đúng; nguồn core không đổi. Limiter có test service độc lập, nhưng sản phẩm chỉ bàn giao B và RV, không yêu cầu R-only/V-only. Các cổng/secret/PID thật của test được ghi trong private runtime, không copy vào báo cáo. Đối chiếu Kaggle chỉ có profile 150 giây và 4 lượt B → RV → RV → B đã chốt; giữ riêng accepted/429/timeout, chất lượng cohort thường và chi phí tài nguyên toàn hệ thống. Chưa có số đo thực thì không tuyên bố RV đã cải thiện hiệu năng.

Bằng chứng native của Rate không thay thế nghiệm thu bootstrap trên máy mới hoặc phép so sánh Kaggle. Notebook tương lai phải tự dựng môi trường từ một repo/commit, xuất ZIP đã loại secret và giữ NOT RUN cho các bước chưa thực thi. Ngân sách khoảng 17–20 phút loại thời gian tải/cài môi trường.
