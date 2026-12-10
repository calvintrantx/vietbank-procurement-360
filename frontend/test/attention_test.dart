import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/attention_screen.dart';
import 'package:vietbank_procurement_360/screens/notification_screens.dart';

// "Việc cần chú ý" (AI Agent Lớp 1). Dữ liệu theo đúng hình dạng GET /attention (backend/test/api/attention.test.ts).
typedef Call = (String, String, Map<String, dynamic>?);

Map<String, dynamic> it_(
  String key,
  String kind,
  String sev,
  String group,
  String code,
  String reason,
  String route, {
  bool conf = false,
  String? amount,
}) => {
  'key': key,
  'kind': kind,
  'severity': sev,
  'group': group,
  'entity': 'pr',
  'entity_id': key,
  'code': code,
  'title': 'Tiêu đề $code',
  'status': 'IN_PROGRESS',
  'due_date': '2026-12-08',
  'days': -2,
  'reason_code': 'X',
  'reason_args': <String, dynamic>{},
  'reason': reason,
  'owner_name': 'Hoàng Văn Em',
  'confidential': conf,
  'route': route,
  'amount_due_vnd': ?amount,
};

final sample = {
  'as_of': '2026-12-10T02:00:00.000Z',
  'date': '2026-12-10',
  'counts': {'OVERDUE': 2, 'DUE_SOON': 1, 'UPCOMING': 0},
  'total': 3,
  'truncated': false,
  'items': [
    it_('PR_DEADLINE:p1', 'PR_DEADLINE', 'OVERDUE', 'MINE', 'PR-2026-0001', 'PR quá hạn 2 ngày', '/prs/p1'),
    it_('APPROVAL:t1', 'APPROVAL', 'OVERDUE', 'MINE', 'TTMS-0009', 'Chờ bạn duyệt bước 1, đã 50 giờ', '/ttms?open=t1', conf: true),
    it_(
      'PAYMENT_DUE:m1',
      'PAYMENT_DUE',
      'DUE_SOON',
      'SCOPE',
      'CT-0003',
      'Đợt thanh toán PAY-1 đến hạn sau 2 ngày',
      '/contracts?open=c1',
      amount: '1500000000',
    ),
  ],
};

void main() {
  Future<List<Call>> pump(WidgetTester tester, Widget home, {Map<String, dynamic>? data}) async {
    final calls = <Call>[];
    var digest = true;
    final client = MockClient((req) async {
      final path = req.url.path.replaceFirst('/api/v1', '');
      final body = req.body.isNotEmpty ? (jsonDecode(req.body) as Map).cast<String, dynamic>() : null;
      calls.add((req.method, path, body));
      Object? res;
      if (path == '/attention') res = data ?? sample;
      if (path == '/attention/preferences' && req.method == 'GET') res = {'digest_enabled': digest};
      if (path == '/attention/preferences' && req.method == 'PUT') {
        digest = body!['digest_enabled'] as bool;
        res = {'digest_enabled': digest};
      }
      if (res == null) {
        return http.Response(
          jsonEncode({
            'error': {'code': 'NOT_FOUND', 'message': path},
          }),
          404,
        );
      }
      return http.Response.bytes(utf8.encode(jsonEncode(res)), 200, headers: {'content-type': 'application/json; charset=utf-8'});
    });
    final s = AppState(ApiClient(client: client, baseUrl: 'http://test/api/v1'));
    s.user = CurrentUser({
      'id': 'u1',
      'username': 'buyer1',
      'fullName': 'Tester',
      'roles': ['PURCHASER'],
      'permissions': {'dashboard.read': 'own', 'pr.read': 'own'},
    });
    tester.view.physicalSize = const Size(1400, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final router = GoRouter(
      initialLocation: '/',
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) => Scaffold(body: home),
        ),
        GoRoute(
          path: '/attention',
          builder: (_, _) => const Scaffold(body: Text('attention-page')),
        ),
        GoRoute(
          path: '/prs/:id',
          builder: (_, st) => Scaffold(body: Text('pr-${st.pathParameters['id']}')),
        ),
      ],
    );
    await tester.pumpWidget(
      ChangeNotifierProvider.value(
        value: s,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pumpAndSettle();
    return calls;
  }

  testWidgets('shows counts, both groups, reasons, owner, amount and confidential flag', (tester) async {
    final calls = await pump(tester, const AttentionScreen());
    expect(calls.any((c) => c.$2 == '/attention'), isTrue);
    expect(find.text('Việc cần chú ý'), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('att-count-OVERDUE')), matching: find.text('2')), findsOneWidget);
    expect(find.text('Của tôi (2)'), findsOneWidget);
    expect(find.text('Trong phạm vi của tôi (1)'), findsOneWidget);
    expect(find.textContaining('PR quá hạn 2 ngày'), findsOneWidget);
    expect(find.textContaining('Phụ trách: Hoàng Văn Em'), findsWidgets);
    expect(find.textContaining('Còn phải trả: 1,5 tỷ'), findsOneWidget);
    expect(find.byIcon(Icons.lock_outline), findsOneWidget);
  });

  testWidgets('filters by kind, by severity and by group', (tester) async {
    await pump(tester, const AttentionScreen());
    await tester.tap(find.byKey(const Key('att-kind-APPROVAL')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('att-item-APPROVAL:t1')), findsOneWidget);
    expect(find.byKey(const Key('att-item-PR_DEADLINE:p1')), findsNothing);
    await tester.tap(find.byKey(const Key('att-kind-ALL')));
    await tester.tap(find.byKey(const Key('att-group-SCOPE')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('att-item-PAYMENT_DUE:m1')), findsOneWidget);
    expect(find.byKey(const Key('att-section-MINE')), findsNothing);
    await tester.tap(find.byKey(const Key('att-count-OVERDUE')));
    await tester.pumpAndSettle();
    expect(find.text('Không có việc nào khớp bộ lọc.'), findsOneWidget);
    await tester.tap(find.text('Bỏ lọc'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('att-item-PR_DEADLINE:p1')), findsOneWidget);
  });

  testWidgets('switching the morning digest calls the preferences API', (tester) async {
    final calls = await pump(tester, const AttentionScreen());
    await tester.tap(find.byKey(const Key('att-digest')));
    await tester.pumpAndSettle();
    expect(calls.where((c) => c.$1 == 'PUT' && c.$2 == '/attention/preferences').single.$3, {'digest_enabled': false});
    expect(find.text('Đã tắt tóm tắt mỗi sáng'), findsOneWidget);
  });

  testWidgets('tapping an item opens the record', (tester) async {
    await pump(tester, const AttentionScreen());
    await tester.tap(find.byKey(const Key('att-item-PR_DEADLINE:p1')));
    await tester.pumpAndSettle();
    expect(find.text('pr-p1'), findsOneWidget);
  });

  testWidgets('shows an encouraging empty state', (tester) async {
    await pump(
      tester,
      const AttentionScreen(),
      data: {
        ...sample,
        'items': [],
        'total': 0,
        'counts': {'OVERDUE': 0, 'DUE_SOON': 0, 'UPCOMING': 0},
      },
    );
    expect(find.textContaining('Không có việc cần chú ý'), findsOneWidget);
  });

  testWidgets('dashboard card shows counts and the most urgent items, and links to the full list', (tester) async {
    await pump(tester, const SingleChildScrollView(child: AttentionSummaryCard()));
    expect(find.byKey(const Key('att-summary')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('att-summary-OVERDUE'))).data, '2');
    expect(find.textContaining('PR-2026-0001'), findsOneWidget);
    await tester.tap(find.text('Xem tất cả'));
    await tester.pumpAndSettle();
    expect(find.text('attention-page'), findsOneWidget);
  });

  test('the morning digest notification opens the attention list', () {
    expect(notificationRoute({'event': 'ATTENTION_DIGEST', 'entity': null, 'entity_id': null}), '/attention');
    expect(notificationRoute({'event': 'PENDING_APPROVAL', 'entity': 'ttms', 'entity_id': 't1'}), '/ttms?open=t1');
  });
}
