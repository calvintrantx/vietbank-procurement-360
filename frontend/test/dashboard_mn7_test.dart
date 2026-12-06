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
import 'package:vietbank_procurement_360/screens/analytics_screens.dart';

// Phase MN-7: Package Dashboard (mẫu PACKAGE_DASHBOARD) và sắp xếp / ẩn hiện widget (AT-MN-28, 29).
// Fixture mn7_*.json ghi từ API thật:
//   cd backend && DUMP_FIXTURES=$PWD/../frontend/test/fixtures npx vitest run test/api/dashboards-mn7.test.ts
Map<String, dynamic> fx(String name) => (jsonDecode(File('test/fixtures/$name').readAsStringSync()) as Map).cast<String, dynamic>();

typedef Call = (String, String, Map<String, dynamic>?);

void main() {
  final tpl = fx('mn7_package_dashboard.json');
  final data = fx('mn7_package_dashboard_data.json');
  final datasets = fx('mn7_datasets.json');
  final id = tpl['id'] as String;

  Future<List<Call>> pump(WidgetTester tester, Widget home, Map<String, dynamic> Function() dash, {List<String> perms = const ['dashboard.read', 'package.read', 'pr.view_financial'], Object? list}) async {
    final calls = <Call>[];
    final client = MockClient((req) async {
      final path = req.url.path.replaceFirst('/api/v1', '');
      final body = req.body.isNotEmpty ? (jsonDecode(req.body) as Map).cast<String, dynamic>() : null;
      calls.add((req.method, path, body));
      Object? res;
      if (path == '/analytics/datasets') res = datasets;
      if (path == '/analytics/dashboards' && req.method == 'GET') res = list ?? fx('mn7_dashboards.json');
      if (path == '/analytics/dashboards/$id' && req.method == 'GET') res = dash();
      if (path == '/analytics/dashboards/$id' && req.method == 'PATCH') res = {...dash(), 'widgets': body!['widgets'], 'version': (dash()['version'] as int) + 1};
      if (path == '/analytics/dashboards/$id/data') res = data;
      if (res == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
      return http.Response.bytes(utf8.encode(jsonEncode(res)), 200, headers: {'content-type': 'application/json; charset=utf-8'});
    });
    final s = AppState(ApiClient(client: client, baseUrl: 'http://test/api/v1'));
    s.user = CurrentUser({'id': 'u1', 'username': 'manager', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
    tester.view.physicalSize = const Size(1600, 3000);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final router = GoRouter(initialLocation: '/', routes: [
      GoRoute(path: '/', builder: (_, _) => Scaffold(body: home)),
      GoRoute(path: '/procurement-packages', builder: (_, _) => const Scaffold(body: Text('packages'))),
      GoRoute(path: '/analytics', builder: (_, _) => const Scaffold(body: Text('analytics'))),
    ]);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp.router(routerConfig: router)));
    await tester.pumpAndSettle();
    return calls;
  }

  Map<String, dynamic> mine([List<Map<String, dynamic>>? widgets]) => {...tpl, 'is_template': false, 'mine': true, 'owner_id': 'u1', 'widgets': ?widgets};
  List<Map<String, dynamic>> tplWidgets() => (tpl['widgets'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();

  test('packLayout reflows a new order onto the 12-column grid and keeps sizes', () {
    final w = tplWidgets();
    final reordered = packLayout([w[4], w[0], w[1], w[2], w[3]]); // donut (6x4) lên đầu, 4 thẻ KPI (3x2)
    expect([for (final x in reordered) (x['id'], (x['layout'] as Map)['x'], (x['layout'] as Map)['y'])],
        [('w5', 0, 0), ('w1', 6, 0), ('w2', 9, 0), ('w3', 0, 4), ('w4', 3, 4)]);
    expect((reordered[0]['layout'] as Map)['w'], 6);
    expect(withHidden({'id': 'a', 'hidden': true}, false), {'id': 'a'});
    expect(withHidden({'id': 'a'}, true), {'id': 'a', 'hidden': true});
  });

  testWidgets('Package Dashboard opens the PACKAGE_DASHBOARD template with live widget data and goes back to packages', (tester) async {
    final calls = await pump(tester, const PackageDashboardScreen(), () => tpl);
    expect(find.text('Package Dashboard'), findsOneWidget);
    for (var i = 1; i <= 10; i++) {
      expect(find.byKey(Key('an-w-w$i')), findsOneWidget);
    }
    expect(find.descendant(of: find.byKey(const Key('an-w-w10')), matching: find.text('Gói theo người phụ trách')), findsOneWidget);
    expect(calls.where((c) => c.$2 == '/analytics/dashboards/$id/data'), hasLength(1));
    // Mẫu hệ thống: người không có dashboard.manage không sửa được (phải lưu bản sao).
    expect(find.byKey(const Key('an-edit')), findsNothing);
    await tester.tap(find.byTooltip('Quay lại'));
    await tester.pumpAndSettle();
    expect(find.text('packages'), findsOneWidget);
  });

  testWidgets('Package Dashboard explains a missing template', (tester) async {
    await pump(tester, const PackageDashboardScreen(), () => tpl, list: {'items': []});
    expect(find.byKey(const Key('pkgdash-missing')), findsOneWidget);
  });

  testWidgets('hidden widgets are skipped when viewing and shown dimmed while editing; show again saves', (tester) async {
    final ws = tplWidgets();
    ws[1] = {...ws[1], 'hidden': true}; // "Gói chậm tiến độ"
    var current = mine(ws);
    final calls = await pump(tester, DashboardViewScreen(id: id), () => current);
    expect(find.byKey(const Key('an-w-w2')), findsNothing);
    expect(find.byKey(const Key('an-w-w1')), findsOneWidget);
    await tester.tap(find.byKey(const Key('an-edit')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('an-hidden-w2')), findsOneWidget);
    await tester.tap(find.byKey(const Key('an-show-w2')));
    await tester.pumpAndSettle();
    final patch = calls.lastWhere((c) => c.$1 == 'PATCH').$3!;
    expect(patch['version'], current['version']);
    final w2 = (patch['widgets'] as List).cast<Map>().firstWhere((w) => w['id'] == 'w2');
    expect(w2.containsKey('hidden'), isFalse);
    expect((patch['widgets'] as List).length, ws.length);
  });

  testWidgets('arrange dialog: drag to reorder, move up, hide, resize; saves a packed layout', (tester) async {
    final calls = await pump(tester, DashboardViewScreen(id: id), () => mine());
    await tester.tap(find.byKey(const Key('an-edit')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('an-layout')));
    await tester.pumpAndSettle();
    expect(find.text('Sắp xếp & ẩn / hiện'), findsWidgets);

    // Kéo "Gói theo trạng thái" (w5) lên đầu danh sách.
    final handle = find.byKey(const Key('lay-drag-w5'));
    final top = tester.getCenter(find.byKey(const Key('lay-drag-w1')));
    final g = await tester.startGesture(tester.getCenter(handle));
    await tester.pump(const Duration(milliseconds: 100));
    final start = tester.getCenter(handle);
    for (var k = 1; k <= 10; k++) {
      await g.moveTo(Offset(start.dx, start.dy + (top.dy - 40 - start.dy) * k / 10));
      await tester.pump(const Duration(milliseconds: 50));
    }
    await tester.pump(const Duration(milliseconds: 300));
    await g.up();
    await tester.pumpAndSettle();
    // "Ngân sách kế hoạch liên kết..." (w9) lên một bậc, ẩn "Mốc quá hạn" (w3), đổi bề rộng w1 thành 6/12.
    await tester.scrollUntilVisible(find.byKey(const Key('lay-up-w9')), 120,
        scrollable: find.descendant(of: find.byType(ReorderableListView), matching: find.byType(Scrollable)).first);
    await tester.ensureVisible(find.byKey(const Key('lay-up-w9')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('lay-up-w9')));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.byKey(const Key('lay-show-w3')), -120,
        scrollable: find.descendant(of: find.byType(ReorderableListView), matching: find.byType(Scrollable)).first);
    await tester.ensureVisible(find.byKey(const Key('lay-show-w3')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('lay-show-w3')));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.byKey(const Key('lay-w-w1')), -120,
        scrollable: find.descendant(of: find.byType(ReorderableListView), matching: find.byType(Scrollable)).first);
    await tester.ensureVisible(find.byKey(const Key('lay-w-w1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('lay-w-w1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('6/12').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('lay-save')));
    await tester.pumpAndSettle();

    final ws = (calls.lastWhere((c) => c.$1 == 'PATCH').$3!['widgets'] as List).cast<Map>();
    expect(ws.map((w) => w['id']).toList(), ['w5', 'w1', 'w2', 'w3', 'w4', 'w6', 'w7', 'w9', 'w8', 'w10']);
    expect(ws.firstWhere((w) => w['id'] == 'w3')['hidden'], true);
    expect(ws.where((w) => w['hidden'] == true).length, 1);
    Map l(String i) => ws.firstWhere((w) => w['id'] == i)['layout'] as Map;
    expect(l('w5'), {'x': 0, 'y': 0, 'w': 6, 'h': 4});
    expect(l('w1'), {'x': 6, 'y': 0, 'w': 6, 'h': 2});
    expect(l('w2'), {'x': 0, 'y': 4, 'w': 3, 'h': 2});
    for (final w in ws) {
      expect((w['layout'] as Map)['x'] + (w['layout'] as Map)['w'], lessThanOrEqualTo(12));
    }
    // Sau khi lưu, widget ẩn không còn hiện khi thoát chế độ sửa.
  });
}
