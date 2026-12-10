import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/core/server_book.dart';
import 'package:vietbank_procurement_360/main.dart';

const t14 = 'http://172.31.5.40:8080/api/v1';
const t17 = 'http://10.20.17.5:8080/api/v1';

/// Mạng giả lập: chỉ các máy trong [up] trả lời /health; máy khác lỗi mạng.
MockClient network(Set<String> up, {List<String>? calls}) => MockClient((req) async {
      calls?.add('${req.method} ${req.url}');
      final host = '${req.url.host}:${req.url.port}';
      if (!up.contains(host)) throw http.ClientException('Connection refused');
      final path = req.url.path;
      if (path == '/health') return http.Response(jsonEncode({'status': 'ok', 'version': '0.2.1'}), 200);
      if (path == '/api/v1/auth/sso/config') return http.Response(jsonEncode({'enabled': false}), 200);
      if (path == '/api/v1/auth/login') {
        return http.Response(
          jsonEncode({
            'accessToken': 'a',
            'refreshToken': 'r' * 30,
            'expiresIn': 900,
            'user': {
              'id': 'u1',
              'username': 'manager',
              'fullName': 'Tran Thi Binh',
              'email': 'm@x',
              'roles': ['MANAGER'],
              'permissions': {'dashboard.read': 'all'},
              'mustChangePassword': false,
            },
          }),
          200,
        );
      }
      return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': 'x'}}), 404);
    });

class MemPrefs {
  String? data;
  Future<String?> read() async => data;
  Future<void> write(String j) async => data = j;
}

ServerBook book(MemPrefs p, {String builtIn = t14}) => ServerBook(builtInUrl: builtIn, read: p.read, write: p.write);

void main() {
  group('normalizeServerUrl', () {
    test('chấp nhận IP, IP:cổng, tên máy, URL đầy đủ', () {
      expect(normalizeServerUrl('172.31.5.40'), t14);
      expect(normalizeServerUrl(' 172.31.5.40:8080 '), t14);
      expect(normalizeServerUrl('172.31.5.40:9000'), 'http://172.31.5.40:9000/api/v1');
      expect(normalizeServerUrl('LAPTOP-Calvin'), 'http://laptop-calvin:8080/api/v1');
      expect(normalizeServerUrl('http://may-chu.vietbank.local:8080/'), 'http://may-chu.vietbank.local:8080/api/v1');
      expect(normalizeServerUrl('https://muasam.vietbank.local/api/v1'), 'https://muasam.vietbank.local/api/v1');
      expect(normalizeServerUrl('http://10.0.0.1'), 'http://10.0.0.1/api/v1');
      expect(normalizeServerUrl('http://10.0.0.1:80/api/v1/'), 'http://10.0.0.1/api/v1');
    });

    test('từ chối địa chỉ sai hoặc không an toàn', () {
      for (final bad in [
        '',
        '   ',
        '172.31.5',
        '300.1.1.1',
        '172.31.5.40:0',
        '172.31.5.40:70000',
        'ftp://172.31.5.40',
        'javascript:alert(1)',
        'http://user:pass@172.31.5.40:8080',
        'http://172.31.5.40:8080/khac',
        'http://172.31.5.40:8080/api/v1?x=1',
        'http://172.31.5.40:8080/#a',
        'may chu',
        'http://-bad-.local',
      ]) {
        expect(normalizeServerUrl(bad), isNull, reason: bad);
      }
    });
  });

  group('ServerBook', () {
    test('thêm, đặt tên, chọn, lưu và đọc lại (lịch sử giữ nguyên)', () async {
      final p = MemPrefs();
      final b = book(p);
      await b.load();
      expect(b.entries.single.builtIn, isTrue);
      await b.update(t14, input: '172.31.5.40', label: 'Vietbank T14');
      final e = await b.add('10.20.17.5', label: 'BGT T17');
      expect(e.url, t17);
      await b.select(t17);
      await b.recordLogin(t17);
      await b.recordLogin(t17);

      final b2 = book(p);
      await b2.load();
      expect(b2.activeUrl, t17);
      expect(b2.entries.map((e) => e.displayName), ['BGT T17', 'Vietbank T14']);
      final r = b2.find(t17)!;
      expect(r.useCount, 2);
      expect(r.lastOk, isTrue);
      expect(r.lastUsedAt, isNotNull);
    });

    test('trùng, sai định dạng, quá 20 địa chỉ bị từ chối', () async {
      final b = book(MemPrefs());
      expect(() => b.add('172.31.5.40:8080'), throwsStateError);
      expect(() => b.add('abc def'), throwsFormatException);
      for (var i = 1; i < ServerBook.maxEntries; i++) {
        await b.add('10.0.0.$i');
      }
      expect(() => b.add('10.0.1.1'), throwsStateError);
    });

    test('không xoá được địa chỉ cài sẵn; xoá địa chỉ đang dùng thì quay về cài sẵn', () async {
      final b = book(MemPrefs());
      await b.add('10.20.17.5');
      await b.select(t17);
      await b.remove(t14);
      expect(b.find(t14), isNotNull);
      await b.remove(t17);
      expect(b.find(t17), isNull);
      expect(b.activeUrl, t14);
    });

    test('sửa địa chỉ cài sẵn chỉ đổi tên; sửa địa chỉ khác thì xoá lịch sử cũ', () async {
      final b = book(MemPrefs());
      await b.update(t14, input: '1.2.3.4', label: 'Laptop');
      expect(b.find(t14)!.label, 'Laptop');
      expect(b.find('http://1.2.3.4:8080/api/v1'), isNull);
      await b.add('10.20.17.5');
      await b.recordLogin(t17);
      await b.select(t17);
      final n = await b.update(t17, input: '10.20.17.6', label: 'BGT');
      expect(n.useCount, 0);
      expect(b.activeUrl, 'http://10.20.17.6:8080/api/v1');
    });

    // 0.2.2: bản cài đổi máy chủ mặc định thì lần mở đầu tiên dùng máy chủ mới (trước đây giữ máy chủ cũ).
    test('bản build mới đổi địa chỉ cài sẵn: địa chỉ cũ thành địa chỉ thường, giữ lịch sử, chuyển sang địa chỉ mới', () async {
      final p = MemPrefs();
      final old = book(p);
      await old.recordLogin(t14);
      final b = book(p, builtIn: t17);
      await b.load();
      expect(b.find(t17)!.builtIn, isTrue);
      expect(b.find(t14)!.builtIn, isFalse);
      expect(b.find(t14)!.useCount, 1);
      expect(b.activeUrl, t17);
    });

    test('tệp lưu hỏng thì vẫn chạy với địa chỉ cài sẵn', () async {
      final p = MemPrefs()..data = '{not json';
      final b = book(p);
      await b.load();
      expect(b.activeUrl, t14);
      expect(b.entries, hasLength(1));
    });

    test('findReachable thử địa chỉ kết nối được gần nhất trước và ghi lịch sử', () async {
      final b = book(MemPrefs());
      await b.add('10.20.17.5', label: 'BGT T17');
      await b.add('10.9.9.9', label: 'Nha');
      final found = await b.findReachable(network({'10.20.17.5:8080'}), except: t14);
      expect(found?.url, t17);
      expect(b.find(t17)!.lastOk, isTrue);
      expect(b.find(t17)!.lastVersion, '0.2.1');
    });
  });

  group('Máy chủ cài sẵn (SERVER_PRESETS)', () {
    const spec = 'Vietbank T7/T14=172.31.5.40; BGT T17=172.16.62.14 ;sai=300.1.1.1;;172.16.62.14';
    const bgt = 'http://172.16.62.14:8080/api/v1';

    test('đọc danh sách, bỏ mục sai và trùng', () {
      final p = parseServerPresets(spec);
      expect(p.map((e) => e.url), [t14, bgt]);
      expect(p.map((e) => e.label), ['Vietbank T7/T14', 'BGT T17']);
    });

    test('lần đầu: đặt tên địa chỉ cài sẵn và thêm BGT T17; lưu lại được', () async {
      final prefs = MemPrefs();
      final b = ServerBook(builtInUrl: t14, presets: spec, read: prefs.read, write: prefs.write);
      await b.load();
      expect(b.find(t14)!.label, 'Vietbank T7/T14');
      expect(b.find(bgt)!.label, 'BGT T17');
      expect(b.find(bgt)!.builtIn, isFalse);
      await b.recordLogin(t14);
      final b2 = ServerBook(builtInUrl: t14, presets: spec, read: prefs.read, write: prefs.write);
      await b2.load();
      expect(b2.entries, hasLength(2));
    });

    test('người dùng đã xoá / đổi tên thì không thêm lại, không ghi đè tên', () async {
      final prefs = MemPrefs();
      final b = ServerBook(builtInUrl: t14, presets: spec, read: prefs.read, write: prefs.write);
      await b.load();
      await b.remove(bgt);
      await b.update(t14, input: '172.31.5.40', label: 'Văn phòng');
      final b2 = ServerBook(builtInUrl: t14, presets: spec, read: prefs.read, write: prefs.write);
      await b2.load();
      expect(b2.find(bgt), isNull);
      expect(b2.find(t14)!.label, 'Văn phòng');
    });

    test('bản cũ đã có sổ (chưa có presets): bản mới thêm máy chủ cài sẵn', () async {
      final prefs = MemPrefs();
      final old = book(prefs);
      await old.add('10.20.17.5', label: 'Cũ');
      final b = ServerBook(builtInUrl: t14, presets: spec, read: prefs.read, write: prefs.write);
      await b.load();
      expect(b.find(bgt), isNotNull);
      expect(b.find(t17), isNotNull);
      expect(jsonDecode(prefs.data!)['presetsApplied'], containsAll([t14, bgt]));
    });
  });

  group('probeServer', () {
    test('ok qua /health, có phiên bản', () async {
      final r = await probeServer(network({'172.31.5.40:8080'}), t14);
      expect(r.ok, isTrue);
      expect(r.version, '0.2.1');
    });

    test('lỗi mạng', () async {
      final r = await probeServer(network({}), t14);
      expect(r.ok, isFalse);
      expect(r.error, 'NETWORK_ERROR');
    });

    test('máy trả lời nhưng không phải Procurement 360', () async {
      final r = await probeServer(MockClient((_) async => http.Response('<html>router</html>', 200)), t14);
      expect(r.ok, isFalse);
      expect(r.error, 'NOT_VBP');
    });

    test('không có /health (qua nginx) thì dùng /api/v1/auth/sso/config', () async {
      final c = MockClient((req) async => req.url.path == '/api/v1/auth/sso/config'
          ? http.Response(jsonEncode({'enabled': true}), 200)
          : http.Response('not found', 404));
      expect((await probeServer(c, t14)).ok, isTrue);
    });
  });

  group('AppState', () {
    test('không đổi máy chủ khi đang đăng nhập', () async {
      final b = book(MemPrefs());
      await b.add('10.20.17.5');
      final s = AppState(ApiClient(client: network({'172.31.5.40:8080'}), baseUrl: t14), servers: b);
      await s.login('manager', 'x');
      expect(() => s.switchServer(t17), throwsStateError);
      expect(s.api.baseUrl, t14);
      expect(b.find(t14)!.useCount, 1);
    });
  });

  group('Màn hình đăng nhập', () {
    Future<AppState> pump(WidgetTester tester, Set<String> up) async {
      final b = book(MemPrefs());
      await b.update(t14, input: '172.31.5.40', label: 'Vietbank T14');
      await b.add('10.20.17.5', label: 'BGT T17');
      final s = AppState(ApiClient(client: network(up), baseUrl: t14), servers: b);
      await tester.pumpWidget(VbpApp(state: s, splashDuration: Duration.zero));
      await tester.pumpAndSettle();
      return s;
    }

    testWidgets('máy chủ cũ không phản hồi: tự chuyển sang địa chỉ đã lưu kết nối được', (tester) async {
      final s = await pump(tester, {'10.20.17.5:8080'});
      expect(s.servers.activeUrl, t17);
      expect(s.api.baseUrl, t17);
      expect(find.byKey(const Key('server-switch-notice')), findsOneWidget);
      expect(find.textContaining('BGT T17'), findsWidgets);
    });

    testWidgets('máy chủ đang dùng phản hồi: giữ nguyên', (tester) async {
      final s = await pump(tester, {'172.31.5.40:8080', '10.20.17.5:8080'});
      expect(s.servers.activeUrl, t14);
      expect(find.byKey(const Key('server-switch-notice')), findsNothing);
      expect(find.text('Máy chủ: Vietbank T14'), findsOneWidget);
    });

    testWidgets('thêm máy chủ mới qua hộp thoại, kiểm tra kết nối rồi lưu', (tester) async {
      final s = await pump(tester, {'172.31.5.40:8080', '192.168.1.50:8080'});
      await tester.tap(find.byKey(const Key('server-change')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('server-add')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('server-label')), 'Nhà');
      await tester.enterText(find.byKey(const Key('server-address')), '192.168.1.50');
      await tester.tap(find.byKey(const Key('server-save')));
      await tester.pumpAndSettle();
      final e = s.servers.find('http://192.168.1.50:8080/api/v1');
      expect(e, isNotNull);
      expect(e!.label, 'Nhà');
      expect(e.lastOk, isTrue);
    });

    testWidgets('địa chỉ không kết nối được: phải bấm "Vẫn lưu"', (tester) async {
      final s = await pump(tester, {'172.31.5.40:8080'});
      await tester.tap(find.byKey(const Key('server-change')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('server-add')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('server-address')), '10.1.1.1');
      await tester.tap(find.byKey(const Key('server-save')));
      await tester.pumpAndSettle();
      expect(s.servers.find('http://10.1.1.1:8080/api/v1'), isNull);
      expect(find.byKey(const Key('server-probe-result')), findsOneWidget);
      expect(find.text('Vẫn lưu'), findsOneWidget);
      await tester.tap(find.byKey(const Key('server-save')));
      await tester.pumpAndSettle();
      expect(s.servers.find('http://10.1.1.1:8080/api/v1')!.lastOk, isFalse);
    });

    testWidgets('địa chỉ sai định dạng báo lỗi, không lưu', (tester) async {
      final s = await pump(tester, {'172.31.5.40:8080'});
      await tester.tap(find.byKey(const Key('server-change')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('server-add')));
      await tester.pumpAndSettle();
      await tester.enterText(find.byKey(const Key('server-address')), '300.1.1.1');
      await tester.tap(find.byKey(const Key('server-save')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('server-edit-error')), findsOneWidget);
      expect(s.servers.entries, hasLength(2));
    });

    testWidgets('chọn máy chủ khác trong danh sách', (tester) async {
      final s = await pump(tester, {'172.31.5.40:8080', '10.20.17.5:8080'});
      await tester.tap(find.byKey(const Key('server-change')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('BGT T17'));
      await tester.pumpAndSettle();
      expect(s.servers.activeUrl, t17);
      expect(s.api.baseUrl, t17);
      expect(find.text('Máy chủ: BGT T17'), findsOneWidget);
    });

    testWidgets('Web / bản cũ (sổ tắt): không hiện mục máy chủ', (tester) async {
      final s = AppState(ApiClient(client: network({'172.31.5.40:8080'}), baseUrl: t14));
      await tester.pumpWidget(VbpApp(state: s, splashDuration: Duration.zero));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('server-tile')), findsNothing);
    });
  });
}
