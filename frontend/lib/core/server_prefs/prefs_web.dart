import 'package:web/web.dart' as web;

/// Web: localStorage của trình duyệt (bản Web mặc định dùng cùng địa chỉ với trang, ít khi cần đổi).
const _key = 'vbp360.servers';

Future<String?> readServerPrefs() async {
  try {
    return web.window.localStorage.getItem(_key);
  } catch (_) {
    return null;
  }
}

Future<void> writeServerPrefs(String json) async {
  web.window.localStorage.setItem(_key, json);
}
