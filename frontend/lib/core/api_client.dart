import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'config.dart';

class ApiException implements Exception {
  ApiException(this.status, this.code, this.message, [this.details]);
  final int status;
  final String code;
  final String message;
  final dynamic details;

  @override
  String toString() => '$code: $message';
}

/// HTTP client cho REST API: gắn Bearer token, tự làm mới access token 1 lần khi gặp 401.
class ApiClient {
  ApiClient({http.Client? client, String? baseUrl}) : _http = client ?? http.Client(), baseUrl = baseUrl ?? AppConfig.apiBaseUrl;

  final http.Client _http;

  /// HTTP client dùng chung (kiểm tra kết nối máy chủ dùng lại để test giả lập được).
  http.Client get httpClient => _http;

  /// Địa chỉ API đang dùng. Chỉ đổi khi chưa đăng nhập (AppState.switchServer), để token không gửi sang máy chủ khác.
  String baseUrl;
  String? accessToken;
  String? refreshToken;

  /// Gọi khi phiên hết hạn hoàn toàn (refresh thất bại) để UI chuyển về màn hình đăng nhập.
  void Function()? onSessionExpired;
  Future<bool>? _refreshing;

  Uri _uri(String path, [Map<String, dynamic>? query]) {
    final q = <String, String>{};
    query?.forEach((k, v) {
      if (v != null && v.toString().isNotEmpty) q[k] = v.toString();
    });
    return Uri.parse('$baseUrl$path').replace(queryParameters: q.isEmpty ? null : q);
  }

  Future<dynamic> get(String path, {Map<String, dynamic>? query}) => _send('GET', path, query: query);
  Future<dynamic> post(String path, [Object? body]) => _send('POST', path, body: body);
  Future<dynamic> patch(String path, Object body) => _send('PATCH', path, body: body);
  Future<dynamic> put(String path, Object body) => _send('PUT', path, body: body);
  Future<dynamic> delete(String path) => _send('DELETE', path);

  /// POST trả về văn bản thô (vd. tệp CSV xuất báo cáo) thay vì JSON.
  Future<String> postText(String path, Object body) async => (await _send('POST', path, body: body, raw: true)) as String;

  /// GET tệp nhị phân (vd. PDF phiếu trình ký). Tự làm mới token một lần khi hết hạn.
  Future<Uint8List> getBytes(String path, {bool retried = false}) async {
    final req = http.Request('GET', _uri(path));
    req.headers['accept'] = 'application/pdf, application/json';
    if (accessToken != null) req.headers['authorization'] = 'Bearer $accessToken';
    final http.Response res;
    try {
      res = await http.Response.fromStream(await _http.send(req).timeout(const Duration(seconds: 60)));
    } on TimeoutException {
      throw ApiException(0, 'TIMEOUT', 'Server did not respond in time');
    } catch (e) {
      throw ApiException(0, 'NETWORK_ERROR', 'Cannot reach the server');
    }
    if (res.statusCode == 401 && !retried && refreshToken != null && await _refresh()) return getBytes(path, retried: true);
    if (res.statusCode >= 400) {
      dynamic data;
      try {
        data = jsonDecode(utf8.decode(res.bodyBytes));
      } catch (_) {}
      final err = (data is Map && data['error'] is Map) ? data['error'] as Map : const {};
      throw ApiException(res.statusCode, (err['code'] ?? 'HTTP_${res.statusCode}').toString(), (err['message'] ?? 'Request failed').toString());
    }
    return res.bodyBytes;
  }

  /// Tải tệp lên (multipart/form-data). Trả về JSON của máy chủ.
  Future<dynamic> upload(String path, Map<String, String> fields, String filename, Uint8List bytes, {bool retried = false}) async {
    final req = http.MultipartRequest('POST', _uri(path))..fields.addAll(fields);
    req.files.add(http.MultipartFile.fromBytes('file', bytes, filename: filename));
    if (accessToken != null) req.headers['authorization'] = 'Bearer $accessToken';
    final http.Response res;
    try {
      res = await http.Response.fromStream(await _http.send(req).timeout(const Duration(seconds: 120)));
    } on TimeoutException {
      throw ApiException(0, 'TIMEOUT', 'Server did not respond in time');
    } catch (e) {
      throw ApiException(0, 'NETWORK_ERROR', 'Cannot reach the server');
    }
    if (res.statusCode == 401 && !retried && refreshToken != null && await _refresh()) return upload(path, fields, filename, bytes, retried: true);
    dynamic data;
    try {
      data = jsonDecode(utf8.decode(res.bodyBytes));
    } catch (_) {}
    if (res.statusCode >= 400) {
      final err = (data is Map && data['error'] is Map) ? data['error'] as Map : const {};
      throw ApiException(res.statusCode, (err['code'] ?? 'HTTP_${res.statusCode}').toString(), (err['message'] ?? 'Request failed').toString(), err['details']);
    }
    return data;
  }

  Future<dynamic> _send(String method, String path, {Object? body, Map<String, dynamic>? query, bool retried = false, bool raw = false}) async {
    final req = http.Request(method, _uri(path, query));
    req.headers['accept'] = raw ? 'text/csv, application/json' : 'application/json';
    if (body != null) {
      req.headers['content-type'] = 'application/json';
      req.body = jsonEncode(body);
    }
    if (accessToken != null) req.headers['authorization'] = 'Bearer $accessToken';
    final http.Response res;
    try {
      res = await http.Response.fromStream(await _http.send(req).timeout(const Duration(seconds: 30)));
    } on TimeoutException {
      throw ApiException(0, 'TIMEOUT', 'Server did not respond in time');
    } catch (e) {
      throw ApiException(0, 'NETWORK_ERROR', 'Cannot reach the server');
    }
    final text = utf8.decode(res.bodyBytes);
    dynamic data;
    try {
      data = text.isEmpty ? null : jsonDecode(text);
    } on FormatException {
      data = null;
    }
    final err = (data is Map && data['error'] is Map) ? data['error'] as Map : const {};
    // Chỉ làm mới token khi lỗi là token hết hạn/không hợp lệ (UNAUTHORIZED).
    // 401 nghiệp vụ như sai mật khẩu hiện tại (INVALID_CREDENTIALS) hay sai OTP không được làm mất phiên.
    final isAuthCall = path.startsWith('/auth/login') || path.startsWith('/auth/refresh');
    if (res.statusCode == 401 && err['code'] == 'UNAUTHORIZED' && !retried && !isAuthCall && refreshToken != null) {
      if (await _refresh()) return _send(method, path, body: body, query: query, retried: true, raw: raw);
      onSessionExpired?.call();
    }
    if (res.statusCode >= 400) {
      throw ApiException(
        res.statusCode,
        (err['code'] ?? 'HTTP_${res.statusCode}').toString(),
        (err['message'] ?? 'Request failed').toString(),
        err['details'],
      );
    }
    return raw ? text : data;
  }

  Future<bool> _refresh() {
    return _refreshing ??= () async {
      try {
        final res = await _http.post(
          _uri('/auth/refresh'),
          headers: {'content-type': 'application/json'},
          body: jsonEncode({'refreshToken': refreshToken}),
        );
        if (res.statusCode != 200) return false;
        final data = jsonDecode(utf8.decode(res.bodyBytes)) as Map<String, dynamic>;
        accessToken = data['accessToken'] as String;
        refreshToken = data['refreshToken'] as String;
        return true;
      } catch (_) {
        return false;
      } finally {
        _refreshing = null;
      }
    }();
  }
}
