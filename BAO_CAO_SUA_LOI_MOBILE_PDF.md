# Báo cáo rà soát lỗi hiển thị tài liệu trên điện thoại

## Kết luận nguyên nhân gốc

Lỗi có căn cứ trực tiếp trong `assets/pharmacy-library.js`, hàm `pdfLink()` / `attachPdfPath()` / `preparePdfLinks()`:

1. Link tài liệu được tạo ra với `target="_blank"` nhưng ban đầu **không có thuộc tính `href`**.
2. `href` chỉ được gán sau khi gọi bất đồng bộ `storage.createSignedUrls(...)` cho cả danh sách tài liệu.
3. Nếu người dùng chạm trước khi yêu cầu hoàn tất (dễ gặp hơn trên mạng di động), trình xử lý click gọi `preventDefault()`, xóa href, hiện thông báo “Đang chuẩn bị liên kết PDF…”, rồi yêu cầu người dùng chạm lại.
4. Nếu batch ký URL bị lỗi/mất mạng, `preparePdfLinks()` bắt lỗi nhưng không thông báo rõ và không tự lên lịch retry. Các liên kết có thể tiếp tục không có href cho đến khi người dùng làm mới thủ công.

Đây là lỗi thiết kế luồng mở tài liệu theo thời điểm tải URL, không phải do PDF bị chặn bởi CSS. Máy tính có mạng nhanh thường hoàn tất batch trước khi người dùng bấm nên dễ tạo cảm giác chỉ điện thoại bị lỗi.

## Vì sao các lần sửa trước dễ làm tái diễn

- Các bản vá trước tập trung vào CSS responsive nhưng không xử lý trạng thái `href` bất đồng bộ của link PDF.
- `pharmacy-library.js` tạo link động sau mỗi lần render danh sách; vì vậy sửa HTML tĩnh hoặc thêm CSS không thay đổi luồng mở tài liệu.
- Service worker có danh sách cache tài nguyên theo query version riêng. Nếu sửa JS nhưng không đổi cache key và `APP_VERSION`, điện thoại có thể tiếp tục chạy bản script cũ.
- Dự án có nhiều lớp CSS responsive được thêm nối tiếp. Các quy tắc `!important`, `overflow` và media query có thể ghi đè nhau, nên chỉnh một bản CSS mà không kiểm tra thứ tự nạp sẽ không đảm bảo kết quả nhất quán.

## Thay đổi đã thực hiện

- Chuyển link tài liệu sang `xem-pdf.html#<UUID>` cùng origin. Tab xem PDF được mở ngay từ thao tác chạm; trang viewer mới tạo signed URL sau đó và điều hướng đến PDF.
- Giữ liên kết dự phòng “Mở tệp PDF” nếu trình duyệt không tự điều hướng.
- Bổ sung giao diện viewer responsive, vùng thông báo rõ ràng và xử lý trường hợp hash sai / Supabase chưa sẵn sàng.
- Bổ sung lớp vá trong `responsive-polish.css` cho modal tuyên bố trách nhiệm trên mobile: dùng `100dvh`, safe-area, cuộn dọc bên trong thẻ modal và `overscroll-behavior` để tránh phần nút xác nhận bị khuất trên Safari.
- Cập nhật cache-busting cho `index.html`, `platform-shell.js`, `pharmacy-library.js`, `pharmacy-pdf.js`, `vpmed-access.js` và Service Worker.
- Tăng build lên `2026.12.10.1` / `5.8.26`, cập nhật manifest và footer để trình duyệt nhận bản mới.

## Các yếu tố CSS / JavaScript đã rà soát

- `responsive-polish.css` có `body { overflow-x:hidden }`: chỉ cắt phần tràn ngang, không trực tiếp khóa cuộn dọc hay chặn mở PDF.
- `disclaimer-gate.css` dùng overlay `position:fixed` và `z-index` rất cao; đây là cổng xác nhận có chủ đích. Khi chưa xác nhận, nó chặn tương tác toàn trang. `body.disclaimer-gate-open { overflow:hidden }` chỉ được bật khi cổng đang mở. Đã gia cố cuộn modal trên viewport động của Safari/iOS để nội dung và nút xác nhận không bị khuất.
- Không thấy cơ chế global `touchmove` / `preventDefault` chặn toàn bộ thao tác cuộn trên trang chủ trong các tệp được kiểm tra.
- Các bản vá CSS mobile có quy tắc chồng lấn, nhưng luồng PDF lỗi được xác định ở JavaScript tải signed URL, không phải ở `overflow-x:hidden`.

## Kiểm tra

- `node --check` với các JavaScript đã sửa: đạt.
- Bộ kiểm thử JavaScript hiện có: đạt.
- Bộ kiểm thử Python hiện có: đạt.
- Bổ sung `tests/test_mobile_pdf_open.js` để khóa hồi quy luồng mở PDF.

## Lưu ý triển khai

Sau khi đưa mã lên hosting, cần mở trang bằng tải lại mạnh hoặc xóa cache trang web nếu thiết bị vẫn giữ Service Worker cũ. Kiểm thử thực tế cuối cùng cần thực hiện trên Safari iOS và Chrome Android, với cả mạng Wi-Fi và 4G/5G; môi trường mã nguồn không thể giả lập đầy đủ trình đọc PDF gốc của từng hệ điều hành.
