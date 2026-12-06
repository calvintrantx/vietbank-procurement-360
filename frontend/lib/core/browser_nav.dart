import 'nav/nav_stub.dart' if (dart.library.js_interop) 'nav/nav_web.dart' as impl;

/// Mở URL trong cùng tab trình duyệt. Trả false nếu nền tảng không hỗ trợ (ứng dụng native).
bool openInSameTab(String url) => impl.openInSameTab(url);
