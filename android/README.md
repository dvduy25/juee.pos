# JUEE POS Android

## Bản đầy đủ cho Android ARM64

Bản 0.3.6 dùng giao diện và phông chữ của JUEE POS Web theo kích thước màn hình điện thoại. Phông chữ được đóng gói để dùng khi mất mạng. Chọn **Doanh nghiệp** và **Chi nhánh** trong menu ba gạch. Bấm nút ghim dưới thanh điều hướng để lưu tối đa ba lối tắt cho chi nhánh. Đăng nhập lần đầu khi có Internet. Nếu cửa hàng đã có dữ liệu trên web, chọn **Tải dữ liệu từ JUEE POS Web** trong **Sao lưu đám mây**. Khi phiên còn hiệu lực, quầy bán lẻ, kho, nhà hàng, hội viên, lễ tân, bán vé và chấm công dùng dữ liệu lưu trên điện thoại. OTP, AI và VNPAY cần Internet. Khách dùng điện thoại riêng có thể gọi món QR hoặc đặt trước qua liên kết trên JUEE POS Web.

Trong **Sao lưu đám mây**, dùng **Sao lưu ngay** hoặc **Bật sao lưu tự động** để lưu dữ liệu doanh nghiệp. Bản web tương ứng hỗ trợ đồng bộ hóa đơn tiền mặt tại quầy, tại bàn hoặc mang về và phần trừ kho của chi nhánh đã liên kết. Quầy hiển thị số đơn chờ và tự gửi khi ứng dụng đang mở và có mạng.

Khi nâng cấp từ APK 0.2.1, ứng dụng kiểm tra đơn chờ trong quầy cũ trước khi mở bản đầy đủ. Hãy gửi hết các đơn đó, sau đó đăng nhập và tải dữ liệu chi nhánh trong bản mới.

Để đóng gói, dùng dự án có bản dựng backend và frontend với `NEXT_PUBLIC_JUEE_LOCAL_DESKTOP=true`. Chạy `node android/pack-runtime.mjs <bản dựng dự án> <bộ engine ARM64> <thư viện Node Android> <thư mục đầu ra>`. Bộ engine chứa `lib/arm64-v8a` và bảng liên kết thư viện tại `assets/juee-runtime-links.txt`. Thư mục thư viện Node cần `@node-rs/argon2-android-arm64` và `@img/sharp-wasm32`. Đặt `JUEE_ANDROID_FULL_BUNDLE` bằng thư mục đầu ra rồi chạy `bash android/build.sh`. Bản đầy đủ nằm tại `android/dist/JUEE-POS-Android-Full.apk`.

Bộ engine đã thử dùng Node.js 24.23.0 và QEMU user-mode 11.1.4 từ Termux, MongoDB Community 7.0.50 cho Ubuntu 22.04 ARM64 và các thư viện ARM64 từ Ubuntu 24.04.4. Giữ thông tin nguồn và giấy phép kèm theo bộ engine trong thư mục `notices/`.

## APK bán lẻ 0.2.1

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
