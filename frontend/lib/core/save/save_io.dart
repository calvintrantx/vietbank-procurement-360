import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:path_provider/path_provider.dart';

Future<String?> saveTextFile(String fileName, String content, String mime) => _save(fileName, Uint8List.fromList(utf8.encode(content)));

Future<String?> saveBytesFile(String fileName, Uint8List bytes, String mime) => _save(fileName, bytes);

Future<String?> _save(String fileName, Uint8List bytes) async {
  Directory? dir;
  if (Platform.isWindows || Platform.isMacOS || Platform.isLinux) {
    try {
      dir = await getDownloadsDirectory();
    } catch (_) {
      dir = null;
    }
  }
  dir ??= await getApplicationDocumentsDirectory();
  // Không ghi đè tệp đã có: thêm hậu tố (1), (2)...
  final dot = fileName.lastIndexOf('.');
  final stem = dot > 0 ? fileName.substring(0, dot) : fileName;
  final ext = dot > 0 ? fileName.substring(dot) : '';
  var file = File('${dir.path}${Platform.pathSeparator}$fileName');
  for (var i = 1; await file.exists(); i++) {
    file = File('${dir.path}${Platform.pathSeparator}$stem ($i)$ext');
  }
  await file.writeAsBytes(bytes, flush: true);
  return file.path;
}

Future<String?> previewPdf(String fileName, Future<Uint8List> Function() load) async => _save(fileName, await load());
