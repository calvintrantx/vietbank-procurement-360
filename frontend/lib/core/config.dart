import 'package:flutter/foundation.dart';

/// Cấu hình build-time (truyền qua --dart-define), không chứa secret.
class AppConfig {
  static const appName = 'VIETBANK PROCUREMENT 360';
  static const version = '0.2.2';
  static const designer = 'Designed by Calvin Tran';

  /// URL API. Web mặc định dùng cùng origin (nginx proxy /api -> backend), app native cần chỉ định.
  static const _apiBase = String.fromEnvironment('API_BASE_URL', defaultValue: '');

  /// Danh sách máy chủ cài sẵn thêm (ngoài API_BASE_URL), dạng `Tên=địa chỉ;Tên 2=địa chỉ 2`,
  /// vd. `Vietbank T7/T14=172.31.5.40;BGT T17=172.16.62.14`. Chỉ thêm vào sổ địa chỉ một lần; người dùng xoá được.
  static const serverPresets = String.fromEnvironment('SERVER_PRESETS', defaultValue: '');

  /// Máy chủ mặc định khi mở ứng dụng lần đầu (địa chỉ, hoặc tên một máy chủ trong SERVER_PRESETS, vd. `VB Floor 10`).
  /// Rỗng: dùng API_BASE_URL. Tệp vbp360_site.json cạnh ứng dụng (bộ cài /SERVER=) được ưu tiên hơn.
  static const defaultServer = String.fromEnvironment('DEFAULT_SERVER', defaultValue: '');

  /// Hiển thị gợi ý tài khoản demo ở màn hình đăng nhập (chỉ bật cho bản demo dữ liệu giả lập).
  static const demoMode = bool.fromEnvironment('DEMO_MODE', defaultValue: false);

  static String get apiBaseUrl {
    if (_apiBase.isNotEmpty) return _apiBase;
    if (kIsWeb) return '${Uri.base.origin}/api/v1';
    return 'http://localhost:8080/api/v1';
  }
}
