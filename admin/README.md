# JUEE POS Super Admin

Super Admin chạy trên máy quản trị. Giao diện ở cổng 3002 và API quản trị ở cổng 5001, đều lắng nghe trên `127.0.0.1`.

## Chạy trên máy

Đặt `MONGODB_URI` và `JWT_SECRET` trong `backend/.env` trên máy quản trị. `MONGODB_URI` trỏ tới cơ sở dữ liệu JUEE POS bạn được cấp quyền quản lý. Có thể dùng cấu hình từ `admin/.env.example` cho `admin/.env.local` nếu cần đặt lại cổng API.

Từ thư mục gốc, chạy `npm run dev:admin` để mở cả API và giao diện. Lần đầu cài thư viện cho phần quản trị bằng `npm --prefix admin ci`.

Mở [trang đăng nhập](http://127.0.0.1:3002/login). Dùng tài khoản quản trị đã được cấp quyền qua CLI và mã Authenticator.

Để chạy bản production trên máy, dựng bằng `npm run build:api` và `npm run build:admin`, rồi chạy `npm run start:admin`. Lệnh này dùng cổng API đã ghi trong bản dựng Admin.

### Quên mật khẩu

Để gửi thư khôi phục, cấu hình `SMTP_URL` và `MAIL_FROM` trong `backend/.env` trên máy quản trị. Tại trang đăng nhập, chọn **Quên mật khẩu?** và nhập email quản trị. Xác minh mã OTP sáu chữ số gửi qua email trong vòng 10 phút. Trang sẽ lần lượt mở bước xác minh Authenticator rồi đến bước đặt mật khẩu mới. Sau khi đặt lại, các phiên cũ được thu hồi. Dùng mã Authenticator ở lượt tiếp theo để đăng nhập bằng mật khẩu mới.

### Đăng nhập bằng passkey

Đăng nhập tại [Super Admin trên localhost](http://localhost:3002/login), vào **Bảo mật đăng nhập** và chọn **Thêm passkey**. Sau khi thiết bị xác minh, nhập mã Authenticator ở lượt tiếp theo để lưu passkey. Từ lần sau, chọn **Đăng nhập bằng passkey**. Trình duyệt có thể dùng Face ID trên iPhone qua mã QR hoặc Windows Hello trên thiết bị tương thích. Mục **Bảo mật đăng nhập** cho phép thu hồi passkey và các phiên đã đăng nhập bằng passkey đó.

## Vận hành

- **Tài khoản** cho phép tra cứu theo tên, email, số điện thoại hoặc mã. Mở chi tiết để xem chi nhánh, phiên còn hiệu lực và thu hồi từng phiên của khách.
- **Chi nhánh** hiển thị trạng thái đặt trước, QR, vị trí, cấu hình thanh toán và lần thu hóa đơn POS gần nhất. **Doanh nghiệp** có bộ lọc cửa hàng thật và cửa hàng mẫu.
- **Đối soát chuyển khoản** tập hợp các khoản thuê bao cần kiểm tra. Mỗi lần xác nhận đã kiểm tra có lý do, người thực hiện và thời điểm.
- **Thông báo** hiển thị nội dung đã đăng và số doanh nghiệp nhận. **Nhật ký quản trị** cho phép lọc theo ngày, đối tượng hoặc người thực hiện và xem dữ liệu thay đổi.
