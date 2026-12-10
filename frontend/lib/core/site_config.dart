import 'dart:convert';

import 'site_config/site_stub.dart'
    if (dart.library.js_interop) 'site_config/site_stub.dart'
    if (dart.library.io) 'site_config/site_io.dart' as site;

/// Cấu hình máy chủ theo nơi cài đặt (vd. mọi máy tại VB Floor 10 dùng cùng một máy chủ).
///
/// Nguồn, theo thứ tự ưu tiên:
///  1. Tệp `vbp360_site.json` cạnh ứng dụng (bộ cài Windows ghi khi chạy `ERP_Procurement_Setup.exe /SERVER="VB Floor 10=10.1.2.3"`):
///     `{"presets": "VB Floor 10=10.1.2.3;BGT T17=172.16.62.14", "default": "VB Floor 10"}`.
///     IT đổi IP máy chủ chỉ cần cài lại với /SERVER mới hoặc sửa tệp này, không cần build lại ứng dụng.
///  2. Lúc build: `--dart-define=SERVER_PRESETS=...` và `--dart-define=DEFAULT_SERVER=...`.
/// Không chứa mật khẩu hay token.
class SiteConfig {
  const SiteConfig({this.presets = '', this.defaultServer = ''});
  final String presets;
  final String defaultServer;

  /// Gộp: máy chủ trong tệp đứng trước máy chủ lúc build; mặc định trong tệp thắng mặc định lúc build.
  SiteConfig mergedOver(SiteConfig build) => SiteConfig(
        presets: [presets, build.presets].where((s) => s.trim().isNotEmpty).join(';'),
        defaultServer: defaultServer.trim().isNotEmpty ? defaultServer : build.defaultServer,
      );

  /// Đọc nội dung tệp JSON; sai định dạng thì bỏ qua (trả cấu hình rỗng) để ứng dụng vẫn mở được.
  static SiteConfig parse(String? raw) {
    if (raw == null || raw.trim().isEmpty) return const SiteConfig();
    try {
      final j = jsonDecode(raw.replaceFirst('﻿', ''));
      if (j is! Map) return const SiteConfig();
      String str(Object? v) => v is String ? v.trim() : '';
      final presets = str(j['presets']);
      final def = str(j['default']);
      if (presets.length > 4000 || def.length > 400) return const SiteConfig();
      return SiteConfig(presets: presets, defaultServer: def);
    } catch (_) {
      return const SiteConfig();
    }
  }

  static Future<SiteConfig> loadFile() async => parse(await site.readSiteConfigFile());
}
