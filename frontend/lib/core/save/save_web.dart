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
