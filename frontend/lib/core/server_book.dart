import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import 'server_prefs/prefs_stub.dart'
    if (dart.library.js_interop) 'server_prefs/prefs_web.dart'
    if (dart.library.io) 'server_prefs/prefs_io.dart' as prefs;

/// Một địa chỉ máy chủ đã lưu, kèm lịch sử dùng / kiểm tra kết nối. Không chứa mật khẩu hay token.
class ServerEntry {
  ServerEntry({
    required this.url,
    this.label = '',
    this.builtIn = false,
    DateTime? addedAt,
    this.lastUsedAt,
    this.lastCheckedAt,
    this.lastOk,
    this.lastOkAt,
    this.lastVersion,
    this.useCount = 0,
  }) : addedAt = addedAt ?? DateTime.now();

  /// Địa chỉ API đã chuẩn hoá, vd. http://172.31.5.40:8080/api/v1
  final String url;
  String label;

  /// Địa chỉ cài sẵn trong bộ cài (API_BASE_URL lúc build): không xoá được.
  final bool builtIn;
  final DateTime addedAt;
  DateTime? lastUsedAt;
  DateTime? lastCheckedAt;
  bool? lastOk;
  DateTime? lastOkAt;
  String? lastVersion;
  int useCount;

  /// Phần "máy:cổng" để hiển thị gọn.
  String get hostPort {
    final u = Uri.parse(url);
    return u.hasPort ? '${u.host}:${u.port}' : u.host;
  }

  String get displayName => label.trim().isEmpty ? hostPort : label.trim();

  Map<String, dynamic> toJson() => {
        'url': url,
        'label': label,
        'builtIn': builtIn,
        'addedAt': addedAt.toIso8601String(),
        if (lastUsedAt != null) 'lastUsedAt': lastUsedAt!.toIso8601String(),
        if (lastCheckedAt != null) 'lastCheckedAt': lastCheckedAt!.toIso8601String(),
        if (lastOk != null) 'lastOk': lastOk,
        if (lastOkAt != null) 'lastOkAt': lastOkAt!.toIso8601String(),
        if (lastVersion != null) 'lastVersion': lastVersion,
        'useCount': useCount,
      };

  static ServerEntry? fromJson(Object? j) {
    if (j is! Map) return null;
    final url = normalizeServerUrl(j['url']?.toString() ?? '');
    if (url == null) return null;
    DateTime? d(String k) => j[k] == null ? null : DateTime.tryParse(j[k].toString());
    return ServerEntry(
      url: url,
      label: (j['label'] ?? '').toString(),
      builtIn: j['builtIn'] == true,
      addedAt: d('addedAt'),
      lastUsedAt: d('lastUsedAt'),
      lastCheckedAt: d('lastCheckedAt'),
      lastOk: j['lastOk'] is bool ? j['lastOk'] as bool : null,
      lastOkAt: d('lastOkAt'),
      lastVersion: j['lastVersion']?.toString(),
      useCount: j['useCount'] is int ? j['useCount'] as int : 0,
    );
  }
}

/// Kết quả kiểm tra kết nối một máy chủ.
class ProbeResult {
  const ProbeResult(this.ok, {this.version, this.error});
  final bool ok;
  final String? version;

  /// Mã lỗi ngắn: TIMEOUT, NETWORK_ERROR, NOT_VBP (máy trả lời nhưng không phải máy chủ Procurement 360).
  final String? error;
}

const _defaultPort = 8080;
const _apiPath = '/api/v1';
final _hostRe = RegExp(r'^[A-Za-z0-9]([A-Za-z0-9\-]{0,62})(\.[A-Za-z0-9]([A-Za-z0-9\-]{0,62}))*$');
final _ipv4Re = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$');

/// Chuẩn hoá địa chỉ người dùng gõ thành URL API đầy đủ; trả null nếu không hợp lệ.
///
/// Chấp nhận: `172.31.5.40`, `172.31.5.40:8080`, `LAPTOP-CALVIN`, `http://may-chu:8080`,
/// `https://muasam.vietbank.local/api/v1`. Thiếu giao thức thì dùng http; thiếu cổng (và không ghi giao thức) thì dùng 8080.
/// Từ chối: tài khoản/mật khẩu trong URL, query, fragment, đường dẫn khác /api/v1, cổng ngoài 1–65535, IP sai.
String? normalizeServerUrl(String input) {
  var s = input.trim();
  if (s.isEmpty || s.contains(RegExp(r'\s'))) return null;
  final hadScheme = s.contains('://');
  if (!hadScheme) s = 'http://$s';
  final Uri u;
  try {
    u = Uri.parse(s);
  } catch (_) {
    return null;
  }
  final scheme = u.scheme.toLowerCase();
  if (scheme != 'http' && scheme != 'https') return null;
  if (u.userInfo.isNotEmpty || u.hasQuery || u.hasFragment) return null;
  final host = u.host.toLowerCase();
  if (host.isEmpty) return null;
  final ip = _ipv4Re.firstMatch(host);
  if (ip != null) {
    for (var i = 1; i <= 4; i++) {
      if (int.parse(ip.group(i)!) > 255) return null;
    }
  } else if (!_hostRe.hasMatch(host) || RegExp(r'^[\d.]+$').hasMatch(host)) {
    return null;
  }
  var path = u.path;
  while (path.endsWith('/')) {
    path = path.substring(0, path.length - 1);
  }
  if (path.isNotEmpty && path != _apiPath) return null;
  // Uri.parse bỏ cổng mặc định của giao thức; chỉ thêm 8080 khi người dùng không ghi cả giao thức lẫn cổng.
  final explicitPort = RegExp(r'^[a-zA-Z]+://[^/]*:(\d+)').firstMatch(s);
  int? port;
  if (explicitPort != null) {
    port = int.tryParse(explicitPort.group(1)!);
    if (port == null || port < 1 || port > 65535) return null;
  } else if (!hadScheme) {
    port = _defaultPort;
  }
  final defaultForScheme = scheme == 'https' ? 443 : 80;
  final portPart = (port == null || port == defaultForScheme) ? '' : ':$port';
  return '$scheme://$host$portPart$_apiPath';
}

/// Đọc danh sách máy chủ cài sẵn `Tên=địa chỉ;…` (SERVER_PRESETS). Bỏ qua mục sai định dạng; tên không bắt buộc.
List<({String label, String url})> parseServerPresets(String spec) {
  final out = <({String label, String url})>[];
  for (final part in spec.split(';')) {
    final p = part.trim();
    if (p.isEmpty) continue;
    final eq = p.lastIndexOf('=');
    final label = eq > 0 ? p.substring(0, eq).trim() : '';
    final url = normalizeServerUrl(eq >= 0 ? p.substring(eq + 1) : p);
    if (url == null || out.any((o) => o.url == url)) continue;
    out.add((label: label.length > 40 ? label.substring(0, 40) : label, url: url));
  }
  return out;
}

/// Sổ địa chỉ máy chủ: nhiều địa chỉ (IP hoặc tên máy) đặt tên theo nơi làm việc, lưu lịch sử,
/// tự thử địa chỉ khác khi địa chỉ đang dùng không phản hồi. Chỉ phía ứng dụng, không đổi gì ở máy chủ.
class ServerBook extends ChangeNotifier {
  ServerBook({
    required String builtInUrl,
    this.enabled = true,
    String presets = '',
    String defaultServer = '',
    Future<String?> Function()? read,
    Future<void> Function(String json)? write,
    DateTime Function()? clock,
  })  : _read = read ?? prefs.readServerPrefs,
        _write = write ?? prefs.writeServerPrefs,
        _clock = clock ?? DateTime.now,
        _presets = parseServerPresets(presets) {
    final b = normalizeServerUrl(builtInUrl);
    _builtInUrl = b ?? builtInUrl;
    _entries.add(ServerEntry(url: _builtInUrl, builtIn: true));
    _applyPresets();
    _defaultUrl = _resolveDefault(defaultServer) ?? _builtInUrl;
    _ensureDefaultEntry();
    _activeUrl = _defaultUrl;
  }

  /// Máy chủ mặc định: địa chỉ, hoặc tên của một máy chủ cài sẵn (vd. "VB Floor 10"). Rỗng / sai -> null.
  String? _resolveDefault(String spec) {
    final s = spec.trim();
    if (s.isEmpty) return null;
    for (final p in _presets) {
      if (p.label.isNotEmpty && p.label.toLowerCase() == s.toLowerCase()) return p.url;
    }
    final one = parseServerPresets(s);
    return one.isEmpty ? null : one.first.url;
  }

  /// Máy chủ mặc định luôn có trong sổ và không xoá được (giống địa chỉ cài sẵn).
  void _ensureDefaultEntry() {
    if (find(_defaultUrl) != null) return;
    var label = '';
    for (final p in _presets) {
      if (p.url == _defaultUrl) label = p.label;
    }
    _entries.add(ServerEntry(url: _defaultUrl, label: label, addedAt: _clock()));
  }

  /// Máy chủ mặc định của bản cài hiện tại (DEFAULT_SERVER / tệp cấu hình cạnh ứng dụng; không có thì API_BASE_URL).
  String get defaultUrl => _defaultUrl;
  late final String _defaultUrl;

  final List<({String label, String url})> _presets;

  /// Địa chỉ cài sẵn đã từng thêm vào sổ: không thêm lại sau khi người dùng xoá.
  final Set<String> _presetsApplied = {};

  /// Thêm các máy chủ cài sẵn chưa từng thêm; đặt tên cho địa chỉ cài sẵn chính nếu chưa có tên.
  bool _applyPresets() {
    var changed = false;
    for (final p in _presets) {
      if (_presetsApplied.contains(p.url)) continue;
      _presetsApplied.add(p.url);
      final e = find(p.url);
      if (e == null) {
        if (_entries.length >= maxEntries) continue;
        _entries.add(ServerEntry(url: p.url, label: p.label, addedAt: _clock()));
      } else if (e.label.trim().isEmpty && p.label.isNotEmpty) {
        e.label = p.label;
      } else {
        continue;
      }
      changed = true;
    }
    return changed;
  }

  /// Sổ chỉ nằm trong bộ nhớ (không đọc/ghi tệp) và tắt giao diện chọn máy chủ: dùng cho Web và test cũ.
  ServerBook.memory(String builtInUrl) : this(builtInUrl: builtInUrl, enabled: false, read: () async => null, write: (_) async {});

  static const maxEntries = 20;

  /// false trên Web (dùng cùng địa chỉ với trang) để không hiện mục chọn máy chủ.
  final bool enabled;
  final Future<String?> Function() _read;
  final Future<void> Function(String json) _write;
  final DateTime Function() _clock;
  late final String _builtInUrl;
  final List<ServerEntry> _entries = [];
  late String _activeUrl;

  String get activeUrl => _activeUrl;
  ServerEntry get active => _entries.firstWhere((e) => e.url == _activeUrl, orElse: () => _entries.first);

  /// Đang dùng trước, rồi theo lần dùng/kết nối được gần nhất; địa chỉ cài sẵn cuối nếu chưa dùng.
  List<ServerEntry> get entries {
    final list = [..._entries];
    DateTime key(ServerEntry e) => _latest(e.lastUsedAt, e.lastOkAt) ?? e.addedAt;
    list.sort((a, b) {
      if (a.url == _activeUrl) return -1;
      if (b.url == _activeUrl) return 1;
      return key(b).compareTo(key(a));
    });
    return List.unmodifiable(list);
  }

  static DateTime? _latest(DateTime? a, DateTime? b) {
    if (a == null) return b;
    if (b == null) return a;
    return a.isAfter(b) ? a : b;
  }

  ServerEntry? find(String url) {
    for (final e in _entries) {
      if (e.url == url) return e;
    }
    return null;
  }

  /// Đọc sổ đã lưu. Địa chỉ cài sẵn của bản build hiện tại luôn có mặt (bản build mới có thể đổi địa chỉ này).
  Future<void> load() async {
    if (!enabled) return;
    String? raw;
    try {
      raw = await _read();
    } catch (_) {
      raw = null;
    }
    if (raw == null || raw.isEmpty) return;
    try {
      final j = jsonDecode(raw);
      if (j is! Map) return;
      final loaded = <ServerEntry>[];
      for (final x in (j['servers'] as List? ?? const [])) {
        final e = ServerEntry.fromJson(x);
        if (e == null || loaded.any((o) => o.url == e.url)) continue;
        loaded.add(e);
      }
      String? oldBuiltIn;
      for (final e in loaded) {
        if (e.builtIn) oldBuiltIn = e.url;
      }
      final built = _entries.first;
      _entries
        ..clear()
        ..addAll(loaded.map((e) {
          // Địa chỉ cài sẵn cũ (từ bản build trước) trở thành địa chỉ thường, xoá được.
          if (e.url == _builtInUrl && !e.builtIn) return _copy(e, builtIn: true);
          if (e.url != _builtInUrl && e.builtIn) return _copy(e, builtIn: false);
          return e;
        }));
      if (!_entries.any((e) => e.url == _builtInUrl)) _entries.add(built);
      _ensureDefaultEntry();
      final a = normalizeServerUrl(j['active']?.toString() ?? '');
      _activeUrl = (a != null && find(a) != null) ? a : _defaultUrl;
      _presetsApplied
        ..clear()
        ..addAll((j['presetsApplied'] as List? ?? const []).map((e) => e.toString()));
      var changed = _applyPresets();
      // Bản cài đổi máy chủ mặc định (vd. chuyển sang máy chủ VB Floor 10): dùng máy chủ mới một lần ở lần mở đầu tiên;
      // sau đó người dùng vẫn tự chọn máy chủ khác được. Tệp cũ (0.2.1) chưa có defaultApplied: lấy địa chỉ cài sẵn cũ.
      final prevDefault = normalizeServerUrl(j['defaultApplied']?.toString() ?? '') ?? oldBuiltIn;
      if (prevDefault != _defaultUrl) {
        _activeUrl = _defaultUrl;
        changed = true;
      }
      if (changed) {
        await _save();
      } else {
        notifyListeners();
      }
    } catch (_) {
      // Tệp hỏng: giữ địa chỉ cài sẵn, lần lưu sau sẽ ghi đè.
    }
  }

  ServerEntry _copy(ServerEntry e, {required bool builtIn}) => ServerEntry(
        url: e.url,
        label: e.label,
        builtIn: builtIn,
        addedAt: e.addedAt,
        lastUsedAt: e.lastUsedAt,
        lastCheckedAt: e.lastCheckedAt,
        lastOk: e.lastOk,
        lastOkAt: e.lastOkAt,
        lastVersion: e.lastVersion,
        useCount: e.useCount,
      );

  Future<void> _save() async {
    notifyListeners();
    if (!enabled) return;
    try {
      await _write(jsonEncode({
        'version': 1,
        'active': _activeUrl,
        'servers': _entries.map((e) => e.toJson()).toList(),
        'presetsApplied': _presetsApplied.toList(),
        'defaultApplied': _defaultUrl,
      }));
    } catch (e) {
      debugPrint('save server list failed: $e');
    }
  }

  /// Thêm địa chỉ. Ném [FormatException] nếu sai định dạng, [StateError] nếu trùng hoặc đã đủ [maxEntries].
  Future<ServerEntry> add(String input, {String label = ''}) async {
    final url = normalizeServerUrl(input);
    if (url == null) throw const FormatException('INVALID_ADDRESS');
    if (find(url) != null) throw StateError('DUPLICATE');
    if (_entries.length >= maxEntries) throw StateError('LIMIT');
    final e = ServerEntry(url: url, label: label.trim(), addedAt: _clock());
    _entries.add(e);
    await _save();
    return e;
  }

  /// Sửa tên / địa chỉ. Địa chỉ cài sẵn chỉ đổi được tên.
  Future<ServerEntry> update(String url, {required String input, required String label}) async {
    final e = find(url);
    if (e == null) throw StateError('NOT_FOUND');
    final next = normalizeServerUrl(input);
    if (next == null) throw const FormatException('INVALID_ADDRESS');
    if (next == url || e.builtIn || isLocked(url)) {
      e.label = label.trim();
      await _save();
      return e;
    }
    if (find(next) != null) throw StateError('DUPLICATE');
    // Địa chỉ khác là máy chủ khác: lịch sử kết nối không còn đúng nên bắt đầu lại.
    final n = ServerEntry(url: next, label: label.trim(), addedAt: e.addedAt);
    _entries[_entries.indexOf(e)] = n;
    if (_activeUrl == url) _activeUrl = next;
    await _save();
    return n;
  }

  /// Địa chỉ không xoá được: địa chỉ cài sẵn (API_BASE_URL) và máy chủ mặc định của bản cài.
  bool isLocked(String url) => url == _builtInUrl || url == _defaultUrl;

  /// Xoá địa chỉ (trừ địa chỉ cài sẵn / mặc định). Xoá địa chỉ đang dùng thì quay về máy chủ mặc định.
  Future<void> remove(String url) async {
    final e = find(url);
    if (e == null || isLocked(url)) return;
    _entries.remove(e);
    if (_activeUrl == url) _activeUrl = _defaultUrl;
    await _save();
  }

  Future<void> select(String url) async {
    if (find(url) == null) throw StateError('NOT_FOUND');
    _activeUrl = url;
    await _save();
  }

  Future<void> recordCheck(String url, ProbeResult r) async {
    final e = find(url);
    if (e == null) return;
    final now = _clock();
    e.lastCheckedAt = now;
    e.lastOk = r.ok;
    if (r.ok) {
      e.lastOkAt = now;
      if (r.version != null) e.lastVersion = r.version;
    }
    await _save();
  }

  /// Gọi sau khi đăng nhập thành công: ghi nhận lần dùng và đánh dấu kết nối được.
  Future<void> recordLogin(String url) async {
    final e = find(url);
    if (e == null) return;
    final now = _clock();
    e.lastUsedAt = now;
    e.lastCheckedAt = now;
    e.lastOk = true;
    e.lastOkAt = now;
    e.useCount++;
    await _save();
  }

  /// Thử lần lượt các địa chỉ khác (kết nối được gần nhất trước); trả về địa chỉ đầu tiên phản hồi, hoặc null.
  Future<ServerEntry?> findReachable(http.Client client, {String? except, Duration timeout = const Duration(seconds: 4)}) async {
    final candidates = entries.where((e) => e.url != except).toList()
      ..sort((a, b) => (b.lastOkAt ?? DateTime(1970)).compareTo(a.lastOkAt ?? DateTime(1970)));
    for (final e in candidates) {
      final r = await probeServer(client, e.url, timeout: timeout);
      await recordCheck(e.url, r);
      if (r.ok) return e;
    }
    return null;
  }
}

/// Kiểm tra một địa chỉ có phải máy chủ Procurement 360 đang chạy không.
/// Gọi GET /health (ở gốc, trả {status: ok, version}); nếu không có (vd. qua nginx chỉ mở /api)
/// thì gọi GET /api/v1/auth/sso/config (công khai, không cần đăng nhập). Không gửi thông tin đăng nhập.
Future<ProbeResult> probeServer(http.Client client, String apiUrl, {Duration timeout = const Duration(seconds: 4)}) async {
  final root = apiUrl.endsWith(_apiPath) ? apiUrl.substring(0, apiUrl.length - _apiPath.length) : apiUrl;
  var reachable = false;
  try {
    final r = await client.get(Uri.parse('$root/health')).timeout(timeout);
    reachable = true;
    if (r.statusCode == 200) {
      final j = jsonDecode(utf8.decode(r.bodyBytes));
      if (j is Map && j['status'] == 'ok') return ProbeResult(true, version: j['version']?.toString());
    }
  } on TimeoutException {
    return const ProbeResult(false, error: 'TIMEOUT');
  } catch (_) {
    // Lỗi mạng hoặc không phải JSON: thử đường thứ hai bên dưới.
  }
  try {
    final r = await client.get(Uri.parse('$apiUrl/auth/sso/config')).timeout(timeout);
    if (r.statusCode == 200) {
      final j = jsonDecode(utf8.decode(r.bodyBytes));
      if (j is Map && j.containsKey('enabled')) return const ProbeResult(true);
    }
    return const ProbeResult(false, error: 'NOT_VBP');
  } on TimeoutException {
    return const ProbeResult(false, error: 'TIMEOUT');
  } catch (_) {
    return ProbeResult(false, error: reachable ? 'NOT_VBP' : 'NETWORK_ERROR');
  }
}
