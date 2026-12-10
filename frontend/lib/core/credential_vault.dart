import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Kho bí mật tối giản để thay bằng bộ nhớ trong khi test.
abstract class SecretStore {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
  Future<void> deleteAll();
}

/// Kho an toàn của hệ điều hành qua flutter_secure_storage:
/// Windows: dữ liệu mã hoá AES-GCM, khoá nằm trong Windows Credential Manager của tài khoản Windows đang đăng nhập;
/// Android: Android Keystore; iOS/macOS: Keychain (chỉ dùng khi máy đã mở khoá, không đồng bộ iCloud).
class PlatformSecretStore implements SecretStore {
  PlatformSecretStore()
      : _s = const FlutterSecureStorage(
          iOptions: IOSOptions(accessibility: KeychainAccessibility.unlocked_this_device, synchronizable: false),
          mOptions: MacOsOptions(accessibility: KeychainAccessibility.unlocked_this_device, synchronizable: false),
        );
  final FlutterSecureStorage _s;

  @override
  Future<String?> read(String key) => _s.read(key: key);
  @override
  Future<void> write(String key, String value) => _s.write(key: key, value: value);
  @override
  Future<void> delete(String key) => _s.delete(key: key);
  @override
  Future<void> deleteAll() => _s.deleteAll();
}

class MemorySecretStore implements SecretStore {
  final Map<String, String> data = {};
  @override
  Future<String?> read(String key) async => data[key];
  @override
  Future<void> write(String key, String value) async => data[key] = value;
  @override
  Future<void> delete(String key) async => data.remove(key);
  @override
  Future<void> deleteAll() async => data.clear();
}

class SavedCredential {
  const SavedCredential(this.username, this.password);
  final String username;
  final String password;
}

/// "Ghi nhớ mật khẩu": lưu tài khoản + mật khẩu của từng máy chủ trong kho an toàn của hệ điều hành, không bao giờ ở tệp thường.
/// Hết hạn sau [maxAge] (phải nhập lại). Web không hỗ trợ (trình duyệt không có kho an toàn tương đương).
class CredentialVault {
  CredentialVault({SecretStore? store, bool? supported, DateTime Function()? clock})
      : supported = supported ?? !kIsWeb,
        _store = store ?? ((supported ?? !kIsWeb) ? PlatformSecretStore() : MemorySecretStore()),
        _clock = clock ?? DateTime.now;

  /// Không hỗ trợ: không đọc / ghi gì, giao diện ẩn ô ghi nhớ.
  final bool supported;
  final SecretStore _store;
  final DateTime Function() _clock;

  static const maxAge = Duration(days: 30);
  static const _prefix = 'vbp360.cred.';

  static String keyFor(String serverUrl) => '$_prefix${base64Url.encode(utf8.encode(serverUrl)).replaceAll('=', '')}';

  Future<SavedCredential?> load(String serverUrl) async {
    if (!supported) return null;
    try {
      final raw = await _store.read(keyFor(serverUrl));
      if (raw == null) return null;
      final j = jsonDecode(raw);
      final at = j is Map ? DateTime.tryParse(j['savedAt']?.toString() ?? '') : null;
      if (j is! Map || at == null || j['u'] is! String || j['p'] is! String || _clock().difference(at) > maxAge) {
        await forget(serverUrl);
        return null;
      }
      return SavedCredential(j['u'] as String, j['p'] as String);
    } catch (e) {
      debugPrint('credential read failed: ${e.runtimeType}');
      return null;
    }
  }

  Future<void> save(String serverUrl, String username, String password) async {
    if (!supported) return;
    try {
      await _store.write(keyFor(serverUrl), jsonEncode({'u': username, 'p': password, 'savedAt': _clock().toIso8601String()}));
    } catch (e) {
      // Không ghi được kho an toàn (vd. máy thiếu Credential Manager): không lưu, không làm hỏng đăng nhập.
      debugPrint('credential save failed: ${e.runtimeType}');
    }
  }

  Future<void> forget(String serverUrl) async {
    if (!supported) return;
    try {
      await _store.delete(keyFor(serverUrl));
    } catch (_) {}
  }

  /// Xoá mọi mật khẩu đã lưu (khi máy chủ tắt tính năng theo chính sách).
  Future<void> forgetAll() async {
    if (!supported) return;
    try {
      await _store.deleteAll();
    } catch (_) {}
  }
}
