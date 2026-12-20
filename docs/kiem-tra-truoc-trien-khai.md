# JUEE POS · Kiểm tra trước triển khai

## Kết luận ngày 20/12/2026

Các luồng bán hàng đã qua thử nghiệm với MongoDB tạm. Chưa đủ cơ sở công bố Render phục vụ ổn định 1.000 người cùng lúc. Cần kiểm tra thêm khi nhiều máy mở kết nối cùng một lúc và khi nhiều khách dùng chung một mạng.

### Tài khoản quầy

1. Chủ doanh nghiệp đăng nhập bản web. Vào **Quản lý doanh nghiệp → Nhân viên và quản lý → Hồ sơ nhân viên**. Thêm nhân viên hoặc sửa hồ sơ nhân viên chưa gắn tài khoản quản lý.
2. Chọn chi nhánh làm việc. Bật **Cho phép đăng nhập tại quầy**. Nhập tên đăng nhập riêng, chọn một chi nhánh, nhập và xác nhận mật khẩu từ 12 ký tự. Tên cần 3–40 ký tự, bắt đầu bằng chữ cái không dấu, có thể thêm số, dấu chấm, gạch dưới hoặc gạch ngang. Tên đăng nhập dùng chung phạm vi toàn hệ thống và không phân biệt chữ hoa, chữ thường.
3. Nhân viên dùng tên này và mật khẩu trên trang đăng nhập thông thường. Quầy hiển thị chức năng phục vụ và thu ngân của chi nhánh. Mọi tài khoản loại này dùng quyền tại quầy, kể cả khi chức danh trong hồ sơ khác thu ngân. Hệ thống chặn chuyển sang quản lý, xem kho, nhân sự, báo cáo doanh nghiệp, sao lưu và vào chi nhánh khác.
4. Sửa hồ sơ để đổi mật khẩu, đổi chi nhánh hoặc bỏ chọn để thu hồi. Đổi thông tin đăng nhập, ngừng hoạt động, thu hồi hoặc xóa hồ sơ sẽ ngắt các phiên web. Nếu ngừng hoạt động rồi cho làm lại, nhân viên phải đăng nhập lại. Muốn chuyển sang quản lý, thu hồi tài khoản quầy và lưu trước.
5. Với bản cài dựng từ mã nguồn này, chủ cần tải dữ liệu web có hồ sơ nhân viên vào máy trước. Mỗi lần đăng nhập mới cần Internet. Mật khẩu nhân viên không được đưa vào dữ liệu tải về. Phiên đang mở trên máy offline sử dụng dữ liệu và thời hạn phiên cục bộ. Khi thu hồi quyền trên web cần đăng xuất cả thiết bị đang hoạt động ngoại tuyến.

### Kết quả trên máy thử

- Dựng thành công website, web app, API và quản trị nội bộ. Các lệnh gồm `npm ci`, `npm --prefix admin ci`, `npm run build:site`, `npm run build`. Trên Mac có thể chọn cổng riêng cho API, đặt `API_ORIGIN` trước khi dựng web.
- `npm test` đạt 74/74. `npm run test:local` đạt 10/10, bao gồm bán lẻ, thanh toán tại bàn và mang về, tồn kho, lịch phòng, vé, xác minh OTP với dịch vụ mô phỏng, phân quyền quầy, quản trị, sao lưu và đồng bộ sau mất mạng. Kiểm tra cả tình huống một đơn bị kẹt vì xung đột kho trong khi đơn hợp lệ khác vẫn đồng bộ.
- `npm audit` ở thư mục gốc và thư mục admin báo 0 lỗ hổng đã biết trong các gói được kiểm tra tại thời điểm chạy.
- Chrome thử tạo tài khoản quầy từ hồ sơ, đăng nhập, nhập mã vạch, thanh toán, mở đường dẫn quản lý bằng tài khoản nhân viên, tìm món, đặt đơn mang về và gọi món QR đến bếp. Vị trí QR được mô phỏng. Cụm nhập mã và quét camera chỉ hiện ở màn hình bán sản phẩm, được ẩn trên màn hình gọi món tại bàn và mang về.
- Kiểm tra cấu trúc tệp APK Android 0.3.7, ZIP Windows và DMG macOS 0.2.8 cùng phản hồi từ liên kết tải. Các bản đã phát hành cần được dựng lại để nhận thay đổi trong mã nguồn mới.
- Bản sao MongoDB đã được khôi phục thử vào cơ sở dữ liệu trống. Tệp hỏng và khóa sai bị từ chối. Kiểm tra việc lên lịch không tạo trùng. Phần ghi và kiểm tra khóa chống xóa được thử bằng dịch vụ mô phỏng. Cần xác nhận kho thật trước khi dựa vào bản ngoài máy. Xem [hướng dẫn sao lưu và khôi phục](./deployment.md#lịch-sao-lưu-trên-mac).

### Bố cục trên Chrome

- Dùng dữ liệu mẫu có tên doanh nghiệp, chi nhánh, bàn và tên sản phẩm dài. Kiểm tra 63 màn hình và trạng thái trong mỗi lượt chọn tiếng Việt và tiếng Anh. Phạm vi gồm trang giới thiệu, đăng nhập, chọn chi nhánh, quầy, nhà hàng, QR, đặt bàn, quản lý doanh nghiệp, khách sạn, hội viên, vé và biểu mẫu đăng nhập, khôi phục tài khoản quản trị. Các biểu mẫu quản trị dùng phản hồi mô phỏng.
- Mỗi lượt dùng 37 độ rộng từ 280 đến 1.920 px. Kiểm tra cả chiều ngang 820 × 400, các cặp 350/351, 420/421, 850/851, 930/931, 950/951, 1.100/1.101 và 1.130/1.131 px để phát hiện lỗi ngay khi đổi bố cục.
- Đo tràn chiều ngang trang, nội dung vượt khung, nhãn bị bó hẹp, chiều cao nút và tiêu đề, phần giao nhau giữa các mục đặt cạnh nhau. Cho phép bảng rộng cuộn trong khung, nhãn hỗ trợ trình đọc màn hình và ô chọn rút gọn có chủ đích. Kiểm tra riêng thao tác mở trình đơn, hồ sơ nhân viên, giỏ hàng, thanh toán và gửi món QR.
- Đây là kết quả với dữ liệu mẫu trên trình duyệt máy tính. Cần đối chiếu thêm khi phóng to chữ hệ thống, khi bàn phím ảo mở và trên các thiết bị chạy Safari, Android WebView, Windows và macOS.

### Thử tải cục bộ

Dùng `npm run test:load` với Node.js 22 và MongoDB hỗ trợ replica set. Cả hai lệnh thử tích hợp và thử tải đều khởi động một MongoDB tạm chỉ nghe trên máy thử. Đặt `MONGOD_BIN` nếu cần chỉ đường dẫn tới chương trình mongod. Lệnh thử tải dựng và chạy API ở chế độ test, tạo dữ liệu giả, không nhận địa chỉ máy chủ từ bên ngoài.

Lần đo có 100 tài khoản quầy bán lẻ, 100 chủ nhà hàng ở màn hình bếp và 800 phiên khách QR. Mỗi cửa hàng có 20 sản phẩm. Các phiên đăng nhập được tạo trước. Mỗi đợt đồng thời có 100 lượt thanh toán, 100 lượt gọi món, 100 lượt đọc bếp, 200 lượt xem thực đơn và 500 lượt xem trạng thái bàn.

| Kịch bản | Thành công | Kết quả |
| --- | ---: | --- |
| Mở 1.000 kết nối mới đồng thời | 819/1.000 | 181 kết nối bị ngắt. Lần thử trước với tài khoản chủ tại quầy có 83 lần ngắt. Kết quả dao động. |
| 1.000 yêu cầu đồng thời trên kết nối đã mở | 1.000/1.000 | 95% phản hồi trong 1.699 ms |
| Mỗi phiên gửi một yêu cầu mỗi 5 giây, lệch thời điểm trong 60 giây | 12.000/12.000 | Trung bình 200 yêu cầu/giây. 95% phản hồi trong 6 ms |
| 1.000 lượt đọc thực đơn cùng IP trong một phút | 300/1.000 | 700 lượt bị giới hạn HTTP 429 theo hạn mức dùng chung |

Đối chiếu MongoDB sau lần đo cuối ghi nhận đúng 382 thanh toán, 382 đơn bếp và 382 đơn vị hàng xuất kho. Lệnh thử tải trả mã lỗi nếu có giao dịch thất bại. Đo trên cùng một máy không phản ánh độ trễ Internet, hàng đợi của nhà cung cấp, nhiều bản sao API, tranh chấp tại một cửa hàng đông khách hay tải của 1.000 người cùng đăng nhập.

### Việc cần kiểm tra trước khi mở rộng

| Mức ưu tiên | Việc cần làm |
| --- | --- |
| Đăng ký | Khi đọc cấu hình công khai của Render và Netlify, OTP là bắt buộc nhưng danh sách kênh gửi trống. Kiểm tra khóa nhận diện tài khoản, cấu hình và mẫu eSMS đã duyệt. Thử nhận mã thật trước khi mở đăng ký mới. Đăng nhập Google và Zalo cũng đang tắt. Xem [cấu hình OTP](./deployment.md#otp-đăng-ký-bằng-zalo-hoặc-sms). |
| Phục hồi | Giữ bản khóa giải mã độc lập với máy. Cấu hình kho riêng và diễn tập khôi phục từ kho đó. Quy trình quên mật khẩu người dùng hiện cần email. Cần bổ sung quy trình xác minh riêng cho chủ chỉ có số điện thoại. |
| Mạng | Trên staging cùng cấu hình với Render, theo dõi CPU, RAM, kết nối, độ trễ MongoDB và tỷ lệ lỗi khi tăng tải dần. Kiểm tra số proxy tin cậy, IP thực tế và giới hạn cho mạng dùng chung. Giữ giới hạn riêng cho đăng nhập, OTP và thao tác ghi. Phân tán thời điểm làm mới dữ liệu, tránh toàn bộ thiết bị gửi cùng nhịp. |
| Phát hành | Khi đo, Netlify vẫn trỏ tới Android 0.3.1 và Windows/macOS 0.2.6, phản hồi chậm trong lượt kiểm tra. Đối chiếu nguồn dựng, biến môi trường và phiên bản sau lần triển khai tiếp theo. Render trỏ tới Android 0.3.7 và Windows/macOS 0.2.8. |
| Thiết bị | Thử trên điện thoại thật, máy in, đầu đọc mã, camera, vị trí và môi trường thử của nhà cung cấp thanh toán trước khi bán thật. |
