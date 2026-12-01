import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/pr_list_screen.dart';
import 'package:vietbank_procurement_360/screens/ttns_screen.dart';

// Phase MN-3: Sổ TTNS và submenu PR (chưa đủ hồ sơ / chờ phân công / hoàn thành một phần).
class Fake {
  Fake(this.routes);
  final Map<String, Object? Function(Map<String, dynamic>? body, http.Request req)> routes;
  final List<(String, String, Map<String, dynamic>?, http.Request)> calls = [];
  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    final body = req.body.isNotEmpty ? (jsonDecode(req.body) as Map).cast<String, dynamic>() : null;
    calls.add((req.method, path, body, req));
    final h = routes['${req.method} $path'];
    if (h == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
    return http.Response.bytes(utf8.encode(jsonEncode(h(body, req))), 200, headers: {'content-type': 'application/json; charset=utf-8'});
  });
  Iterable<(String, String, Map<String, dynamic>?, http.Request)> where(String m, String p) => calls.where((c) => c.$1 == m && c.$2 == p);
}

const master = {'departments': [{'id': 'd1', 'code': 'IT', 'name_vi': 'Khối CNTT', 'name_en': 'IT'}], 'categories': [], 'purchase_types': []};

Map<String, dynamic> ttns({String status = 'APPROVED', bool fin = true}) => {
  'id': 't1', 'ttns_no': 'TTNS-01/2027', 'title': 'Nâng cấp máy chủ', 'department_id': 'd1', 'department_code': 'IT', 'department_name': 'Khối CNTT',
  'approved_amount_vnd': fin ? '1000000000' : null, 'status': status, 'is_legacy': false, 'version': 2, 'pr_count': 2, 'can_view_financial': fin,
  'can_update': true, 'created_date': '2026-11-20', 'submitted_date': null, 'unit_approved_date': null, 'approved_date': '2026-11-28',
  'budget_approver_name': 'Mai Thị Minh', 'notes': null,
  'prs': [
    {'id': 'p1', 'code': 'PR-2026-0001', 'pr_no': 'PR-IT-01', 'title': 'Máy chủ', 'status': 'SUBMITTED', 'progress': 10, 'is_child': false, 'budget_amount_vnd': '900000000'},
    {'id': 'p2', 'code': 'PR-2026-0002', 'pr_no': null, 'title': 'Máy chủ đợt 1', 'status': 'RFQ', 'progress': 20, 'is_child': true, 'budget_amount_vnd': '300000000'},
  ],
  'hidden_pr_count': 0,
  'figures': fin ? {'linked_root_total_vnd': '900000000', 'remaining_vnd': '100000000'} : null,
};

AppState stateFor(Fake f, List<String> perms) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': 'u1', 'username': 'x', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
  return s;
}

Future<void> pump(WidgetTester tester, AppState s, Widget child) async {
  tester.view.physicalSize = const Size(1440, 1600);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(home: Scaffold(body: child))));
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('TTNS register lists, creates and shows the ceiling figures with child PRs not counted', (tester) async {
    final f = Fake({
      'GET /ttns': (_, _) => {'items': [ttns()], 'total': 1},
      'GET /master/all': (_, _) => master,
      'GET /ttns/t1': (_, _) => ttns(),
      'POST /ttns': (b, _) => {...ttns(status: 'DRAFT'), 'id': 't1'},
    });
    await pump(tester, stateFor(f, ['pr.read', 'pr.create', 'pr.update']), const TtnsScreen());
    expect(find.byKey(const Key('ttns-TTNS-01/2027')), findsOneWidget);
    expect(find.textContaining('Đã duyệt'), findsWidgets);

    await tester.tap(find.byKey(const Key('ttns-create')));
    await tester.pumpAndSettle();
    final fields = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextFormField));
    await tester.enterText(fields.at(0), 'TTNS-02/2027');
    await tester.enterText(fields.at(1), 'Trang bị PC');
    await tester.enterText(fields.at(2), '500000000');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final sent = f.where('POST', '/ttns').single.$3!;
    expect(sent, containsPair('ttns_no', 'TTNS-02/2027'));
    expect(sent, containsPair('approved_amount_vnd', '500000000'));

    // Hộp thoại chi tiết mở sau khi tạo: số liệu trần và PR con không cộng thêm
    expect(find.byKey(const Key('ttns-figures')), findsOneWidget);
    expect(find.byKey(const Key('ttns-pr-PR-2026-0002')), findsOneWidget);
    expect(find.textContaining('PR con, không cộng thêm'), findsOneWidget);
    expect(find.byKey(const Key('ttns-to-CANCELLED')), findsOneWidget);
    expect(find.byKey(const Key('ttns-to-DRAFT')), findsNothing); // đã duyệt không quay về nháp
  });

  testWidgets('Amount is hidden without pr.view_financial; read-only users cannot create', (tester) async {
    final f = Fake({
      'GET /ttns': (_, _) => {'items': [ttns(fin: false)], 'total': 1},
      'GET /master/all': (_, _) => master,
      'GET /ttns/t1': (_, _) => {...ttns(fin: false), 'can_update': false},
    });
    await pump(tester, stateFor(f, ['pr.read']), const TtnsScreen(openId: 't1'));
    expect(find.byKey(const Key('ttns-create')), findsNothing);
    expect(find.byKey(const Key('ttns-figures')), findsNothing);
    expect(find.textContaining('không có quyền xem số tiền'), findsOneWidget);
    expect(find.byKey(const Key('ttns-edit')), findsNothing);
  });

  testWidgets('PR list passes the new submenu filters to the API and lets the user clear them', (tester) async {
    final f = Fake({'GET /prs': (_, _) => {'items': [], 'total': 0, 'page': 1, 'page_size': 20}});
    await pump(tester, stateFor(f, ['pr.read']), const PrListScreen(initialQuery: {'pending': 'any'}));
    expect(f.calls.last.$4.url.queryParameters['pending'], 'any');
    expect(find.byKey(const Key('pr-submenu-filter')), findsOneWidget);
    expect(find.text('Chưa đủ hồ sơ / chờ phân công'), findsOneWidget);
    await tester.tap(find.descendant(of: find.byKey(const Key('pr-submenu-filter')), matching: find.byIcon(Icons.close)));
    await tester.pumpAndSettle();
    expect(f.calls.last.$4.url.queryParameters.containsKey('pending'), isFalse);

    await pump(tester, stateFor(f, ['pr.read']), const PrListScreen(initialQuery: {'partial': 'true'}));
    expect(f.calls.last.$4.url.queryParameters['partial'], 'true');
    expect(find.text('Hoàn thành một phần'), findsOneWidget);
  });
}
