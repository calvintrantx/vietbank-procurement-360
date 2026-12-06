import 'dart:typed_data';

import 'save/save_stub.dart' if (dart.library.js_interop) 'save/save_web.dart' if (dart.library.io) 'save/save_io.dart' as impl;

/// Lưu tệp văn bản (UTF-8) do người dùng xuất ra.
/// Web: trình duyệt tải xuống. Windows / macOS / Linux: thư mục Downloads. Android / iOS: thư mục tài liệu của ứng dụng.
/// Trả về đường dẫn đã lưu (null trên Web vì trình duyệt tự quản lý).
Future<String?> saveTextFile(String fileName, String content, {String mime = 'text/csv'}) => impl.saveTextFile(fileName, content, mime);


/// Lưu tệp nhị phân (PDF phiếu trình ký...).
Future<String?> saveBytesFile(String fileName, Uint8List bytes, {String mime = 'application/pdf'}) => impl.saveBytesFile(fileName, bytes, mime);

/// Xem trước PDF (AT-MN-22). [load] tải bản xem trước đã đóng dấu từ API.
/// Web: mở tab mới ngay khi bấm (tránh chặn popup) rồi hiển thị PDF bằng trình xem của trình duyệt, không lưu tệp.
/// Ứng dụng máy tính / di động: chưa có trình xem nhúng, lưu bản đã đóng dấu và trả về đường dẫn.
Future<String?> previewPdf(String fileName, Future<Uint8List> Function() load) => impl.previewPdf(fileName, load);
