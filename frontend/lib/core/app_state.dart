import 'package:material_ui/material_ui.dart';

import 'api_client.dart';
import 'server_book.dart';

class CurrentUser {
  CurrentUser(this.json);
  final Map<String, dynamic> json;

  String get id => json['id'] as String;
  String get username => json['username'] as String;
  String get fullName => json['fullName'] as String;
  String? get title => json['title'] as String?;
  List<String> get roles => (json['roles'] as List).cast<String>();
  Map<String, dynamic> get permissions => (json['permissions'] as Map).cast<String, dynamic>();
  bool get mustChangePassword => json['mustChangePassword'] == true;
  /// SUPER_ADMIN chưa bật MFA (D-22): chỉ được vào trang Bảo mật tài khoản để đăng ký.
  bool get mfaEnrollmentRequired => json['mfaEnrollmentRequired'] == true;
  bool get isSuperAdmin => roles.contains('SUPER_ADMIN');

  bool can(String perm) => permissions.containsKey(perm);
  String? scope(String perm) => permissions[perm] as String?;
}

/// Trạng thái toàn app: phiên đăng nhập, giao diện sáng/tối, ngôn ngữ, master data.
class AppState extends ChangeNotifier {
  AppState(this.api, {ServerBook? servers}) : servers = servers ?? ServerBook.memory(api.baseUrl) {
    api.onSessionExpired = () => logout(silent: true);
    api.baseUrl = this.servers.activeUrl;
  }

  final ApiClient api;

  /// Sổ địa chỉ máy chủ (nhiều IP / tên máy theo nơi làm việc, có lịch sử).
  final ServerBook servers;

  /// Thông báo một lần ở màn hình đăng nhập khi ứng dụng tự chuyển máy chủ (tên máy chủ mới).
  String? serverSwitchNotice;

  /// Đổi máy chủ đang dùng. Chỉ khi chưa đăng nhập: token của máy chủ này không được gửi sang máy chủ khác.
  Future<void> switchServer(String url) async {
    if (isLoggedIn) throw StateError('LOGGED_IN');
    await servers.select(url);
    api.baseUrl = servers.activeUrl;
    api.accessToken = null;
    api.refreshToken = null;
    notifyListeners();
  }

  /// Kiểm tra máy chủ đang dùng; nếu không phản hồi thì thử các địa chỉ đã lưu và tự chuyển sang địa chỉ đầu tiên
  /// kết nối được (chỉ các địa chỉ người dùng đã tự thêm). Trả về true nếu đã chuyển.
  Future<bool> ensureReachableServer() async {
    if (!servers.enabled || isLoggedIn) return false;
    final cur = servers.activeUrl;
    final r = await probeServer(api.httpClient, cur);
    await servers.recordCheck(cur, r);
    if (r.ok || isLoggedIn) {
      notifyListeners();
      return false;
    }
    final alt = await servers.findReachable(api.httpClient, except: cur);
    if (alt == null || isLoggedIn || servers.activeUrl != cur) {
      notifyListeners();
      return false;
    }
    await switchServer(alt.url);
    serverSwitchNotice = alt.displayName;
    notifyListeners();
    return true;
  }
  CurrentUser? user;
  ThemeMode themeMode = ThemeMode.light;
  Locale locale = const Locale('vi');
  Map<String, dynamic>? master;

  /// Menu động theo quyền (GET /navigation). null = chưa tải được, khung ứng dụng dùng menu mặc định.
  List<Map<String, dynamic>>? navigation;

  /// Mã thông báo (khoá i18n) hiển thị một lần ở màn hình đăng nhập, vd. sau khi đổi mật khẩu.
  String? loginNotice;

  bool get isLoggedIn => user != null;
  bool get isVi => locale.languageCode == 'vi';

  void toggleTheme() {
    themeMode = themeMode == ThemeMode.dark ? ThemeMode.light : ThemeMode.dark;
    notifyListeners();
  }

  void setLocale(String code) {
    locale = Locale(code);
    notifyListeners();
  }

  /// Trả về null nếu thành công; ném ApiException nếu lỗi (MFA_REQUIRED, INVALID_CREDENTIALS, ACCOUNT_LOCKED...).
  Future<void> login(String username, String password, {String? otp}) async {
    final data = await api.post('/auth/login', {
      'username': username.trim(),
      'password': password,
      if (otp != null && otp.isNotEmpty) 'otp': otp.trim(),
    }) as Map<String, dynamic>;
    await _applySession(data);
  }

  /// Đăng nhập Microsoft Entra (SSO): đổi vé một lần (từ #/sso?ticket=...) lấy phiên như đăng nhập thường.
  Future<void> loginWithSsoTicket(String ticket) async {
    final data = await api.post('/auth/sso/exchange', {'ticket': ticket}) as Map<String, dynamic>;
    await _applySession(data);
  }

  Future<void> _applySession(Map<String, dynamic> data) async {
    await servers.recordLogin(api.baseUrl);
    serverSwitchNotice = null;
    api.accessToken = data['accessToken'] as String;
    api.refreshToken = data['refreshToken'] as String;
    user = CurrentUser((data['user'] as Map).cast<String, dynamic>());
    final lang = user!.json['preferredLanguage'] as String?;
    if (lang == 'en' || lang == 'vi') locale = Locale(lang!);
    // Phải đổi mật khẩu / bật MFA trước: máy chủ chặn mọi API nghiệp vụ (403), nên chưa tải dữ liệu chủ và menu.
    // Đổi mật khẩu xong người dùng đăng nhập lại; bật MFA xong gọi reloadAfterMfa().
    if (!user!.mustChangePassword && !user!.mfaEnrollmentRequired) {
      try {
        if (user!.can('master.read')) master = (await api.get('/master/all') as Map).cast<String, dynamic>();
      } catch (e) {
        debugPrint('master data load failed: $e');
      }
      await loadNavigation(notify: false);
    }
    notifyListeners();
  }

  /// Sau khi bật MFA: tải lại hồ sơ người dùng, dữ liệu chủ và menu (các API này bị chặn cho tới khi SUPER_ADMIN bật MFA).
  Future<void> reloadAfterMfa() async {
    final cur = user;
    if (cur == null || !cur.mfaEnrollmentRequired) return;
    final me = await api.get('/auth/me') as Map;
    user = CurrentUser({...cur.json, ...me.cast<String, dynamic>()});
    try {
      if (user!.can('master.read')) master = (await api.get('/master/all') as Map).cast<String, dynamic>();
    } catch (e) {
      debugPrint('master data load failed: $e');
    }
    await loadNavigation(notify: false);
    notifyListeners();
  }

  /// Tải menu động. Lỗi không chặn đăng nhập: khung ứng dụng dùng menu mặc định (cùng thứ tự 8 menu bắt buộc).
  Future<void> loadNavigation({bool notify = true}) async {
    try {
      final r = await api.get('/navigation') as Map;
      navigation = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
    } catch (e) {
      debugPrint('navigation load failed: $e');
      navigation = null;
    }
    if (notify) notifyListeners();
  }

  /// Nhãn theo ngôn ngữ cho bản ghi có label_vi / label_en.
  String localLabel(Map<String, dynamic> row) => (isVi ? row['label_vi'] : (row['label_en'] ?? row['label_vi']))?.toString() ?? '';

  /// Đổi mật khẩu. Máy chủ thu hồi mọi phiên sau khi đổi, nên đăng xuất và yêu cầu đăng nhập lại.
  Future<void> changePassword(String current, String next) async {
    await api.post('/auth/change-password', {'currentPassword': current, 'newPassword': next});
    loginNotice = 'pwd.done';
    await logout(silent: true);
  }

  Future<void> logout({bool silent = false}) async {
    final rt = api.refreshToken;
    api.accessToken = null;
    api.refreshToken = null;
    user = null;
    master = null;
    navigation = null;
    notifyListeners();
    if (!silent && rt != null) {
      try {
        await api.post('/auth/logout', {'refreshToken': rt});
      } catch (_) {}
    }
  }

  /// Tải lại danh mục master (sau khi Admin đổi danh mục).
  Future<void> loadMaster() async {
    if (user?.can('master.read') != true) return;
    master = (await api.get('/master/all') as Map).cast<String, dynamic>();
    notifyListeners();
  }

  List<Map<String, dynamic>> masterList(String key) =>
      ((master?[key] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();

  String localName(Map<String, dynamic> row) => (isVi ? row['name_vi'] : (row['name_en'] ?? row['name_vi']))?.toString() ?? '';
}
