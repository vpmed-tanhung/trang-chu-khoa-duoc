'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const library = fs.readFileSync(path.join(root, 'assets/pharmacy-library.js'), 'utf8');
const viewer = fs.readFileSync(path.join(root, 'xem-pdf.html'), 'utf8');
const pdf = fs.readFileSync(path.join(root, 'assets/pharmacy-pdf.js'), 'utf8');
const worker = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

assert(library.includes("link.href = 'xem-pdf.html#' + encodeURIComponent(record.id)"),
  'Tài liệu phải mở qua viewer cùng origin, không chờ batch signed URL');
assert(!library.includes('if (record.storage_path) attachPdfPath(link,record.storage_path)'),
  'Không được gắn luồng mở tài liệu chính vào signed URL nạp bất đồng bộ');
assert(viewer.includes('assets/pharmacy-pdf.js?v=20261210-mobile-pdf'),
  'Viewer phải tải bản PDF script mới');
assert(pdf.includes("location.replace(pdf.data.signedUrl)"),
  'Viewer phải điều hướng tới signed URL đã xác thực');
assert(pdf.includes('directLink.href = pdf.data.signedUrl'),
  'Viewer phải có liên kết dự phòng mở PDF');
assert(worker.includes('pharmacy-library.js?v=20261210-mobile-pdf') &&
       worker.includes('pharmacy-pdf.js?v=20261210-mobile-pdf'),
  'Service worker phải cache đúng bản PDF scripts mới');
console.log('Mobile PDF open regression tests: OK');
