# Hướng dẫn làm việc với Messenger

## Phạm vi

Hướng dẫn này áp dụng cho đợt refactor base trong repository Messenger. Tuân theo yêu cầu hiện hành của người dùng; các quyết định đã được người dùng thay đổi phải được cập nhật vào tài liệu liên quan, không yêu cầu xác nhận lại việc đã được cho phép.

Mã ứng dụng hiện tại và kế hoạch là hai trạng thái khác nhau. Không coi tính năng, script hoặc test mô tả trong tài liệu là đã tồn tại. `ktpm-chatroom` là nguồn tham chiếu được giữ nguyên và Git ignore trong đợt refactor. Các tài liệu cải tiến cloud ngoài `docs/refactor` chưa thuộc phạm vi triển khai base.

## Tài liệu bắt buộc đọc

1. Đọc [bảng tra cứu và quy tắc](docs/refactor/00_TU_KHOA_VA_QUY_TAC.md), đặc biệt bảng hiện hành và `RULE-001`–`RULE-015`.
2. Đọc tài liệu của giai đoạn đang thực hiện và các hợp đồng liên quan từ giai đoạn trước. Không đọc nguồn Java thay cho việc kiểm tra quyết định của dự án Node.js.
3. Khi làm việc trong thư mục có hướng dẫn riêng, đọc hướng dẫn tại đó trong phạm vi áp dụng.

## Bắt đầu và duy trì một giai đoạn

- Thực hiện [quy trình cập nhật bảng](docs/refactor/00_TU_KHOA_VA_QUY_TAC.md#quy-trinh-giai-doan) trước khi viết mã mới: đọc mục đã có, bổ sung/chốt các tên và hợp đồng cần dùng ở giai đoạn hiện tại, dẫn nguồn và xử lý mâu thuẫn.
- Dùng lại ID đã đăng ký; không tạo bảng thuật ngữ độc lập ở mỗi giai đoạn. Không khóa trước toàn bộ tên của giai đoạn tương lai. Quyết định nghiệp vụ/API đã được thống nhất vẫn phải giữ, kể cả khi chưa được đăng ký thành hàng tra cứu.
- Trong cùng giai đoạn, hợp đồng phát sinh phải được bổ sung trước khi triển khai phần đó. Khi đổi mục cũ, giữ ID, cập nhật hàng hiện hành và lịch sử cũ/mới/lý do; đồng bộ tài liệu, mã và test bị ảnh hưởng.
- Chốt tên thông thường và chi tiết nội bộ theo quy ước bằng phán đoán kỹ thuật. Chỉ hỏi người dùng khi thiếu lựa chọn ảnh hưởng phạm vi, dữ liệu hoặc hành vi chưa được quyết định; không biến việc cập nhật bảng thành bước xin duyệt mọi tên.
- Bảng quản lý domain/schema, module chính, DTO/API/event/error, constants, cấu hình và script. Tên biến cục bộ/helper private không cần đăng ký hết nếu không đổi hợp đồng.
- Chỉ đổi tiến độ khi thực sự triển khai/nghiệm thu. Viết tài liệu hoặc đăng ký thuật ngữ không đồng nghĩa đã bắt đầu hay hoàn thành tính năng.

## Khi sửa mã và bàn giao

Tuân thủ [quy tắc bắt buộc](docs/refactor/00_TU_KHOA_VA_QUY_TAC.md#quy-tac-bat-buoc): giữ stack/phạm vi; đúng phân tầng; thống nhất mapping, DTO và lỗi; kiểm session/quyền ở backend; transaction/khóa/retry đúng chính sách; publish sau commit; quản lý file và audience đúng; UI đồng bộ an toàn; test và benchmark có bằng chứng.

Tên runtime đã đăng ký không được tự thay bằng alias khác trong cùng tầng. Mapping khác tên giữa model/SQL/DTO phải được ghi rõ. UUID/token production vẫn dùng ngẫu nhiên phù hợp; dùng fixture/clock kiểm soát được cho test, không cố định token thật để tạo cảm giác tất định.

Hoàn tất công việc bằng cách đối chiếu implementation với bảng và tiêu chí nghiệm thu của giai đoạn; ghi kiểm tra đã chạy, kết quả và phần chưa kiểm chứng. Không tự tuyên bố test hoặc tải đã đạt. Không triển khai thêm giai đoạn hoặc cải tiến ngoài yêu cầu chỉ để hoàn thành bảng tra cứu.
