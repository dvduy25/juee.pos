# Triển khai JUEE POS

| Phần | Thư mục | Ví dụ địa chỉ |
|---|---|---|
| API | `backend/` | `https://api.example.com` |
| Web app | `frontend/` | `https://app.example.com` |
| Super Admin | `admin/` | `http://127.0.0.1:3002` trên máy quản trị |
| Website giới thiệu | `website/` | `https://www.example.com` |

Các tên miền trên là ví dụ. Thay bằng địa chỉ của bạn khi triển khai.

## 1. API và MongoDB

Dùng thư mục gốc làm ngữ cảnh dựng image. API dùng MongoDB replica set. Cấu hình môi trường dựa trên `backend/.env.example`, gồm `NODE_ENV=production`, `MONGODB_URI`, `JWT_SECRET` và `WEB_ORIGIN`. Đặt `WEB_ORIGIN` là tên miền của **web app**, và dùng cùng địa chỉ HTTPS cho `PUBLIC_ORDER_ORIGIN` nếu khách quét QR từ điện thoại. Cấu hình `SMTP_URL` và `MAIL_FROM` nếu dùng xác minh hoặc khôi phục qua email.

```sh
docker build -f backend/Dockerfile -t juee-api .
docker run --rm --env-file backend/.env.production juee-api node backend/dist/jobs/seed.js
docker run --rm --env-file backend/.env.production -p 5000:5000 juee-api
```

Tệp `backend/.env.production` là tệp cấu hình của máy triển khai. Dùng `BIND_HOST=0.0.0.0` và `PORT=5000` nếu đặt lại hai giá trị này. Sau khi khởi động, kiểm tra `/api/v1/health` trên tên miền API.

Production chỉ chấp nhận HTTPS với `WEB_ORIGIN` và `PUBLIC_ORDER_ORIGIN`. API kiểm tra các chỉ mục duy nhất và TTL của những collection dùng để bảo vệ tài khoản, giao dịch, mã vé và các lần gửi lại yêu cầu. Lệnh seed ở trên tạo chỉ mục. Với database đã có gói mặc định, có thể chạy `node backend/dist/jobs/indexes.js` trong container trước khi mở bản mới.

Nếu nền tảng triển khai trực tiếp từ mã nguồn, đặt thư mục làm việc ở gốc và dùng `npm ci --include=dev && npm run build:api` để dựng, `npm run start:api` để chạy.

## 2. Web app quản lý

API lưu bản sao desktop đã mã hóa trong MongoDB. Đặt `DESKTOP_BACKUP_SECRET` riêng và ổn định trước khi nhận bản sao đầu tiên, hoặc giữ ổn định `JWT_SECRET` nếu dùng giá trị mặc định. Khi tham số bảo mật này đổi, bản sao đã mã hóa bằng khóa trước đó sẽ cần khóa cũ để khôi phục.

Đặt `API_ORIGIN` tại **bước build**. Next.js dùng địa chỉ này để chuyển tiếp các yêu cầu từ `/api/v1` đến API. Với cùng một máy chạy Docker, dùng địa chỉ API mà container web app truy cập được.

Trên Netlify, trình duyệt gửi yêu cầu đọc chứng từ AI trực tiếp đến API khi `API_ORIGIN` là địa chỉ HTTPS. Đặt `WEB_ORIGIN` tại API bằng địa chỉ khách hàng chính. Cặp `https://juee-pos-web.netlify.app` và `https://juee-pos-web.onrender.com` được chấp nhận cùng nhau khi một trong hai là địa chỉ chính. Với địa chỉ khác, đặt `SECONDARY_WEB_ORIGIN` bằng tên miền web thứ hai, gồm giao thức và không có dấu gạch chéo ở cuối. Email tài khoản dùng `WEB_ORIGIN`. Google quay về địa chỉ web nơi người dùng bắt đầu đăng ký. Thêm `/api/v1/auth/google/callback` của từng địa chỉ sử dụng Google vào danh sách **Authorized redirect URIs** của OAuth Client.

### Đăng nhập bằng Zalo

Tạo và cấu hình ứng dụng Social API trong [Zalo for Developers](https://developers.zalo.me/). Trong mục **Đăng nhập** của ứng dụng, đặt callback là địa chỉ web khách hàng cùng đường dẫn `/api/v1/auth/zalo/callback`. Ví dụ trên Render dùng `https://juee-pos-web.onrender.com/api/v1/auth/zalo/callback`. Bật quyền lấy tên hồ sơ và hoàn tất các bước duyệt ứng dụng do Zalo yêu cầu. [Hướng dẫn OAuth của Zalo](https://docs.zaloplatforms.com/docs/Social/social-api/tham-khao/user-access-token-v4)

Đặt `ZALO_APP_ID` và `ZALO_APP_SECRET` tại dịch vụ **API**. Nếu callback thuộc địa chỉ web thứ hai, đặt `ZALO_WEB_ORIGIN` bằng đúng địa chỉ web đó. Giữ nguyên App ID sau khi khách đã đăng ký vì tài khoản được gắn với định danh Zalo của ứng dụng này. Nút đăng nhập hiện ở địa chỉ web có callback đã cấu hình.

Lần đầu dùng Zalo, khách điền số điện thoại, số CCCD và ngày cấp. Đăng nhập Zalo xác thực tài khoản Zalo. Đăng ký production cũng cần mã OTP để xác minh số điện thoại. Khách có thể đặt mật khẩu trong **Bảo mật tài khoản** để xác nhận khi vào chi nhánh.

### OTP đăng ký bằng Zalo hoặc SMS

Thêm `ESMS_API_KEY` và `ESMS_SECRET_KEY` vào biến môi trường của **dịch vụ API** trên Render. Có thể bật một kênh hoặc cả hai cho số điện thoại Việt Nam.

- **SMS.** Điền `ESMS_SMS_BRANDNAME` và `ESMS_SMS_OTP_TEMPLATE` theo mẫu đã được duyệt cho thương hiệu. Trong nội dung mẫu, dùng `{otp}` tại vị trí mã. [Tài liệu SMS OTP của eSMS](https://developers.esms.vn/esms-api/ham-gui-tin/tin-nhan-sms-otp-cskh)
- **Zalo.** Điền `ESMS_ZALO_OA_ID` và `ESMS_ZALO_OTP_TEMPLATE_ID` theo OA đã xác thực và mẫu tin xác minh có một biến mã. Nếu mẫu dùng tên biến khác `otp`, điền tên đó vào `ESMS_ZALO_OTP_FIELD`. [Tài liệu gửi qua Zalo của eSMS](https://developers.esms.vn/esms-api/ham-gui-tin/tin-nhan-zalo)

Trước khi triển khai, bật ít nhất một kênh đã được duyệt và kiểm tra nhận mã trên thiết bị thật. API production yêu cầu OTP cho tài khoản mới. `REGISTRATION_OTP_REQUIRED=true` dùng để bật cùng quy trình ở môi trường thử nghiệm. Mã hết hạn sau 5 phút và cho tối đa 5 lần nhập. Mỗi số có thể yêu cầu tối đa 5 mã trong một giờ, cách nhau ít nhất 60 giây.

Đặt `ACCOUNT_IDENTITY_SECRET` dài ít nhất 32 ký tự để kiểm tra trùng CCCD. Với cơ sở dữ liệu đã tạo tài khoản bằng khóa dự phòng `JWT_SECRET`, dùng giá trị **JWT_SECRET trước đây** để cấu hình `ACCOUNT_IDENTITY_SECRET` trước khi luân chuyển khóa JWT. Giá trị băm cũ sẽ tiếp tục so khớp. Chỉ đặt các giá trị này trong kho bí mật của API.

```sh
docker build -f frontend/Dockerfile \
  --build-arg API_ORIGIN=https://api.example.com -t juee-web .
docker run --rm -p 3000:3000 juee-web
```

Nếu dựng trực tiếp trên nền tảng Node.js, chọn thư mục gốc, chạy `npm ci && npm run build:web` và chạy `npm run start:web` sau khi dựng. Trang giới thiệu ở `/`, app quản lý ở `/dashboard` và bảng giá ở `/pricing`. Đường dẫn cũ `/gioi-thieu` chuyển về trang chủ.

## 3. Super Admin

Chạy API và giao diện quản trị trên máy bằng `npm run dev:admin`. Đăng nhập bằng tài khoản quản trị và mã Authenticator. [Hướng dẫn chạy Super Admin](../admin/README.md)

## 4. Website giới thiệu

Website có ngữ cảnh dựng riêng trong `website/`. Đặt `APP_ORIGIN` là địa chỉ gốc của **web app** để nút **Mở ứng dụng** dẫn đến đúng trang quản lý.

```sh
APP_ORIGIN=https://app.example.com npm run build:site
```

Đưa nội dung `website/dist/` lên hosting tĩnh. Nếu dùng Docker, chạy lệnh dưới đây từ thư mục gốc.

```sh
docker build -f website/Dockerfile \
  --build-arg APP_ORIGIN=https://app.example.com -t juee-site website
docker run --rm -p 3001:80 juee-site
```

Ở máy phát triển, chạy `npm run dev:site` để xem website tại `http://localhost:3001`. Nút **Mở ứng dụng** dùng `http://localhost:3000/dashboard` khi chưa đặt `APP_ORIGIN`.

Đặt `CONTACT_FACEBOOK_URL` và `CONTACT_INSTAGRAM_URL` thành URL HTTPS của các trang JUEE trước khi dựng website hoặc web app. Khi dùng Docker, truyền hai biến bằng `--build-arg`. Mục Liên hệ chỉ hiện nút của các trang đã có URL.

## Kiểm tra ở môi trường thử nghiệm trước khi mở công khai

1. Dùng database replica set riêng cho staging, sao lưu dữ liệu thật và thử khôi phục bản sao. Chạy seed hoặc cập nhật chỉ mục trước khi khởi động API mới. Kiểm tra health từ cả tên miền API và cổng chuyển tiếp của web app.
2. Qua tên miền HTTPS của staging, thử đăng ký bằng số điện thoại, CCCD và ngày cấp, đăng nhập bằng số điện thoại, và kiểm tra hệ thống từ chối thông tin trùng. Nếu dùng SMTP, kiểm tra xác minh và đặt lại mật khẩu cho tài khoản có email. Kiểm tra Super Admin bằng TOTP.
3. Tạo doanh nghiệp và chi nhánh thử, kiểm tra có thể sử dụng ngay. Thử tài khoản chỉ có quyền xem và kiểm tra việc chặn truy cập khi quản trị viên tạm dừng doanh nghiệp.
4. Chạy `npm test`, `npm run build`, `npm audit --omit=dev` và `npm run test:integration` với database thử có tên kết thúc bằng `_test`. Chạy quy trình thanh toán, hoàn tiền, soát vé, nhận/trả phòng và QR gọi món qua trình duyệt và thiết bị tại quầy.
5. Chạy qua reverse proxy cho môi trường tự quản. Cấu hình `TRUST_PROXY_HOPS` theo số proxy tin cậy trên đường đến API, bảo đảm đường vào API đi đúng tuyến đã cấu hình. Kiểm tra nhiều IP thực tế và áp giới hạn tại proxy nếu API chạy nhiều bản sao. Kiểm tra cảnh báo khi API/MongoDB/SMTP gián đoạn và chuẩn bị cách quay lại image trước.

## Gói dịch vụ và trợ lý kho AI

API công bố cấu hình miễn phí khi khởi động và ẩn các gói cũ khỏi bảng giá. Lịch sử thanh toán cũ vẫn có thể tra cứu và đối soát.

Đặt `AI_KEY_ENCRYPTION_SECRET` riêng cho API thông qua biến môi trường. Dùng giá trị ngẫu nhiên ổn định ít nhất 32 ký tự và sao lưu trong nơi quản lý bí mật. Nếu đổi giá trị, chủ doanh nghiệp cần lưu lại khóa API. Trong **Quản lý doanh nghiệp → Trợ lý kho AI**, chủ doanh nghiệp có thể lưu khóa OpenAI và Gemini riêng rồi chọn nhà cung cấp muốn dùng. Dữ liệu chứng từ được gửi đến nhà cung cấp đang chọn khi người dùng yêu cầu tạo nháp. Phiếu kho và các thay đổi thực đơn chỉ được lưu sau khi người có quyền xác nhận.

Trong **Quản lý doanh nghiệp → Kê khai thuế**, chủ doanh nghiệp có thể lưu số liệu đã đối chiếu, xuất CSV làm việc và ghi mã tiếp nhận sau khi nộp bên ngoài ứng dụng.

## Dung lượng ảnh sản phẩm

API tự nén ảnh sản phẩm tải lên khi bản WebP nhẹ hơn. Ảnh lớn được thu về tối đa 1.200 px mỗi cạnh trong bản nén. Ảnh nhỏ và ảnh động được giữ nguyên khi phù hợp. Quy trình đọc ảnh hóa đơn và lưu tài liệu nghiệp vụ vẫn dùng dữ liệu gốc.

Từ thư mục gốc, chạy `npm run images:optimize -w @juee/api` để đo dung lượng có thể giảm trên MongoDB được cấu hình. Xem kết quả `savedBytes`. Sau khi sao lưu và kiểm tra trên bản sao, dùng `npm run images:optimize -w @juee/api -- --apply` để cập nhật ảnh cũ. Có thể dùng `node backend/dist/jobs/optimize-product-images.js` trong container đã dựng. Công cụ giữ nguyên liên kết ảnh và bỏ qua sản phẩm nếu ảnh được thay trong lúc đang xử lý. Số byte tiết kiệm là dung lượng dữ liệu ảnh. MongoDB có thể giữ các khối đĩa đã cấp phát để tái sử dụng.

## Sao lưu và khôi phục MongoDB

`npm run db:backup` tạo bản sao nén và mã hóa AES-256-GCM. Dữ liệu của các bộ sưu tập được đọc tại cùng một thời điểm. Bản sao có cả chỉ mục và ảnh lưu trong MongoDB. Chạy sao lưu khi cấu hình bộ sưu tập và chỉ mục ổn định. MongoDB cần hỗ trợ đọc snapshot. [Tài liệu MongoDB về snapshot](https://www.mongodb.com/docs/manual/reference/read-concern-snapshot/)

| Biến môi trường | Giá trị |
| --- | --- |
| `BACKUP_MONGODB_URI` | Kết nối MongoDB. Ưu tiên tài khoản chỉ đọc. Nếu bỏ trống, dùng kết nối trong `backend/.env`. |
| `BACKUP_MONGODB_DB` | Tên database ứng dụng nếu kết nối chưa chỉ rõ tên |
| `BACKUP_DIR` | Thư mục lưu bản sao. Mặc định dùng `.database-backups`. |
| `BACKUP_ENCRYPTION_KEY` | Khóa 32 byte dạng Base64. Giữ khóa ở nơi có thể lấy khi khôi phục. |

Tạo khóa một lần bằng `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Giữ khóa cũ để đọc các bản sao đã tạo bằng khóa đó. Sao lưu riêng các bí mật cấu hình ứng dụng, nhất là `AI_KEY_ENCRYPTION_SECRET` nếu doanh nghiệp đang lưu khóa AI.

Có thể giữ khóa và cấu hình sao lưu riêng trong tệp cục bộ `.env.database-backup`. Trên máy có quyền kết nối MongoDB, chạy `npm run db:backup`. Giữ tệp `.juee-backup` và khóa ở các nơi riêng có thể truy cập khi máy chủ gặp sự cố.

### Lịch sao lưu trên Mac

- Cài Node.js 22.12 trở lên và các thư viện dự án. Giới hạn quyền đọc `.env.database-backup` bằng `chmod 600 .env.database-backup`. Cất thêm khóa giải mã trong két mật khẩu riêng, tách khỏi Mac và kho chứa tệp. Nếu mất khóa, tất cả tệp dùng khóa đó sẽ không thể khôi phục.
- Chạy `npm run db:schedule -- enable` bằng người dùng đăng nhập trên Mac. LaunchAgent `vn.juee.pos.database-backup` kiểm tra khi đăng nhập và mỗi 15 phút. Khi bản gần nhất đã đủ 6 giờ hoặc chưa có tệp, chương trình đọc MongoDB, nén, mã hóa và kiểm tra trước khi hoàn tất. Nếu Mac ngủ, tắt, đăng xuất hoặc mất mạng, bản sao có thể cũ hơn 6 giờ. Lịch thử lại khi máy hoạt động và có mạng.
- Tệp tự động nằm trong `~/Library/Application Support/JUEE POS Backups` (quyền thư mục 700), có thể đổi bằng `BACKUP_SCHEDULE_DIR`. Thư mục này độc lập với `BACKUP_DIR` của lệnh thủ công. Giữ nguyên đường dẫn dự án và Node. Nếu chuyển thư mục, tắt lịch trước và bật lại từ chỗ mới.
- Chạy `npm run db:schedule -- status` để xem giờ UTC trong `savedAt`, tên tệp, dung lượng và trạng thái lần chạy gần nhất. `fresh: false` báo bản sao đã quá 7 giờ hoặc lỗi thời gian. Xem `error.log` và kiểm tra LaunchAgent nếu `checkedAt` ngừng thay đổi khi máy vẫn đang hoạt động. Dùng `now` để tạo ngay, `tick` để kiểm tra đến hạn và gửi lại, `disable` để tắt lịch. Chạy `npm run db:verify -- "/đường dẫn/tệp.juee-backup"` để kiểm tra khóa và tính toàn vẹn mà không ghi dữ liệu đã giải mã.
- Chương trình giữ các tệp cũ. Theo dõi dung lượng đĩa, chi phí lưu trữ và kiểm tra khôi phục định kỳ. Ước lượng dung lượng mỗi tháng bằng kích thước một bản nhân với 120. Sao lưu MongoDB phục vụ phục hồi sau sự cố, độc lập với đồng bộ giao dịch và sao lưu của từng cửa hàng trong ứng dụng.

### Kho riêng có khóa chống xóa

Trạng thái `remote: unconfigured` nghĩa là chỉ có tệp trên Mac. Muốn có bản độc lập với máy, cần kho và quyền truy cập riêng. Việc tạo tài nguyên AWS có thể phát sinh phí. Mẫu [CloudFormation](./backup-storage.json) tạo S3 riêng tư, bật phiên bản và [Object Lock](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html) ở chế độ **Compliance 30 ngày**. Mỗi phiên bản được bảo vệ không thể bị xóa hoặc rút ngắn thời hạn trong khoảng này, kể cả bởi tài khoản gốc. Hết 30 ngày tệp vẫn được giữ. Mẫu giữ nguyên kho khi xóa stack.

1. Sau khi duyệt chi phí và thời hạn, dùng tài khoản AWS tách biệt với máy chủ web, bật MFA, tạo stack từ mẫu và xác nhận quyền tạo chính sách IAM. Kho không cấp quyền công khai. Chỉ gắn `UploaderPolicyArn` cho danh tính riêng của tác vụ sao lưu. Chính sách cho phép tải lên và kiểm tra khóa, không cấp quyền đọc nội dung hay xóa. Dùng danh tính riêng có quyền đọc phiên bản khi khôi phục. Xem [quyền S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-with-s3-policy-actions.html).
2. Cài AWS CLI v2 có hỗ trợ [put-object và điều kiện ghi](https://docs.aws.amazon.com/cli/latest/reference/s3api/put-object.html). Cấu hình hồ sơ AWS trên Mac dùng được trong tác vụ nền. Kiểm tra thời hạn đăng nhập. Tránh đặt thông tin xác thực trong mã, LaunchAgent hoặc trên Render.
3. Trong `.env.database-backup` đặt `BACKUP_S3_BUCKET`, `BACKUP_S3_REGION`, `BACKUP_S3_OWNER` lần lượt theo các đầu ra Bucket, Region, Owner của stack. Đặt `BACKUP_S3_PROFILE` bằng tên hồ sơ AWS dành riêng cho tác vụ. Chỉ bật khi đã đồng ý gửi cả những bản tự động trước đây trong thư mục này tới kho.
4. Chạy `npm run db:schedule -- tick` rồi `npm run db:schedule -- status`. Mỗi lượt xử lý tối đa 4 tệp chưa xác nhận, ưu tiên bản mới nhất. Chương trình kiểm tra tệp, mã chủ kho, SHA-256, mã phiên bản và thời hạn khóa thực tế trước khi ghi biên nhận `.s3.json`. `locked` và `lockedUntil` cho biết đã xác nhận khóa của phiên bản mới nhất tại lần tải lên. Kiểm tra kho trực tiếp khi diễn tập khôi phục. Với `pending` hoặc `error`, kiểm tra hồ sơ, quyền và kết nối. Nếu mất biên nhận sau khi tải, đối chiếu phiên bản trên S3 trước khi thử lại. Tác vụ từ chối ghi đè tệp cùng tên.

### Khôi phục thử

1. Tải tệp từ kho riêng. Đặt `BACKUP_ENCRYPTION_KEY` bằng khóa đã tạo tệp, `BACKUP_RESTORE_URI` bằng kết nối của môi trường kiểm tra và `BACKUP_RESTORE_DB` bằng tên database trống khác tên nguồn.
2. Chạy `npm run db:restore -- /duong-dan/ban-sao.juee-backup`. Công cụ xác thực tệp trước khi ghi. Nếu thao tác bị gián đoạn giữa chừng, dùng một database trống khác để thử lại.
3. Đối chiếu số bản ghi, chứng từ và ảnh trong bản khôi phục. Chỉ chuyển kết nối của API trên Render sang bản khôi phục đã kiểm tra khi thực sự cần phục hồi. Dùng bí mật ứng dụng thích hợp và kiểm soát việc gửi email, thanh toán trong lúc thử.
