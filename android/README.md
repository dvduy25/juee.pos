# JUEE POS Android

APK cho Android 8 trở lên. Sau khi cài, mở **Quầy bán hàng offline**, đăng nhập bằng tài khoản chủ cửa hàng và tải chi nhánh từ web. Lần sau ứng dụng mở quầy đã tải. Nút **Web** mở JUEE POS Web.

## Lưu đơn, đồng bộ và sao lưu

1. **Tải chi nhánh lần đầu.** Đăng nhập bằng tài khoản chủ cửa hàng khi có Internet. Danh mục, giá, mã giảm giá và tồn kho được tải về điện thoại.
2. **Bán khi mất mạng.** Khi xác nhận đã thu đủ tiền mặt, hóa đơn và phần trừ kho được lưu cùng lúc trong SQLite. Mục **Hóa đơn** hiển thị trạng thái **Chờ gửi**.
3. **Có mạng trở lại.** Ứng dụng tự gửi các đơn chờ cùng phần trừ kho đến đúng chi nhánh trong lúc đang mở hoặc khi Android chạy tác vụ nền. Đơn chuyển sang **Đã lên web** khi máy chủ xác nhận. Mất kết nối giữa chừng, hết quyền hoặc xung đột tồn kho thì đơn vẫn nằm trong hàng đợi. Xem chi tiết trong **Đồng bộ**.
4. **Đổi điện thoại.** Kiểm tra số đơn chờ trên máy cũ đã về 0, sau đó đăng nhập và tải lại chi nhánh trên máy mới. Đơn còn chờ chỉ lưu trên máy đã thu tiền.

Đồng bộ Android áp dụng cho giao dịch bán lẻ đã thu tiền mặt và dữ liệu chi nhánh. Để tạo bản sao dữ liệu doanh nghiệp, mở **Sao lưu đám mây** trên JUEE POS Offline cho Windows hoặc Mac, tải dữ liệu web nếu cần, rồi chọn **Sao lưu ngay** hoặc **Bật sao lưu tự động** và xác nhận bằng mật khẩu tài khoản.

## Đóng gói

Trên macOS, đặt `JAVA_HOME` tới JDK 21 và `ANDROID_HOME` tới Android SDK có `platforms;android-35` và `build-tools;35.0.0`. Chạy `bash android/build.sh`. APK nằm tại `android/dist/JUEE-POS-Android.apk`.

Giữ nguyên khóa ký trong thư mục `android/signing/` để các bản sau cài nâng cấp được. Kho mã nguồn bỏ qua thư mục này.
