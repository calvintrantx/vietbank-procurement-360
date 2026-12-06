import 'package:web/web.dart' as web;

/// Chuyển cả trang sang URL (dùng cho đăng nhập Microsoft: backend chuyển tiếp tới Entra rồi quay về #/sso).
bool openInSameTab(String url) {
  web.window.location.assign(url);
  return true;
}
