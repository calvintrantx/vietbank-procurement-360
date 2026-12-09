import 'package:flutter/foundation.dart';

/// Cấu hình build-time (truyền qua --dart-define), không chứa secret.
class AppConfig {
  static const appName = 'VIETBANK PROCUREMENT 360';
  static const version = '0.2.1';
  static const designer = 'Designed by Calvin Tran';

  /// URL API. Web mặc định dùng cùng origin (nginx proxy /api -> backend), app native cần chỉ định.
  static const _apiBase = String.fromEnvironment('API_BASE_URL', defaultValue: '');

  /// Hiển thị gợi ý tài khoản demo ở màn hình đăng nhập (chỉ bật cho bản demo dữ liệu giả lập).
  static const demoMode = bool.fromEnvironment('DEMO_MODE', defaultValue: false);

  static String get apiBaseUrl {
    if (_apiBase.isNotEmpty) return _apiBase;
    if (kIsWeb) return '${Uri.base.origin}/api/v1';
    return 'http://localhost:8080/api/v1';
  }
}
