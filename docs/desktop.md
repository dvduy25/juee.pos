# JUEE POS Offline

Mỗi bản cài chạy JUEE POS và một cơ sở dữ liệu riêng trên máy. Đăng ký và đăng nhập mới cần Internet để xác thực tài khoản JUEE POS trên cloud. Với phiên đang còn hiệu lực, có thể tiếp tục bán hàng, nhập kho và xem dữ liệu đã lưu nếu máy mất mạng.

## Cài đặt

- **Windows 11 x64.** Giải nén toàn bộ `JUEE-POS-Offline-Windows-x64.zip`, rồi chạy `Cai dat JUEE POS.cmd`. Sau khi cài, mở **JUEE POS Offline** từ Start Menu. Có thể chạy trực tiếp `JUEE POS Offline.exe` trong thư mục đã giải nén.
- **macOS Apple Silicon.** Mở `JUEE-POS-Offline-macOS-arm64.dmg`, kéo **JUEE POS Offline** vào **Applications** và mở từ đó.
- Khi mở lần đầu, giữ kết nối Internet để tải MongoDB và đăng nhập hoặc đăng ký bằng tài khoản JUEE POS trên cloud. Nếu tài khoản đã tạo bằng Google hoặc Zalo, đặt mật khẩu trên website trước khi đăng nhập bản cài.
- Bản cài mở thẳng vào quầy bán hàng hoặc màn hình đăng nhập. Logo JUEE POS trong ứng dụng đưa bạn về quầy.
- Mỗi bộ dữ liệu cục bộ liên kết với một tài khoản cloud. Khi nâng cấp từ bản 0.1.0, một tài khoản cục bộ có thể được liên kết bằng tài khoản cloud có cùng số điện thoại hoặc email và cùng mật khẩu. Dữ liệu từ nhiều tài khoản cục bộ cần được chuẩn bị riêng trước khi nâng cấp.

Bản đóng gói thử chưa được ký bằng chứng chỉ phát hành Windows hay xác thực công chứng macOS. Cần ký và kiểm thử trên máy đích trước khi phát hành rộng rãi.

## Dữ liệu và sao lưu

### Đồng bộ bán hàng với web

Tải dữ liệu chi nhánh từ JUEE POS Web. Trong **Sao lưu đám mây**, nhập mật khẩu tài khoản chủ cửa hàng và chọn **Bật đồng bộ với web**. Ứng dụng giữ hàng đợi trên máy và tự thử lại khi đang mở và có mạng.

Đồng bộ hai chiều áp dụng cho hóa đơn bán lẻ thu đủ bằng một khoản tiền mặt và hóa đơn tại bàn hoặc mang về đã thu đủ bằng tiền mặt. Hóa đơn, khoản thu và phần trừ kho đi cùng nhau. Sản phẩm và chi nhánh cần có cùng mã dữ liệu từ web. Mở **Đồng bộ đơn hàng** tại quầy để xem các đơn đang chờ, đã gửi và cần kiểm tra. Sau khi cập nhật web và bản cài, chọn **Cập nhật chi nhánh đồng bộ** để liên kết các chi nhánh phục vụ tại bàn. Lượt phục vụ đang mở, ca thu ngân, hoàn tiền và các thay đổi kho độc lập được quản lý tại nơi phát sinh.

### Sao lưu và tải dữ liệu

Mở **JUEE POS** → **Mở thư mục dữ liệu** để xem nơi lưu. Thư mục mặc định trên Windows là `%APPDATA%\JUEE POS Offline\pos`, trên macOS là `~/Library/Application Support/JUEE POS Offline/pos`.

Mở **Sao lưu đám mây** từ màn hình chọn chi nhánh hoặc menu tài khoản. Nhập mật khẩu để kiểm tra bản sao, tải về, sao lưu ngay hoặc bật tự động. Tài khoản giữ bản sao mã hóa mới nhất, tối đa 64 MB. Bản sao gồm dữ liệu nghiệp vụ và ảnh lưu trong cơ sở dữ liệu. Phiên đăng nhập, mật khẩu và khóa tích hợp AI, VNPAY, thiết bị chấm công được bỏ qua.

Khi đăng nhập trên máy chưa có dữ liệu cửa hàng, JUEE POS kiểm tra bản sao của chính tài khoản đó. Nếu có bản sao, chọn **Tải dữ liệu về máy** để chuẩn bị khôi phục, hoặc **Bắt đầu mới** để tạo cửa hàng trên máy. Nếu mất kết nối khi kiểm tra, bạn có thể kiểm tra lại.

Chủ cửa hàng có thể chọn **Tải dữ liệu từ JUEE POS Web** để tạo bản dữ liệu trên máy từ cửa hàng đang hoạt động trên web, kể cả khi chưa có bản sao Offline. Bản tải chỉ gồm những cửa hàng do tài khoản đứng tên. Thay đổi thực hiện trong bản cài được lưu trên máy và có thể sao lưu đám mây.

Chọn **Tải dữ liệu về máy** và xác nhận để chuẩn bị bản sao. Thoát và mở lại JUEE POS, rồi đăng nhập trực tuyến. Ứng dụng giữ cơ sở dữ liệu cũ trên máy khi chuyển sang bản đã khôi phục.

Khi bật tự động, ứng dụng sao lưu dữ liệu mới trong lúc đang mở và tự thử lại khi có Internet. Việc bật trên máy khác thu hồi quyền sao lưu tự động của máy trước. Nếu bản sao trên cloud đã thay đổi, chọn tải bản sao đó hoặc xác nhận **Sao lưu ngay** trước khi tiếp tục. Các dịch vụ AI, VNPAY và OTP vẫn cần kết nối mạng. Link đặt trước và QR gọi món của bản cài chỉ mở được trên máy đang chạy ứng dụng.

Để sao lưu thủ công, thoát hẳn JUEE POS rồi sao chép toàn bộ thư mục `pos` vào nơi lưu an toàn. Sao lưu chứa thông tin tài khoản và dữ liệu kinh doanh. Khi phục hồi, thoát ứng dụng trước, cất bản hiện tại ở nơi riêng và chép lại thư mục `pos` đã sao lưu. Cài lại tệp ứng dụng không yêu cầu xóa thư mục dữ liệu.

## Đóng gói từ mã nguồn

Trên macOS, chạy `npm ci` rồi `npm run package:desktop`. Kết quả nằm trong `desktop/dist`. Cần Internet khi tải thư viện dựng và bản Electron chính thức. Dùng `node desktop/package.mjs mac` hoặc `node desktop/package.mjs win` để dựng riêng một hệ điều hành.
