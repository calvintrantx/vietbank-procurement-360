import 'dart:convert';
import 'dart:js_interop';
import 'dart:typed_data';

import 'package:web/web.dart' as web;

Future<String?> saveTextFile(String fileName, String content, String mime) =>
    _save(fileName, Uint8List.fromList(utf8.encode(content)), '$mime;charset=utf-8');

Future<String?> saveBytesFile(String fileName, Uint8List bytes, String mime) => _save(fileName, bytes, mime);

Future<String?> _save(String fileName, Uint8List bytes, String type) async {
  final blob = web.Blob([bytes.toJS].toJS, web.BlobPropertyBag(type: type));
  final url = web.URL.createObjectURL(blob);
  final a = web.HTMLAnchorElement()
    ..href = url
    ..download = fileName
    ..style.display = 'none';
  web.document.body?.append(a);
  a.click();
  a.remove();
  web.URL.revokeObjectURL(url);
  return null;
}

Future<String?> previewPdf(String fileName, Future<Uint8List> Function() load) async {
  // Mở tab trước khi chờ mạng: trình duyệt chỉ cho mở cửa sổ trong chính thao tác bấm của người dùng.
  final win = web.window.open('', '_blank');
  try {
    final bytes = await load();
    final url = web.URL.createObjectURL(web.Blob([bytes.toJS].toJS, web.BlobPropertyBag(type: 'application/pdf')));
    if (win != null) {
      win.location.href = url;
    } else {
      web.window.open(url, '_blank');
    }
    // Giữ URL đủ lâu để trình xem PDF đọc xong rồi thu hồi (không để bản sao trong bộ nhớ trình duyệt).
    Future<void>.delayed(const Duration(minutes: 2), () => web.URL.revokeObjectURL(url));
    return null;
  } catch (_) {
    win?.close();
    rethrow;
  }
}
