import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/core/credential_vault.dart';
import 'package:vietbank_procurement_360/core/server_book.dart';
import 'package:vietbank_procurement_360/core/site_config.dart';
import 'package:vietbank_procurement_360/main.dart';

// Địa chỉ giả lập (TEST-NET), không phải IP thật của Vietbank.
const t14 = 'http://172.31.5.40:8080/api/v1';
const f10 = 'http://192.0.2.10:8080/api/v1';
const bgt = 'http://172.16.62.14:8080/api/v1';

class MemPrefs {
  String? data;
  Future<String?> read() async => data;
  Future<void> write(String j) async => data = j;
}

/// Máy chủ giả lập: [allowRemember] = chính sách ghi nhớ; [password] = mật khẩu đúng; [mustChange] = mật khẩu tạm.
MockClient server({bool? allowRemember = true, String password = 'Dung@123456', bool mustChange = false, List<String>? calls}) =>
    MockClient((req) async {
      calls?.add('${req.method} ${req.url.path}');
      final path = req.url.path;
      if (path == '/health') return http.Response(jsonEncode({'status': 'ok', 'version': '0.2.2'}), 200);
      if (path == '/api/v1/auth/sso/config') return http.Response(jsonEncode({'enabled': false}), 200);
      if (path == '/api/v1/auth/login-options') {
        if (allowRemember == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': 'x'}}), 404);
        return http.Response(jsonEncode({'rememberPasswordAllowed': allowRemember}), 200);
      }
      if (path == '/api/v1/auth/login') {
        final b = jsonDecode(req.body) as Map;
        if (b['password'] != password) {
          return http.Response(jsonEncode({'error': {'code': 'INVALID_CREDENTIALS', 'message': 'Sai'}}), 401);
        }
        return http.Response(
          jsonEncode({
            'accessToken': 'a',
            'refreshToken': 'r' * 30,
            'expiresIn': 900,
            'user': {
              'id': 'u1', 'username': b['username'], 'fullName': 'Tran Thi Binh', 'email': 'm@x',
              'roles': ['MANAGER'], 'permissions': {'dashboard.read': 'all'}, 'mustChangePassword': mustChange,
            },
          }),
          200,
        );
      }
      if (path == '/api/v1/auth/change-password') return http.Response('', 204);
      if (path == '/api/v1/auth/logout') return http.Response('', 204);
      return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': 'x'}}), 404);
    });

void main() {
  group('Máy chủ mặc định (VB Floor 10)', () {
    ServerBook mk(MemPrefs p, {String builtIn = t14, String presets = '', String def = ''}) =>
        ServerBook(builtInUrl: builtIn, presets: presets, defaultServer: def, read: p.read, write: p.write);

    test('mặc định theo tên máy chủ cài sẵn: dùng ngay lần đầu, có tên, không xoá được', () async {
      final b = mk(MemPrefs(), presets: 'VB Floor 10=192.0.2.10;BGT T17=172.16.62.14', def: 'vb floor 10');
      await b.load();
      expect(b.defaultUrl, f10);
      expect(b.activeUrl, f10);
      expect(b.find(f10)!.label, 'VB Floor 10');
      expect(b.isLocked(f10), isTrue);
      await b.remove(f10);
      expect(b.find(f10), isNotNull);
      // sửa máy chủ mặc định: chỉ đổi tên, không đổi địa chỉ
      await b.update(f10, input: '10.0.0.1', label: 'Tầng 10');
      expect(b.find(f10)!.label, 'Tầng 10');
      expect(b.find('http://10.0.0.1:8080/api/v1'), isNull);
    });

    test('mặc định ghi bằng địa chỉ (không có trong danh sách cài sẵn) vẫn được thêm và dùng', () async {
      final b = mk(MemPrefs(), def: '192.0.2.10');
      expect(b.activeUrl, f10);
      expect(b.entries.map((e) => e.url), containsAll([t14, f10]));
    });

    test('mặc định sai định dạng: dùng API_BASE_URL như cũ', () async {
      final b = mk(MemPrefs(), def: 'không phải địa chỉ');
      expect(b.defaultUrl, t14);
      expect(b.activeUrl, t14);
    });

    test('mở lại cùng bản cài: giữ máy chủ người dùng đã chọn', () async {
      final p = MemPrefs();
      final a = mk(p, presets: 'VB Floor 10=192.0.2.10', def: 'VB Floor 10');
      await a.load();
      await a.select(t14);
      final again = mk(p, presets: 'VB Floor 10=192.0.2.10', def: 'VB Floor 10');
      await again.load();
      expect(again.activeUrl, t14);
    });

    test('nâng cấp từ 0.2.1 (tệp chưa có defaultApplied) sang bản có mặc định VB Floor 10: chuyển sang VB Floor 10 một lần', () async {
      final p = MemPrefs()
        ..data = jsonEncode({
          'version': 1,
          'active': bgt,
          'servers': [
            {'url': t14, 'label': 'Vietbank T7/T14', 'builtIn': true, 'addedAt': '2026-12-09T00:00:00.000', 'useCount': 3},
            {'url': bgt, 'label': 'BGT T17', 'builtIn': false, 'addedAt': '2026-12-09T00:00:00.000', 'useCount': 1},
          ],
          'presetsApplied': [bgt],
        });
      final b = mk(p, presets: 'VB Floor 10=192.0.2.10;BGT T17=172.16.62.14', def: 'VB Floor 10');
      await b.load();
      expect(b.activeUrl, f10);
      expect(b.find(t14)!.useCount, 3, reason: 'lịch sử cũ giữ nguyên');
      expect(b.find(bgt), isNotNull);
      expect(jsonDecode(p.data!)['defaultApplied'], f10);
      // người dùng tự chọn lại BGT, mở lại: không bị kéo về VB Floor 10 nữa
      await b.select(bgt);
      final again = mk(p, presets: 'VB Floor 10=192.0.2.10;BGT T17=172.16.62.14', def: 'VB Floor 10');
      await again.load();
      expect(again.activeUrl, bgt);
    });

    test('IT đổi IP máy chủ tầng 10 (cài lại với /SERVER mới): máy chủ mới được thêm và dùng', () async {
      final p = MemPrefs();
      final a = mk(p, presets: 'VB Floor 10=192.0.2.10', def: 'VB Floor 10');
      await a.load();
      await a.recordLogin(f10);
      final b = mk(p, presets: 'VB Floor 10=192.0.2.20', def: 'VB Floor 10');
      await b.load();
      expect(b.activeUrl, 'http://192.0.2.20:8080/api/v1');
      expect(b.find(f10), isNotNull, reason: 'địa chỉ cũ còn trong sổ, người dùng tự xoá được');
      expect(b.isLocked(f10), isFalse);
    });
  });

  group('SiteConfig (tệp vbp360_site.json cạnh ứng dụng)', () {
    test('đọc tệp hợp lệ, có BOM của Notepad', () {
      final c = SiteConfig.parse('﻿{"presets": "VB Floor 10=192.0.2.10", "default": "VB Floor 10"}');
      expect(c.presets, 'VB Floor 10=192.0.2.10');
      expect(c.defaultServer, 'VB Floor 10');
    });

    test('tệp hỏng / sai kiểu: bỏ qua, ứng dụng vẫn mở', () {
      expect(SiteConfig.parse('{hỏng').presets, '');
      expect(SiteConfig.parse('[1,2]').defaultServer, '');
      expect(SiteConfig.parse('{"presets": 5}').presets, '');
      expect(SiteConfig.parse(null).presets, '');
    });

    test('gộp với cấu hình lúc build: tệp đứng trước và thắng phần mặc định', () {
      const build = SiteConfig(presets: 'BGT T17=172.16.62.14', defaultServer: 'BGT T17');
      final m = SiteConfig.parse('{"presets": "VB Floor 10=192.0.2.10", "default": "VB Floor 10"}').mergedOver(build);
      expect(m.presets, 'VB Floor 10=192.0.2.10;BGT T17=172.16.62.14');
      expect(m.defaultServer, 'VB Floor 10');
      expect(const SiteConfig().mergedOver(build).defaultServer, 'BGT T17');
    });
  });

  group('CredentialVault', () {
    test('lưu / đọc theo từng máy chủ, không lẫn', () async {
      final store = MemorySecretStore();
      final v = CredentialVault(store: store, supported: true);
      await v.save(f10, 'manager', 'Dung@123456');
      expect((await v.load(f10))!.password, 'Dung@123456');
      expect(await v.load(t14), isNull);
      expect(store.data.keys.single, startsWith('vbp360.cred.'));
      expect(store.data.keys.single.contains('192.0.2.10'), isFalse, reason: 'khoá không lộ địa chỉ dạng chữ thường');
    });

    test('hết hạn sau 30 ngày thì tự xoá', () async {
      var now = DateTime(2026, 12, 10);
      final store = MemorySecretStore();
      final v = CredentialVault(store: store, supported: true, clock: () => now);
      await v.save(f10, 'manager', 'p');
      now = now.add(const Duration(days: 29));
      expect(await v.load(f10), isNotNull);
      now = now.add(const Duration(days: 2));
      expect(await v.load(f10), isNull);
      expect(store.data, isEmpty);
    });

    test('không hỗ trợ (Web): không ghi gì', () async {
      final store = MemorySecretStore();
      final v = CredentialVault(store: store, supported: false);
      await v.save(f10, 'u', 'p');
      expect(store.data, isEmpty);
      expect(await v.load(f10), isNull);
    });
  });

  group('AppState ghi nhớ mật khẩu', () {
    Future<(AppState, MemorySecretStore)> mk(MockClient c) async {
      final store = MemorySecretStore();
      final s = AppState(ApiClient(client: c, baseUrl: f10), vault: CredentialVault(store: store, supported: true));
      return (s, store);
    }

    test('máy chủ cho phép + tick: lưu; đăng xuất vẫn giữ; đổi mật khẩu thì xoá', () async {
      final (s, store) = await mk(server());
      expect(await s.loadLoginOptions(), isTrue);
      await s.login('manager', 'Dung@123456', remember: true);
      expect((await s.savedCredential())!.username, 'manager');
      await s.logout();
      expect(await s.savedCredential(), isNotNull);
      await s.login('manager', 'Dung@123456', remember: true);
      await s.changePassword('Dung@123456', 'Moi@1234567');
      expect(store.data, isEmpty);
    });

    test('không tick: không lưu và xoá bản đã lưu trước đó', () async {
      final (s, store) = await mk(server());
      await s.loadLoginOptions();
      await s.login('manager', 'Dung@123456', remember: true);
      await s.logout(silent: true);
      await s.login('manager', 'Dung@123456');
      expect(store.data, isEmpty);
    });

    test('sai mật khẩu (mật khẩu đã lưu cũ): xoá bản đã lưu', () async {
      final (s, store) = await mk(server(password: 'MatKhauMoi@1'));
      await s.loadLoginOptions();
      await CredentialVault(store: store, supported: true).save(f10, 'manager', 'Cu@123456');
      await expectLater(s.login('manager', 'Cu@123456', remember: true), throwsA(isA<ApiException>()));
      expect(store.data, isEmpty);
    });

    test('mật khẩu tạm phải đổi ngay: không lưu', () async {
      final (s, store) = await mk(server(mustChange: true));
      await s.loadLoginOptions();
      await s.login('manager', 'Dung@123456', remember: true);
      expect(store.data, isEmpty);
    });

    test('máy chủ tắt tính năng (Admin / ATTT): không lưu và xoá mọi mật khẩu đã lưu trên máy', () async {
      final (s, store) = await mk(server(allowRemember: false));
      store.data['vbp360.cred.khac'] = 'x';
      expect(await s.loadLoginOptions(), isFalse);
      expect(store.data, isEmpty);
      await s.login('manager', 'Dung@123456', remember: true);
      expect(store.data, isEmpty);
    });

    test('máy chủ cũ chưa có API (404): ẩn ô, không xoá gì', () async {
      final (s, store) = await mk(server(allowRemember: null));
      store.data['vbp360.cred.khac'] = 'x';
      expect(await s.loadLoginOptions(), isFalse);
      expect(s.rememberPasswordAllowed, isFalse);
      expect(store.data, hasLength(1));
    });
  });

  group('Màn hình đăng nhập: ô Ghi nhớ mật khẩu', () {
    Future<(AppState, MemorySecretStore)> pump(WidgetTester tester, MockClient c, {SavedCredential? saved}) async {
      final store = MemorySecretStore();
      final vault = CredentialVault(store: store, supported: true);
      if (saved != null) await vault.save(f10, saved.username, saved.password);
      final p = MemPrefs();
      final b = ServerBook(builtInUrl: f10, presets: 'VB Floor 10=192.0.2.10', defaultServer: 'VB Floor 10', read: p.read, write: p.write);
      final s = AppState(ApiClient(client: c, baseUrl: f10), servers: b, vault: vault);
      await tester.pumpWidget(VbpApp(state: s, splashDuration: Duration.zero));
      await tester.pumpAndSettle();
      return (s, store);
    }

    testWidgets('máy chủ cho phép: hiện ô (song ngữ), đã lưu thì điền sẵn và tick; đăng nhập giữ bản lưu', (tester) async {
      final (s, store) = await pump(tester, server(), saved: const SavedCredential('manager', 'Dung@123456'));
      expect(find.byKey(const Key('login-remember')), findsOneWidget);
      expect(find.text('Ghi nhớ mật khẩu'), findsOneWidget);
      expect(find.text('Máy chủ: VB Floor 10'), findsOneWidget);
      final cb = tester.widget<CheckboxListTile>(find.byKey(const Key('login-remember')));
      expect(cb.value, isTrue);
      expect(tester.widget<TextField>(find.descendant(of: find.byKey(const Key('login-username')), matching: find.byType(TextField))).controller!.text, 'manager');
      await tester.tap(find.byKey(const Key('login-submit')));
      await tester.pumpAndSettle();
      expect(s.isLoggedIn, isTrue);
      expect(store.data, hasLength(1));
    });

    testWidgets('bỏ tick: xoá ngay mật khẩu đã lưu', (tester) async {
      final (_, store) = await pump(tester, server(), saved: const SavedCredential('manager', 'Dung@123456'));
      await tester.tap(find.byKey(const Key('login-remember')));
      await tester.pumpAndSettle();
      expect(store.data, isEmpty);
    });

    testWidgets('chưa lưu: tick rồi đăng nhập thì lưu', (tester) async {
      final (s, store) = await pump(tester, server());
      expect(tester.widget<CheckboxListTile>(find.byKey(const Key('login-remember'))).value, isFalse);
      await tester.enterText(find.byKey(const Key('login-username')), 'manager');
      await tester.enterText(find.byKey(const Key('login-password')), 'Dung@123456');
      await tester.tap(find.byKey(const Key('login-remember')));
      await tester.pump();
      await tester.tap(find.byKey(const Key('login-submit')));
      await tester.pumpAndSettle();
      expect(s.isLoggedIn, isTrue);
      expect(store.data, hasLength(1));
    });

    testWidgets('tiếng Anh: Remember password', (tester) async {
      final (s, _) = await pump(tester, server());
      s.setLocale('en');
      await tester.pumpAndSettle();
      expect(find.text('Remember password'), findsOneWidget);
    });

    testWidgets('máy chủ tắt tính năng: không hiện ô', (tester) async {
      await pump(tester, server(allowRemember: false));
      expect(find.byKey(const Key('login-remember')), findsNothing);
    });
  });
}
