# TÓM TẮT KẾT QUẢ KIỂM THỬ BASELINE — BÀN GIAO CHO HUY ANH (LÀM SLIDE)

> **Người tổng hợp:** Hồ Đức Toàn  
> **Đối tượng đánh giá:** Kiến trúc baseline hệ thống Messenger sau refactor (nhánh `main`, commit `981e2748a`)  
> **Báo cáo đầy đủ:** `Bao_cao_phan_tich_kiem_thu_Messenger.pdf`  
> **Bảng số liệu sẵn sàng copy vào PowerPoint:** `data/bang_so_lieu_copy_powerpoint.md`  
> **Biểu đồ độ phân giải cao (300 DPI):** thư mục `figures/`

---

## 1. Bối cảnh và môi trường kiểm thử

- **Kiến trúc được đo (baseline):** 1 tiến trình Node.js `v24.23.0` (Express 5.2.1, Prisma 7.10.1, Socket.IO 4.8.4) + 1 PostgreSQL `16.16` (`poolMax = 10`) + lưu tệp cục bộ; **chưa có** Redis/BullMQ, MinIO hay cân bằng tải.
- **Kiểm thử chức năng (nêu ngắn gọn 1 ý):** Hệ thống đã vượt qua toàn bộ **454 kiểm thử tự động** Node.js/Playwright (207 đơn vị, 241 tích hợp trên PostgreSQL thực, 6 E2E Chromium) và **24 kiểm thử đơn vị Python** cho bộ công cụ đo tải.
- **Môi trường đo tải chuẩn (Kaggle):**
  - Máy ảo Linux `6.18.55+` (x86_64), **4 vCPU**, **31,35 GiB RAM**.
  - PostgreSQL, ứng dụng Node.js (`NODE_ENV=test`) và tiến trình sinh tải **Locust `2.32.9` (1 tiến trình đơn luồng, `websocket`)** chạy chung trên một máy qua `127.0.0.1`.
  - Dữ liệu nền cố định (`seed = 20261206`): 100 tài khoản & 100 phiên sẵn có, 10 phòng công khai + 1 phòng nóng, mỗi phòng 1.000 tin nhắn lịch sử (tổng 11.000 tin nền), nội dung tin gửi 128 ký tự Unicode, khoảng nghỉ 0,5–2,0 giây.
  - Chu trình mỗi lượt: tạo DB sạch → tăng tải 5 user/s → chờ 100% client sẵn sàng → làm nóng (warm-up) 60s → tạm nghỉ & đặt lại bộ đếm → **đo chính 180s** → xả cuối (drain) 10s → hậu kiểm từng ID tin nhắn với PostgreSQL. Ngưỡng chờ quan sát (timeout) là **5 giây** (không phải SLO).

---

## 2. Ba kịch bản và các mức tải

- **Phạm vi phân tích định lượng:** **18 lượt chuẩn trên Kaggle** = 3 kịch bản × 2 mức tải (**50** và **100** người dùng đồng thời) × 3 lần lặp (`r1`, `r2`, `r3`), toàn bộ đều `DONE` và `valid = true`.
  1. **`read-api` (đọc thuần HTTP):** `/history` (50%), `/overview` (20%), `/auth/me` (10%), `/listing` (10%), `/mine` (10%).
  2. **`shared-rooms-chat` (chat phân tán 10 phòng):** 60% gửi Socket, 20% gửi HTTP, 15% đọc lịch sử HTTP, 5% tìm kiếm HTTP. Phân bố đều: 50 users = 5 người/phòng (**4 người nhận/tin**); 100 users = 10 người/phòng (**9 người nhận/tin**).
  3. **`hot-room-chat` (chat tập trung 1 phòng nóng):** Giữ nguyên tỷ lệ tác vụ, gom 100% người dùng vào 1 phòng duy nhất (**49 người nhận/tin** ở 50 users; **99 người nhận/tin** ở 100 users).
- **Dữ liệu KHÔNG dùng để so sánh hiệu năng trên slide:** 3 lượt chạy thử nhanh (smoke) trên Kaggle, 3 lượt smoke cục bộ WSL2 (3 users, đo 5s) và số liệu cũ của bản Java tham chiếu (kịch bản khác biệt).

---

## 3. Những số liệu tiêu biểu nhất (trung vị [min–max] qua 3 lần lặp, pha đo 180s)

| Kịch bản | Users | HTTP RPS (req/s) | HTTP gửi tin (tin/s) — p50/p95 | Socket gửi ok (tin/s) — chưa rõ KQ (%) | Giao tin đúng hạn ≤5s (%): HTTP / Socket | CPU tiến trình Locust TB (%)** |
| --- | ---: | ---: | --- | --- | --- | ---: |
| `read-api` | 50 | **39,33** [39,26–39,36] | — (HTTP chung p50/p95: **22 / 35 ms**) | — | — | **13,8%** |
| `read-api` | 100 | **78,78** [78,72–78,78] | — (HTTP chung p50/p95: **22 / 41 ms**) | — | — | **26,2%** |
| `shared-rooms-chat` | 50 | **15,38** [15,36–15,44] | **7,52** — 24,8 / 36,4 ms | **23,76** — 0,00% | **100,0%** / **100,0%** | **22,9%** |
| `shared-rooms-chat` | 100 | **30,16** [29,88–30,31] | **15,06** — 43,0 / 93,1 ms | **46,53** — 0,00% | **100,0%** / **100,0%** | **65,9%** |
| `hot-room-chat` | 50 | **14,17** [14,05–14,34] | **6,95** — 49,4 / 94,2 ms | **21,47** — 0,00% (ack p95: 367,8 ms) | **100,0%** / **100,0%** | **94,2%** |
| `hot-room-chat` | 100 | **9,39** [9,35–9,42] | **4,73** — 81,0 / 146,3 ms (p99: **702 ms**) | **0,42** — **97,06%** | **4,44%** / **99,52%\*** | **99,2%** |

> `*` Tại `hot-room-chat-100`, tỷ lệ `99,52%` (`99,14%–100,00%`) **chỉ tính trên 75–76 lượt gửi Socket nhận được ack thành công (2,9% tổng lượt gửi Socket)**; `97,1%` lượt quá hạn chờ nằm ngoài mẫu tính.  
> `**` CPU đo là của **riêng tiến trình Python sinh tải Locust** (`resources.csv`, giới hạn 100% của 1 lõi CPU đơn luồng), không phải CPU toàn máy Kaggle (4 vCPU) hay CPU của Node.js/PostgreSQL.

- **Chi tiết bổ sung đáng đưa lên slide:**
  - **Lỗi HTTP tổng cộng trên 18 lượt:** chỉ **3 / 101.068** yêu cầu (0,003%) — 1 ở `read-api-100-r2` và 2 ở `shared-rooms-chat-100-r3`.
  - **API đọc chậm nhất (`read-api`, 100 users):** `GET /api/chatrooms/:id/history` (50% lưu lượng, 50 tin nhắn/trang) có p50 = **25 ms**, p95 = **46 ms**, p99 = **62 ms**; các API khác p50 = **14–20 ms**.
  - **Hậu kiểm PostgreSQL tại `hot-room-chat-100` (toàn phiên = làm nóng 60s + đo 180s):** **99,83%** (`4.602/4.610`, `r1`), **98,36%** (`4.553/4.629`, `r2` có 20 lần ngắt kết nối Socket), **99,81%** (`4.609/4.618`, `r3`) tổng lượt gửi vẫn được ghi vào DB.

---

## 4. Các nhận xét chính (gạch đầu dòng dùng trực tiếp cho slide)

1. **Tải đọc và chat nhiều phòng vận hành ổn định ở 50–100 users:**
   - `read-api`: tăng gấp đôi người dùng giúp RPS tăng **+100,3%** (39,33 → 78,78 req/s) trong khi `p50` giữ phẳng ở **22 ms**, `p95` chỉ tăng nhẹ từ 35 lên 41 ms.
   - `shared-rooms-chat`: tăng gấp đôi người dùng giúp tốc độ gửi tin tăng **+95,8%–100,3%**, duy trì **100% chuyển phát đúng hạn** (0 thiếu, 0 muộn, 0 trùng), dù `p95` tăng từ 36–37 ms lên 93–121 ms.
2. **Gom tải vào một phòng nóng (50 users) làm tăng mạnh chi phí xử lý:**
   - Ở cùng mức 50 users, chuyển từ 10 phòng (4 người nhận/tin) sang 1 phòng nóng (49 người nhận/tin) vẫn đạt **100% giao tin đúng hạn** và **0 lỗi**, nhưng `p95` gửi HTTP tăng **2,6 lần** (36,4 → 94,2 ms), `p95` xác nhận Socket tăng **9,9 lần** (37,2 → 367,8 ms) và `p95` chuyển phát tăng **9,0–9,3 lần** (lên 332–352 ms).
   - Đồng thời, CPU của riêng tiến trình sinh tải Locust đã vọt từ **22,9% lên 94,2%**.
3. **Suy giảm nghiêm trọng ở `hot-room-chat-100`, nhưng không mất tin nhắn đại trà và có yếu tố nghẽn từ bộ sinh tải:**
   - **97,1%** lượt gửi Socket quá hạn chờ 5 giây (75–76 lượt thành công chỉ diễn ra trong ~8 giây đầu); chỉ **4,44%** lượt chuyển phát từ tin HTTP đến đúng hạn ≤5s (42,6% đến muộn với trung vị 9,93 giây; 53,0% vượt cửa sổ quan sát 15s).
   - Tuy nhiên, **100% `POST /messages` vẫn trả 201** (`p50` = 81 ms, `p95` = 146 ms, dù `p99` tăng vọt lên 700–872 ms), **98,4%–99,8%** tổng lượt gửi toàn phiên vẫn vào PostgreSQL, và CPU tiến trình Locust bị ghim ở **99,1%–99,5%** kể cả trong pha tạm nghỉ (`quiesce`: 96,9%) và xả cuối (`drain`: 99,6%).
   - Về kiến trúc, đường gửi tin đồng bộ hiện tại (khóa hàng phòng trong PostgreSQL + 2 truy vấn DB trong `RealtimeDispatcher.publish()` trước khi trả kết quả, `poolMax = 10`) tạo áp lực lớn hơn khi mật độ phòng cao, nhưng **chưa tách định lượng được phần lỗi của backend so với bão hòa của bộ sinh tải**.

---

## 5. Hạn chế quan trọng cần nêu minh bạch trên slide

- **Chạy đồng vị trí (co-located):** Node.js, PostgreSQL và Locust dùng chung 1 máy ảo Kaggle (4 vCPU) qua `127.0.0.1` → có tranh chấp tài nguyên cục bộ và không có độ trễ mạng thật.
- **Bộ sinh tải đơn luồng bão hòa ở phòng nóng:** Locust đã chạm 94,2% CPU ở `hot-room-chat-50` và ghim ~99,2% CPU ở `hot-room-chat-100`.
- **Thiếu đo tài nguyên riêng cho backend và CSDL:** Phiên Kaggle chưa thu thập được CPU/RAM của Node.js, PostgreSQL, trạng thái hàng chờ `poolMax = 10` và `event-loop lag`.
- **Phạm vi kịch bản giới hạn:** Chạy với `NODE_ENV=test`, chưa đo luồng đăng nhập (`bcrypt`) và tải tệp đính kèm; mới có 2 điểm tải (50 và 100 users) và chưa định nghĩa ngưỡng SLO chính thức.

---

## 6. Gợi ý 4 biểu đồ phù hợp nhất để đưa lên slide

Huy Anh nên ưu tiên **4 biểu đồ PNG (300 DPI)** sau trong thư mục `figures/`:

1. **`figures/fig1_thong_luong_theo_muc_tai.png`** — *Slide Tổng quan thông lượng:* Cho thấy ngay `read-api` và `shared-rooms-chat` mở rộng gần tuyến tính (+96%–100%), trong khi `hot-room-chat-100` suy giảm mạnh.
2. **`figures/fig3_so_sanh_nhieu_phong_va_phong_nong_50u.png`** — *Slide So sánh 10 phòng vs 1 phòng nóng (50 users):* Trực quan hóa rõ tác động của mật độ phòng khi giữ nguyên số người dùng (HTTP tăng ~2–2,6 lần, Socket/chuyển phát tăng ~6,5–9,9 lần).
3. **`figures/fig4_qua_tai_hot_room_100.png`** — *Slide Phân tích điểm nghẽn phòng nóng 100 users:* Tách bạch HTTP 100% thành công, Socket 97,1% quá hạn (tất cả 76 ack thành công dừng ở giây thứ 8), chuyển phát HTTP chỉ 4,44% đúng hạn, kèm khung chú thích hậu kiểm PostgreSQL và tỷ lệ delivery Socket.
4. **`figures/fig5_cpu_bo_sinh_tai.png`** — *Slide Đánh giá khách quan & hạn chế phép đo:* Chứng minh CPU của riêng tiến trình Locust đã đạt 94,2% (50u) và ghim ~99,2% qua cả pha tạm nghỉ/xả cuối (100u), giải thích vì sao chưa thể quy kết toàn bộ cho backend.

*(Hai biểu đồ bổ trợ nếu còn thêm slide hoặc cho vào phụ lục: `figures/fig2_do_tre_theo_muc_tai.png` cho độ trễ `read-api` & `shared-rooms-chat`, và `figures/fig6_do_tre_endpoint_read_api.png` cho chi tiết 5 API đọc.)*

---

## 7. Các chú thích BẮT BUỘC giữ nguyên để tránh diễn giải sai

Khi biên tập nội dung slide và thuyết trình, cần tuyệt đối giữ đúng các nguyên tắc sau:

| Nội dung **KHÔNG ĐƯỢC** viết/nói trên slide | Cách diễn đạt **ĐÚNG DỮ LIỆU** cần giữ |
| --- | --- |
| *"Backend Messenger chỉ chịu được tối đa 50 users / sập ở 100 users."* | Tại `hot-room-chat-100`, hệ thống kiểm thử bị suy giảm mạnh khi 100 users dồn vào 1 phòng, nhưng bộ sinh tải Locust cũng bão hòa 1 lõi CPU (~99,2%) và thiếu số đo CPU/RAM riêng của backend/DB nên **chưa thể kết luận đây là giới hạn của backend**. |
| *"Gần 100% (99,5%) tin nhắn Socket vẫn giao đúng hạn ở `hot-room-chat-100`."* | Tỷ lệ `99,14%–100%` **chỉ tính trên 75–76 lượt gửi có xác nhận thành công (2,9% tổng lượt gửi Socket)** trong ~8 giây đầu; **97,1%** lượt quá hạn chờ nằm ngoài mẫu tính này. |
| *"Quá hạn 5 giây (timeout) nghĩa là mất 97% tin nhắn."* | **Timeout ≠ mất tin nhắn:** Hậu kiểm PostgreSQL trên toàn phiên (warm-up 60s + đo 180s) xác nhận **98,36%–99,83%** tổng lượt gửi vẫn được lưu vào DB. (Không so trực tiếp con số toàn phiên này với số lượt gửi riêng pha đo 180s.) |
| *"CPU máy chủ / backend đạt 99,2%."* | Số liệu **94,2% / 99,2%** là CPU của **riêng tiến trình sinh tải Locust** (1 lõi Python/gevent), không phải CPU toàn máy Kaggle (4 vCPU) và không phải CPU của Node.js hay PostgreSQL. |
| *"p95 gộp của toàn bộ 3 lượt chạy là X ms."* | Mọi bảng/biểu đồ đều dùng **trung vị và khoảng [min–max] của các phân vị từng lượt qua 3 lần lặp**, không phải phân vị gộp toàn bộ mẫu. |
| *"Kiến trúc cải tiến (Redis/BullMQ/MinIO) sẽ tăng tốc gấp X lần."* | Báo cáo baseline **không tự đặt số liệu cho kiến trúc cải tiến**; chỉ nêu hướng cải tiến kiến trúc và đề xuất thiết lập lại bộ đo (phân tán Locust + đo tài nguyên Node/PG) để đánh giá thực nghiệm ở bước sau. |
