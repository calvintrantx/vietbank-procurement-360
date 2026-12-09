/// Nền tảng không hỗ trợ lưu trữ: chỉ giữ trong bộ nhớ (mất khi tắt ứng dụng).
String? _mem;
Future<String?> readServerPrefs() async => _mem;
Future<void> writeServerPrefs(String json) async => _mem = json;
