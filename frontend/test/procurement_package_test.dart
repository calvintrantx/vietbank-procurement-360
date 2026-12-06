import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/procurement_package_screens.dart';

// Phase MN-5a (REQ-MN-029…034, AT-MN-18/19): danh sách / Kanban / nhóm gói, chi tiết gói (tài chính, PR chính / con), liên kết PR.
// fixtures/package_detail.json lấy từ API thật (PUT /procurement-packages/:id/prs/:prId trên DB demo).
Map<String, dynamic> detail({bool manage = true, bool fin = true}) {
  final d = (jsonDecode(File('test/fixtures/package_detail.json').readAsStringSync()) as Map).cast<String, dynamic>();
  return {...d, 'can_manage': manage, if (!fin) 'financials': null, if (!fin) 'can_view_financial': false};
}

Map<String, dynamic> listRow(Map<String, dynamic> d, {required String id, required String code, required String status, required String dept, bool delayed = false}) => {
  ...d, 'id': id, 'code': code, 'status': status, 'requesting_department_code': dept, 'requesting_department_name': dept, 'is_delayed': delayed,
  'plan_count': 1, 'pr_count': 2,
};

void main() {
  Future<List<(String, String, Map<String, dynamic>?, Map<String, String>)>> pump(WidgetTester tester, String location,
      {Map<String, dynamic>? pkg, List<String> perms = const ['package.read', 'package.manage', 'pr.view_financial']}) async {
    final calls = <(String, String, Map<String, dynamic>?, Map<String, String>)>[];
    final d = pkg ?? detail();
    final client = MockClient((req) async {
      final path = req.url.path.replaceFirst('/api/v1', '');
      final body = req.body.isNotEmpty ? (jsonDecode(req.body) as Map).cast<String, dynamic>() : null;
      calls.add((req.method, path, body, req.url.queryParameters));
      Object? res;
      if (req.method == 'GET' && path == '/procurement-packages') {
        res = {'items': [
          listRow(d, id: 'g1', code: 'PKG-2026-0001', status: 'IN_PROGRESS', dept: 'IT', delayed: true),
          listRow(d, id: 'g2', code: 'PKG-2026-0002', status: 'AWAITING_CONTRACT', dept: 'OPS'),
          listRow(d, id: 'g3', code: 'PKG-2026-0003', status: 'IN_PROGRESS', dept: 'IT'),
        ], 'total': 3, 'page': 1, 'page_size': 200};
      }
      if (req.method == 'GET' && path == '/procurement-packages/${d['id']}') res = d;
      if (req.method == 'POST' && path == '/procurement-packages') res = {...d, 'id': 'new1'};
      if (req.method == 'GET' && path == '/procurement-packages/new1') res = {...d, 'id': 'new1'};
      if (req.method == 'GET' && path == '/prs') res = {'items': [{'id': 'pr9', 'code': 'PR-2026-0099', 'title': 'Máy chủ lưu trữ', 'parent_id': null}]};
      if (req.method == 'PUT' && path.startsWith('/procurement-packages/${d['id']}/prs/')) res = d;
      if (req.method == 'GET' && path == '/users') res = {'items': [{'id': 'u1', 'username': 'manager', 'full_name': 'Trần Thị Bình'}]};
      if (res == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
      return http.Response.bytes(utf8.encode(jsonEncode(res)), req.method == 'POST' ? 201 : 200, headers: {'content-type': 'application/json; charset=utf-8'});
    });
    final s = AppState(ApiClient(client: client, baseUrl: 'http://test/api/v1'));
    s.user = CurrentUser({'id': 'u1', 'username': 'manager', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
    s.master = {
      'departments': [{'id': 'd-it', 'code': 'IT', 'name_vi': 'Khối CNTT', 'name_en': 'IT'}],
      'projects': [], 'categories': [], 'package_types': [],
    };
    tester.view.physicalSize = const Size(1600, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final router = GoRouter(initialLocation: location, routes: [
      GoRoute(path: '/procurement-packages', builder: (_, st) => Scaffold(body: ProcurementPackagesScreen(key: ValueKey(st.uri.toString()), initialQuery: st.uri.queryParameters))),
      GoRoute(path: '/procurement-packages/:id', builder: (_, st) => Scaffold(body: PackageDetailScreen(key: ValueKey(st.pathParameters['id']), id: st.pathParameters['id']!))),
      GoRoute(path: '/prs/:id', builder: (_, st) => Scaffold(body: Text('PR ${st.pathParameters['id']}'))),
    ]);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp.router(routerConfig: router)));
    await tester.pumpAndSettle();
    return calls;
  }

  testWidgets('list passes submenu filters to the API, groups by requesting unit and switches to Kanban', (tester) async {
    final calls = await pump(tester, '/procurement-packages?stage=ACTIVE&delayed=true&group=department');
    final q = calls.firstWhere((c) => c.$2 == '/procurement-packages').$4;
    expect(q['stage'], 'ACTIVE');
    expect(q['delayed'], 'true');
    expect(find.text('Gói chậm tiến độ'), findsOneWidget);
    expect(find.text('IT · IT · 2 gói'), findsOneWidget);
    expect(find.text('OPS · OPS · 1 gói'), findsOneWidget);
    expect(find.text('Chậm tiến độ'), findsOneWidget);
    await tester.tap(find.text('Kanban'));
    await tester.pumpAndSettle();
    expect(find.text('Đang triển khai (2)'), findsOneWidget);
    expect(find.text('Chờ hợp đồng (1)'), findsOneWidget);
    expect(find.byKey(const Key('pg-col-CANCELLED')), findsNothing);
  });

  testWidgets('creates a package with typed values and opens it', (tester) async {
    final calls = await pump(tester, '/procurement-packages');
    await tester.tap(find.byKey(const Key('pg-create')));
    await tester.pumpAndSettle();
    final fields = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextFormField));
    await tester.enterText(fields.at(0), 'Gói thiết bị mạng chi nhánh');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final post = calls.where((c) => c.$1 == 'POST' && c.$2 == '/procurement-packages').single.$3!;
    expect(post['name'], 'Gói thiết bị mạng chi nhánh');
    expect(post['nature'], 'STANDARD');
    expect(post['fiscal_year'], DateTime.now().year);
    expect(post['in_plan'], true);
    expect(post['contingency_vnd'] ?? '0', '0');
    expect(post['risk_level'], 'LOW');
    expect(post.containsKey('status'), isFalse);
    expect(calls.any((c) => c.$1 == 'GET' && c.$2 == '/procurement-packages/new1'), isTrue);
  });

  testWidgets('detail shows aggregated financials, flags over-allocation and lists parent / child PRs', (tester) async {
    final d = detail();
    await pump(tester, '/procurement-packages/${d['id']}');
    expect(find.text('PKG-2026-0001 · Nâng cấp hạ tầng trung tâm dữ liệu'), findsOneWidget);
    expect(find.byKey(const Key('pg-fin')), findsOneWidget);
    expect(find.textContaining('7.470.000.000'), findsOneWidget);
    expect(find.byKey(const Key('pg-over')), findsOneWidget);
    expect(find.text('PR liên kết: 2, được tính: 2 (PR con có PR chính trong gói không cộng thêm).'), findsOneWidget);
    await tester.tap(find.text('TTNS / PR'));
    await tester.pumpAndSettle();
    final child = (d['prs']['items'] as List).cast<Map>().firstWhere((p) => p['parent_id'] != null);
    expect(find.byKey(Key('pg-pr-${child['code']}')), findsOneWidget);
    expect(find.descendant(of: find.byKey(Key('pg-pr-${child['code']}')), matching: find.textContaining('Qua PR chính')), findsOneWidget);
    expect(find.byIcon(Icons.subdirectory_arrow_right), findsOneWidget);
    expect(find.byIcon(Icons.link_off), findsNWidgets(2));
  });

  testWidgets('links a PR through the picker', (tester) async {
    final d = detail();
    final calls = await pump(tester, '/procurement-packages/${d['id']}');
    await tester.tap(find.byKey(const Key('pg-link-pr')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('PR-2026-0099 · Máy chủ lưu trữ'));
    await tester.pumpAndSettle();
    expect(calls.any((c) => c.$1 == 'PUT' && c.$2 == '/procurement-packages/${d['id']}/prs/pr9'), isTrue);
  });

  testWidgets('read-only viewer without financial scope sees no figures and no edit / link buttons', (tester) async {
    final d = detail(manage: false, fin: false);
    await pump(tester, '/procurement-packages/${d['id']}', pkg: d, perms: const ['package.read']);
    expect(find.byKey(const Key('pg-fin-hidden')), findsOneWidget);
    expect(find.byKey(const Key('pg-edit')), findsNothing);
    expect(find.byKey(const Key('pg-link-pr')), findsNothing);
    await tester.tap(find.text('TTNS / PR'));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.link_off), findsNothing);
  });
}
