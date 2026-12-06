import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/core/format.dart';
import 'package:vietbank_procurement_360/core/i18n.dart';
import 'package:vietbank_procurement_360/main.dart';

/// Backend giả lập (MockClient) - kiểm thử UI không cần server thật.
MockClient fakeBackend({required List<String> calls}) {
  return MockClient((req) async {
    calls.add('${req.method} ${req.url.path}');
    final path = req.url.path.replaceFirst('/api/v1', '');
    if (path == '/auth/login') {
      final body = jsonDecode(req.body) as Map;
      if (body['password'] != 'Demo@Vbp360!2026') {
        return http.Response(
          jsonEncode({
            'error': {'code': 'INVALID_CREDENTIALS', 'message': 'Invalid username or password'},
          }),
          401,
        );
      }
      return http.Response(
        jsonEncode({
          'accessToken': 'a',
          'refreshToken': 'r' * 30,
          'expiresIn': 900,
          'user': {
            'id': 'u1',
            'username': 'manager',
            'fullName': 'Trần Thị Bình',
            'email': 'm@x',
            'roles': ['MANAGER'],
            'permissions': {'dashboard.read': 'all', 'pr.read': 'all', 'task.read': 'all', 'master.read': 'all', 'user.read': 'all'},
            'mustChangePassword': body['username'] == 'newuser',
            'preferredLanguage': 'vi',
          },
        }),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }
    if (path == '/auth/change-password') {
      final body = jsonDecode(req.body) as Map;
      if (body['currentPassword'] != 'Demo@Vbp360!2026') {
        return http.Response(
          jsonEncode({
            'error': {'code': 'INVALID_CREDENTIALS', 'message': 'Current password is incorrect'},
          }),
          401,
        );
      }
      return http.Response('', 204);
    }
    if (path == '/master/all') {
      return http.Response(jsonEncode({'departments': [], 'categories': [], 'currencies': [], 'projects': [], 'enums': {}}), 200);
    }
    if (path == '/dashboard/summary') {
      return http.Response.bytes(
        utf8.encode(
          jsonEncode({
            'pr': {
              'active': 25,
              'overdue': 7,
              'due_7d': 3,
              'pending_approval': 3,
              'closed_this_month': 2,
              'avg_progress': 41,
              'active_budget_vnd': '60073000000',
              'by_status': {'RFQ': 3, 'APPROVAL': 3},
              'by_priority': {},
              'by_category': [],
              'delay_by_responsibility': [],
              'upcoming_deadlines': [],
            },
            'tasks': {'open': 30, 'overdue': 10, 'due_48h': 4, 'mine_open': 0, 'workload': []},
          }),
        ),
        200,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
    }
    return http.Response(
      jsonEncode({
        'error': {'code': 'NOT_FOUND', 'message': 'nf'},
      }),
      404,
    );
  });
}

void main() {
  testWidgets('Splash -> Login shows branding & designer credit; wrong password shows error; login opens dashboard', (tester) async {
    tester.view.physicalSize = const Size(1440, 1000);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final calls = <String>[];
    final state = AppState(
      ApiClient(
        client: fakeBackend(calls: calls),
        baseUrl: 'http://test/api/v1',
      ),
    );
    await tester.pumpWidget(VbpApp(state: state, splashDuration: const Duration(milliseconds: 10)));
    expect(find.text('Designed by Calvin Tran'), findsOneWidget); // splash
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pumpAndSettle();

    expect(find.text('Đăng nhập'), findsWidgets);
    expect(find.text('Designed by Calvin Tran'), findsWidgets);
    expect(find.text('VIETBANK'), findsWidgets);

    // Validation phía client
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Vui lòng nhập thông tin'), findsNWidgets(2));

    await tester.enterText(find.byKey(const Key('login-username')), 'manager');
    await tester.enterText(find.byKey(const Key('login-password')), 'wrong');
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Sai tên đăng nhập hoặc mật khẩu.'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('login-password')), 'Demo@Vbp360!2026');
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();

    expect(find.textContaining('Tổng quan'), findsWidgets);
    expect(find.text('PR đang xử lý'), findsOneWidget);
    expect(find.text('25'), findsOneWidget);
    expect(find.text('60,1 tỷ'), findsOneWidget);
    expect(find.text('Designed by Calvin Tran'), findsWidgets); // sidebar + footer
    expect(calls, contains('GET /api/v1/dashboard/summary'));

    // Đổi ngôn ngữ sang tiếng Anh
    await tester.tap(find.text('EN'));
    await tester.pumpAndSettle();
    expect(find.text('Active PRs'), findsOneWidget);
  });

  testWidgets('Account that must change password is forced to the change-password screen, then signs in again', (tester) async {
    tester.view.physicalSize = const Size(1440, 1000);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final calls = <String>[];
    final state = AppState(
      ApiClient(
        client: fakeBackend(calls: calls),
        baseUrl: 'http://test/api/v1',
      ),
    );
    await tester.pumpWidget(VbpApp(state: state, splashDuration: const Duration(milliseconds: 10)));
    await tester.pump(const Duration(milliseconds: 50));
    await tester.pumpAndSettle();

    await tester.enterText(find.byKey(const Key('login-username')), 'newuser');
    await tester.enterText(find.byKey(const Key('login-password')), 'Demo@Vbp360!2026');
    await tester.tap(find.byKey(const Key('login-submit')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('pwd-forced')), findsOneWidget);
    expect(find.text('PR đang xử lý'), findsNothing); // không vào được Dashboard
    // Chưa đổi mật khẩu thì máy chủ chặn API nghiệp vụ (403): client không gọi dữ liệu chủ / menu (MN-8, bộ cài LAN).
    expect(calls, isNot(contains('GET /api/v1/master/all')));
    expect(calls, isNot(contains('GET /api/v1/navigation')));

    // Client kiểm tra chính sách và xác nhận
    await tester.enterText(find.byKey(const Key('pwd-current')), 'Demo@Vbp360!2026');
    await tester.enterText(find.byKey(const Key('pwd-new')), 'short');
    await tester.enterText(find.byKey(const Key('pwd-confirm')), 'other');
    await tester.tap(find.byKey(const Key('pwd-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Mật khẩu chưa đạt yêu cầu'), findsOneWidget);
    expect(find.text('Mật khẩu nhập lại không khớp'), findsOneWidget);
    expect(calls, isNot(contains('POST /api/v1/auth/change-password')));

    // Sai mật khẩu hiện tại
    await tester.enterText(find.byKey(const Key('pwd-current')), 'Wrong@Pass2026');
    await tester.enterText(find.byKey(const Key('pwd-new')), 'Brand@NewPass2027');
    await tester.enterText(find.byKey(const Key('pwd-confirm')), 'Brand@NewPass2027');
    await tester.tap(find.byKey(const Key('pwd-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Mật khẩu hiện tại không đúng.'), findsOneWidget);

    // Thành công -> đăng xuất, quay về Login kèm thông báo
    await tester.enterText(find.byKey(const Key('pwd-current')), 'Demo@Vbp360!2026');
    await tester.tap(find.byKey(const Key('pwd-submit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('login-submit')), findsOneWidget);
    expect(find.text('Đã đổi mật khẩu. Vui lòng đăng nhập lại.'), findsOneWidget);
    expect(state.user, isNull);
  });

  test('money & date formatting', () {
    expect(formatMoney('1500000.00', 'VND', 'vi'), '1.500.000 VND');
    expect(formatMoney('1000.5', 'USD', 'en'), '1,000.50 USD');
    expect(formatMoney(null, 'VND', 'vi'), '');
    expect(compactVnd('8500000000', 'vi'), '8,5 tỷ');
    expect(compactVnd('350000000', 'vi'), '350 tr');
    expect(formatDate('2026-11-27'), '27/11/2026');
    expect(formatDate(null), '—');
  });

  test('i18n has the same keys in Vietnamese and English', () {
    expect(trLang('vi', 'nav.prs'), 'Yêu cầu mua sắm');
    expect(trLang('en', 'nav.prs'), 'Purchase Requests');
    expect(trLang('en', 'pr.overdue_days', {'n': 3}), '3 days overdue');
    expect(trLang('vi', 'missing.key'), 'missing.key');
    final vi = i18nKeySets('vi');
    final en = i18nKeySets('en');
    expect(vi.strings, en.strings);
    expect(vi.labels, en.labels);
    expect(vi.strings.length, greaterThan(100));
  });

  test('ApiClient refreshes the access token once on 401 then retries', () async {
    var refreshed = 0;
    final client = MockClient((req) async {
      if (req.url.path.endsWith('/auth/refresh')) {
        refreshed++;
        return http.Response(jsonEncode({'accessToken': 'new', 'refreshToken': 'n' * 30}), 200);
      }
      if (req.headers['authorization'] == 'Bearer new') return http.Response(jsonEncode({'ok': true}), 200);
      return http.Response(
        jsonEncode({
          'error': {'code': 'UNAUTHORIZED', 'message': 'expired'},
        }),
        401,
      );
    });
    final api = ApiClient(client: client, baseUrl: 'http://t/api/v1')
      ..accessToken = 'old'
      ..refreshToken = 'o' * 30;
    final r = await api.get('/prs');
    expect(r, {'ok': true});
    expect(refreshed, 1);
    expect(api.accessToken, 'new');
  });

  test('ApiClient maps API errors to ApiException', () async {
    final api = ApiClient(
      client: MockClient(
        (_) async => http.Response(
          jsonEncode({
            'error': {'code': 'VERSION_CONFLICT', 'message': 'x'},
          }),
          409,
        ),
      ),
      baseUrl: 'http://t',
    );
    expect(
      () => api.patch('/prs/1', {}),
      throwsA(isA<ApiException>().having((e) => e.code, 'code', 'VERSION_CONFLICT').having((e) => e.status, 'status', 409)),
    );
  });
}
