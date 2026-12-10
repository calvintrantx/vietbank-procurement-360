import 'dart:io';

/// Tên tệp cấu hình máy chủ theo nơi cài đặt, đặt cạnh ERP_Procurement.exe (bộ cài ghi khi có tham số /SERVER=).
const siteConfigFileName = 'vbp360_site.json';

/// Windows / Linux / macOS: đọc tệp cạnh tệp chạy. Android / iOS không có thư mục cài đặt ghi được: bỏ qua.
Future<String?> readSiteConfigFile() async {
  if (!(Platform.isWindows || Platform.isLinux || Platform.isMacOS)) return null;
  try {
    final dir = File(Platform.resolvedExecutable).parent.path;
    final f = File('$dir${Platform.pathSeparator}$siteConfigFileName');
    if (!await f.exists()) return null;
    // Tệp chỉ vài trăm byte; chặn tệp lạ quá lớn.
    if (await f.length() > 16 * 1024) return null;
    return await f.readAsString();
  } catch (_) {
    return null;
  }
}
