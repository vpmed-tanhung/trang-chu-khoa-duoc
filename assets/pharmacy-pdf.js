/* Mở PDF qua trang cùng origin để tránh phụ thuộc signed URL đã được nạp
   sẵn ở trang thư viện. Cách này ổn định hơn trên mạng di động và Safari iOS. */
(async () => {
  'use strict';
  const status = document.getElementById('library-pdf-status');
  const directLink = document.getElementById('library-pdf-direct');
  let id = '';
  try { id = decodeURIComponent(location.hash.slice(1)); } catch (_) { /* hash sai định dạng */ }

  const showError = (message) => {
    status.hidden = false;
    status.textContent = message;
    if (directLink) directLink.hidden = true;
  };

  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    showError('Liên kết tài liệu không hợp lệ hoặc đã bị thiếu mã tài liệu.');
    return;
  }

  try {
    const client = window.VPMED_PUBLIC_LIBRARY_CLIENT;
    if (!client) throw new Error('Supabase client chưa sẵn sàng. Vui lòng tải lại trang.');
    const record = await client.from('pharmacy_documents')
      .select('storage_path')
      .eq('id', id)
      .maybeSingle();

    if (record.error) throw record.error;
    if (!record.data?.storage_path) {
      showError('Tài liệu không còn hoặc tài khoản hiện tại chưa có quyền xem.');
      return;
    }

    const pdf = await client.storage.from('pharmacy-pdfs')
      .createSignedUrl(record.data.storage_path, 3600);

    if (pdf.error || !pdf.data?.signedUrl) {
      throw pdf.error || new Error('Không tạo được liên kết PDF.');
    }

    // Giữ đường dẫn dự phòng hiển thị nếu trình duyệt không tự điều hướng.
    directLink.href = pdf.data.signedUrl;
    directLink.hidden = false;
    status.textContent = 'Đã chuẩn bị xong tài liệu. Nếu PDF chưa tự mở, hãy chạm nút “Mở tệp PDF”.';

    // Điều hướng trong chính tab PDF vừa được mở bởi thao tác chạm của người dùng.
    location.replace(pdf.data.signedUrl);
  } catch (error) {
    showError('Chưa mở được PDF. Hãy kiểm tra kết nối, trạng thái đăng nhập và thử tải lại tab này.');
    console.error('[VPMED PDF viewer]', error);
  }
})();
