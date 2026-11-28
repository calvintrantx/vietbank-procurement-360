import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/ai/copilot_controller.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/menu_config_screen.dart';
import 'package:vietbank_procurement_360/screens/org_structure_screen.dart';
import 'package:vietbank_procurement_360/widgets/app_shell.dart';
import 'package:vietbank_procurement_360/widgets/nav_icons.dart';

/// Kiểm thử UI menu động (REQ-MN-002) và cơ cấu tổ chức (REQ-MN-005) với backend giả lập.
class Fake {
  Fake(this.routes);
  final Map<String, Object? Function(Map<String, dynamic>? body, Map<String, String> query)> routes;
  final List<(String, String, Map<String, dynamic>?, Map<String, String>)> calls = [];

  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    final body = req.body.isEmpty ? null : (jsonDecode(req.body) as Map).cast<String, dynamic>();
    calls.add((req.method, path, body, req.url.queryParameters));
    final h = routes['${req.method} $path'];
    if (h == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': 'nf $path'}}), 404);
    return http.Response.bytes(utf8.encode(jsonEncode(h(body, req.url.queryParameters))), 200, headers: {'content-type': 'application/json; charset=utf-8'});
  });
}

AppState stateFor(Fake f, List<String> perms) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': 'u1', 'username': 'x', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
  return s;
}

Map<String, dynamic> top(String code, String vi, String route, {List<Map<String, dynamic>> children = const []}) =>
    {'code': code, 'label_vi': vi, 'label_en': vi, 'icon': 'circle', 'route': route, 'children': children};

Future<void> pumpShell(WidgetTester tester, AppState s, String location) async {
  tester.view.physicalSize = const Size(1440, 1400);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MultiProvider(
    providers: [ChangeNotifierProvider.value(value: s), ChangeNotifierProvider.value(value: CopilotController(s.api))],
    child: MaterialApp(home: AppShell(location: location, child: const SizedBox())),
  ));
  await tester.pumpAndSettle();
}

void main() {
  test('every backend icon name has a Flutter icon', () {
    final src = File('../backend/src/modules/navigation/routes.ts').readAsStringSync();
    final block = RegExp(r'NAV_ICONS = \[([\s\S]*?)\] as const').firstMatch(src)!.group(1)!;
    final names = RegExp(r"'([a-z0-9_]+)'").allMatches(block).map((m) => m.group(1)!).toList();
    expect(names.length, greaterThan(40));
    expect(names.where((n) => !navIcons.containsKey(n)).toList(), isEmpty);
  });

  test('selectedNav prefers the exact submenu, else the top menu by path prefix', () {
    const prs = NavEntry(code: 'M03_PR', label: 'PR', icon: Icons.circle, route: '/prs', children: [
      NavEntry(code: 'M03_ALL', label: 'All', icon: Icons.circle, route: '/prs'),
      NavEntry(code: 'M03_OVERDUE', label: 'Overdue', icon: Icons.circle, route: '/prs?overdue=true'),
    ]);
    const admin = NavEntry(code: 'M17_ADMIN', label: 'Admin', icon: Icons.circle, children: [
      NavEntry(code: 'M17_MENU', label: 'Menu', icon: Icons.circle, route: '/admin/menus'),
    ]);
    expect(selectedNav([prs, admin], '/prs?overdue=true'), ('M03_PR', 'M03_OVERDUE'));
    expect(selectedNav([prs, admin], '/prs'), ('M03_PR', 'M03_ALL'));
    expect(selectedNav([prs, admin], '/prs/abc'), ('M03_PR', null));
    expect(selectedNav([prs, admin], '/admin/menus'), ('M17_ADMIN', 'M17_MENU'));
    expect(selectedNav([prs, admin], '/about'), (null, null));
  });

  testWidgets('AT-MN-01 (UI): the sidebar shows the server menu in order, with submenus, and highlights the current one', (tester) async {
    final f = Fake({});
    final s = stateFor(f, ['dashboard.read', 'pr.read']);
    s.navigation = [
      top('M01_OVERVIEW', 'Tổng quan', '/dashboard'),
      top('M02_BUDGET', 'Ngân sách / Kế hoạch', '/plans'),
      top('M03_PR', 'Yêu cầu mua sắm (YCMS) – TTNS/PR', '/prs', children: [
        {'code': 'M03_ALL', 'label_vi': 'Tất cả TTNS/PR', 'label_en': 'All', 'icon': 'receipt_long', 'route': '/prs'},
        {'code': 'M03_CHILD', 'label_vi': 'Danh sách PR con', 'label_en': 'Child', 'icon': 'subdirectory_arrow_right', 'route': '/prs?children_only=true'},
      ]),
      top('M04_RFX', 'Báo giá RFx – RFI/RFP/RFQ', '/rfqs'),
    ];
    await pumpShell(tester, s, '/prs?children_only=true');
    final ys = ['M01_OVERVIEW', 'M02_BUDGET', 'M03_PR', 'M04_RFX'].map((c) => tester.getTopLeft(find.byKey(Key('nav-$c'))).dy).toList();
    expect([...ys]..sort(), ys); // đúng thứ tự từ trên xuống
    // nhóm đang chọn được mở sẵn, submenu đang chọn được tô sáng
    expect(find.text('Danh sách PR con'), findsOneWidget);
    final child = tester.widget<ListTile>(find.byKey(const Key('nav-M03_CHILD')));
    expect(child.selected, isTrue);
    expect(tester.widget<ListTile>(find.byKey(const Key('nav-M03_ALL'))).selected, isFalse);
    expect(find.text('Designed by Calvin Tran'), findsWidgets);
  });

  testWidgets('falls back to the default menu (mandatory order, client-side permission filter) when the server menu is unavailable', (tester) async {
    final s = stateFor(Fake({}), ['dashboard.read', 'pr.read', 'vendor.read']);
    s.navigation = null;
    await pumpShell(tester, s, '/dashboard');
    expect(find.byKey(const Key('nav-M01_OVERVIEW')), findsOneWidget);
    expect(find.byKey(const Key('nav-M03_PR')), findsOneWidget);
    expect(find.byKey(const Key('nav-M08_VENDOR')), findsOneWidget);
    expect(find.byKey(const Key('nav-M04_RFX')), findsNothing);
    expect(tester.getTopLeft(find.byKey(const Key('nav-M03_PR'))).dy, lessThan(tester.getTopLeft(find.byKey(const Key('nav-M08_VENDOR'))).dy));
  });

  testWidgets('Menu config: locked menus cannot be hidden or moved; hiding another menu sends version and reloads the sidebar', (tester) async {
    var visible = true;
    final f = Fake({
      'GET /navigation/config': (_, _) => {
        'items': [
          {'code': 'M01_OVERVIEW', 'parent_code': null, 'label_vi': 'Tổng quan', 'label_en': 'Overview', 'icon': 'space_dashboard', 'route': '/dashboard', 'permission': 'dashboard.read', 'sort_order': 1, 'is_visible': true, 'is_locked': true, 'availability': 'AVAILABLE', 'version': 1},
          {'code': 'M06_PACKAGE', 'parent_code': null, 'label_vi': 'Gói mua sắm', 'label_en': 'Packages', 'icon': 'inventory_2', 'route': null, 'permission': 'master.read', 'sort_order': 6, 'is_visible': true, 'is_locked': true, 'availability': 'PLANNED', 'planned_phase': 'Phase MN-5', 'version': 1},
          {'code': 'M12_KPI', 'parent_code': null, 'label_vi': 'KPI & Performance', 'label_en': 'KPI', 'icon': 'emoji_events', 'route': '/kpi', 'permission': 'kpi.read', 'sort_order': 12, 'is_visible': visible, 'is_locked': false, 'availability': 'AVAILABLE', 'version': 4},
        ],
        'icons': ['space_dashboard', 'inventory_2', 'emoji_events', 'star'],
        'permissions': [{'code': 'kpi.read'}, {'code': 'dashboard.read'}],
      },
      'PATCH /navigation/config/M12_KPI': (b, _) {
        visible = b!['is_visible'] as bool? ?? visible;
        return {'code': 'M12_KPI'};
      },
      'GET /navigation': (_, _) => {'items': []},
    });
    final s = stateFor(f, ['nav.configure']);
    tester.view.physicalSize = const Size(1440, 1200);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: const MaterialApp(home: Scaffold(body: MenuConfigScreen()))));
    await tester.pumpAndSettle();
    expect(find.text('Bắt buộc'), findsNWidgets(2));
    expect(find.textContaining('Chưa triển khai · Phase MN-5'), findsOneWidget);
    final switches = tester.widgetList<Switch>(find.byType(Switch)).toList();
    expect(switches[0].onChanged, isNull); // M01 khoá
    expect(switches[1].onChanged, isNull); // M06 khoá
    expect(switches[2].onChanged, isNotNull);
    // menu khoá không có nút lên/xuống
    expect(find.descendant(of: find.byKey(const Key('navcfg-M01_OVERVIEW')), matching: find.byIcon(Icons.keyboard_arrow_up)), findsNothing);
    await tester.tap(find.byType(Switch).at(2));
    await tester.pumpAndSettle();
    final patch = f.calls.where((c) => c.$1 == 'PATCH' && c.$2 == '/navigation/config/M12_KPI').single;
    expect(patch.$3, {'version': 4, 'is_visible': false});
    expect(f.calls.where((c) => c.$1 == 'GET' && c.$2 == '/navigation'), isNotEmpty);
    expect(find.text('Đang ẩn'), findsOneWidget);
  });

  testWidgets('Org structure: shows the tree indented by depth; only org.manage sees edit actions; edit sends version and parent', (tester) async {
    Map<String, dynamic> unit(String id, String code, String vi, String type, String? parent, int depth, List<String> path) => {
      'id': id, 'code': code, 'name_vi': vi, 'name_en': vi, 'unit_type': type, 'parent_id': parent, 'depth': depth, 'path': path,
      'is_active': true, 'version': 2, 'sort_order': 0, 'user_count': 3, 'effective_from': '2026-01-01', 'effective_to': null,
    };
    final units = [
      unit('k', 'KHOI-CNTT', 'Khối CNTT', 'DIVISION', null, 0, ['KHOI-CNTT']),
      unit('t', 'TT-HT', 'Trung tâm Hạ tầng', 'CENTER', 'k', 1, ['KHOI-CNTT', 'TT-HT']),
    ];
    final types = [
      {'code': 'DIVISION', 'name_vi': 'Khối', 'name_en': 'Division', 'is_active': true, 'unit_count': 1},
      {'code': 'CENTER', 'name_vi': 'Trung tâm', 'name_en': 'Center', 'is_active': true, 'unit_count': 1},
    ];
    final f = Fake({
      'GET /org/units': (_, _) => {'items': units},
      'GET /org/unit-types': (_, _) => {'items': types},
      'PATCH /org/units/t': (_, _) => {'id': 't'},
      'GET /master/all': (_, _) => {'departments': []},
    });
    tester.view.physicalSize = const Size(1440, 1200);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: stateFor(f, ['master.read']), child: const MaterialApp(home: Scaffold(body: OrgStructureScreen()))));
    await tester.pumpAndSettle();
    expect(find.text('Khối CNTT'), findsOneWidget);
    expect(find.text('Trung tâm Hạ tầng'), findsOneWidget);
    final x0 = tester.getTopLeft(find.text('Khối CNTT')).dx;
    final x1 = tester.getTopLeft(find.text('Trung tâm Hạ tầng')).dx;
    expect(x1, greaterThan(x0));
    expect(find.byKey(const Key('org-create')), findsNothing);
    expect(find.byKey(const Key('org-edit-TT-HT')), findsNothing);

    final f2 = Fake({
      'GET /org/units': (_, _) => {'items': units},
      'GET /org/unit-types': (_, _) => {'items': types},
      'PATCH /org/units/t': (_, _) => {'id': 't'},
      'GET /master/all': (_, _) => {'departments': []},
    });
    await tester.pumpWidget(const SizedBox());
    await tester.pumpWidget(ChangeNotifierProvider.value(value: stateFor(f2, ['master.read', 'org.manage']), child: const MaterialApp(home: Scaffold(body: OrgStructureScreen()))));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('org-create')), findsOneWidget);
    await tester.tap(find.byKey(const Key('org-edit-TT-HT')));
    await tester.pumpAndSettle();
    // Đơn vị cấp trên chỉ được chọn ngoài cây con của chính nó: TT-HT không tự xuất hiện trong danh sách cha.
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    final patch = f2.calls.where((c) => c.$1 == 'PATCH' && c.$2 == '/org/units/t').single.$3!;
    expect(patch['version'], 2);
    expect(patch['parent_id'], 'k');
    expect(patch['unit_type'], 'CENTER');
  });
}
