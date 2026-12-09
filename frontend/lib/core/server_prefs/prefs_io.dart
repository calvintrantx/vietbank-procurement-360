import 'dart:io';

import 'package:path_provider/path_provider.dart';

/// Windows / Android / iOS / macOS / Linux: tệp JSON trong thư mục dữ liệu riêng của ứng dụng
/// (Windows: %APPDATA%\<công ty>\<ứng dụng>; Android: bộ nhớ trong của app). Không chứa mật khẩu hay token.
const _fileName = 'vbp360_servers.json';

Future<File> _file() async {
  final dir = await getApplicationSupportDirectory();
  return File('${dir.path}${Platform.pathSeparator}$_fileName');
}

Future<String?> readServerPrefs() async {
  try {
    final f = await _file();
    if (!await f.exists()) return null;
    return await f.readAsString();
  } catch (_) {
    return null;
  }
}

Future<void> writeServerPrefs(String json) async {
  final f = await _file();
  await f.parent.create(recursive: true);
  // Ghi tệp tạm rồi đổi tên: không làm hỏng danh sách nếu ứng dụng tắt giữa chừng.
  final tmp = File('${f.path}.tmp');
  await tmp.writeAsString(json, flush: true);
  await tmp.rename(f.path);
}
