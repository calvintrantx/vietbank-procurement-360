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
import 'package:vietbank_procurement_360/screens/pr_detail_screen.dart';

// Phase MN-3 bổ sung (REQ-MN-013, AT-MN-09): tạo PR con từ màn hình chi tiết PR chính.
Map<String, dynamic> parent({bool canSplit = true, String? parentId}) {
  final d = (jsonDecode(File('test/fixtures/pr_detail_parent.json').readAsStringSync()) as Map).cast<String, dynamic>();
  return {...d, 'can_split': canSplit, 'parent_id': parentId};
}

void main() {
  Future<List<(String, String, Map<String, dynamic>?)>> pump(WidgetTester tester, Map<String, dynamic> pr, {List<String> perms = const ['pr.read', 'pr.split']}) async {
    final calls = <(String, String, Map<String, dynamic>?)>[];
    final client = MockClient((req) async {
      final path = req.url.path.replaceFirst('/api/v1', '');
      final body = req.body.isNotEmpty ? (jsonDecode(req.body) as Map).cast<String, dynamic>() : null;
      calls.add((req.method, path, body));
      Object? res;
      if (req.method == 'GET' && path == '/prs/p1') res = pr;
      if (req.method == 'GET' && path == '/prs/c1') res = {...pr, 'id': 'c1', 'code': 'PR-2026-0099', 'parent_id': 'p1', 'parent_code': 'PR-2026-0011'};
      if (req.method == 'POST' && path == '/prs/p1/children') res = {'id': 'c1', 'code': 'PR-2026-0099'};
      if (req.method == 'POST' && path == '/prs/p1/lines') res = {...pr, 'lines': [...(pr['lines'] as List), {...(pr['lines'] as List).first as Map, 'id': 'l3', 'line_no': 3, 'item_name': body!['item_name'], 'quantity': body['quantity'], 'uom': body['uom']}]};
      if (res == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
      return http.Response.bytes(utf8.encode(jsonEncode(res)), path.endsWith('/children') ? 201 : 200, headers: {'content-type': 'application/json; charset=utf-8'});
    });
    final s = AppState(ApiClient(client: client, baseUrl: 'http://test/api/v1'));
    s.user = CurrentUser({'id': 'u1', 'username': 'buyer1', 'fullName': 'Tester', 'roles': ['BUYER'], 'permissions': {for (final p in perms) p: 'all'}});
    tester.view.physicalSize = const Size(1440, 2400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final router = GoRouter(initialLocation: '/prs/p1', routes: [
      GoRoute(path: '/prs/:id', builder: (_, st) => Scaffold(body: PrDetailScreen(key: ValueKey(st.pathParameters['id']), id: st.pathParameters['id']!))),
    ]);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp.router(routerConfig: router)));
    await tester.pumpAndSettle();
    return calls;
  }

  testWidgets('splits a parent PR: quantity per remaining line, posts only lines with a quantity, opens the child', (tester) async {
    final calls = await pump(tester, parent());
    await tester.ensureVisible(find.byKey(const Key('pr-child-create')));
    await tester.tap(find.byKey(const Key('pr-child-create')));
    await tester.pumpAndSettle();
    // Dòng 2 chỉ còn 4 hộp (6 đã tách) nên nhãn ghi số còn lại
    expect(find.textContaining('2. Hộp mực (còn 4.000 hộp)'), findsOneWidget);
    final fields = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextFormField));
    // title, budget, split_note, q_l1, q_l2 (split_criteria là dropdown)
    await tester.enterText(fields.at(0), 'PR con máy in đợt 1');
    await tester.enterText(fields.at(1), '38000000');
    await tester.enterText(fields.at(3), '2');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final post = calls.where((c) => c.$1 == 'POST' && c.$2 == '/prs/p1/children').single.$3!;
    expect(post['title'], 'PR con máy in đợt 1');
    expect(post['budget_amount'], '38000000');
    expect(post['split_criteria'], 'LINE');
    expect(post['lines'], [{'source_line_id': 'l1', 'quantity': '2'}]);
    // Mở PR con vừa tạo
    expect(calls.any((c) => c.$1 == 'GET' && c.$2 == '/prs/c1'), isTrue);
  });

  testWidgets('blocks a split when no line has a quantity', (tester) async {
    final calls = await pump(tester, parent());
    await tester.ensureVisible(find.byKey(const Key('pr-child-create')));
    await tester.tap(find.byKey(const Key('pr-child-create')));
    await tester.pumpAndSettle();
    final fields = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextFormField));
    await tester.enterText(fields.at(0), 'PR con trống');
    await tester.enterText(fields.at(1), '1000');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    expect(find.text('Chọn ít nhất một dòng hàng với số lượng lớn hơn 0.'), findsOneWidget);
    expect(calls.where((c) => c.$1 == 'POST'), isEmpty);
  });

  testWidgets('adds a line to the parent PR from the detail screen', (tester) async {
    final calls = await pump(tester, parent());
    await tester.ensureVisible(find.byKey(const Key('pr-line-add')));
    await tester.tap(find.byKey(const Key('pr-line-add')));
    await tester.pumpAndSettle();
    final fields = find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextFormField));
    await tester.enterText(fields.at(0), 'Khay giấy bổ sung');
    await tester.enterText(fields.at(1), 'cái');
    await tester.enterText(fields.at(2), '3');
    await tester.enterText(fields.at(3), '1500000');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final post = calls.where((c) => c.$1 == 'POST' && c.$2 == '/prs/p1/lines').single.$3!;
    expect(post, {'item_name': 'Khay giấy bổ sung', 'uom': 'cái', 'quantity': '3', 'est_unit_price': '1500000'});
    expect(find.byKey(const Key('pr-line-3')), findsOneWidget);
  });

  testWidgets('no split button when the record does not allow it', (tester) async {
    await pump(tester, parent(canSplit: false));
    expect(find.byKey(const Key('pr-child-create')), findsNothing);
    expect(find.byKey(const Key('pr-line-add')), findsNothing);
    expect(find.byKey(const Key('pr-line-del-1')), findsNothing);
  });

  testWidgets('no split button on a child PR (one level only)', (tester) async {
    await pump(tester, parent(parentId: 'p0'));
    expect(find.byKey(const Key('pr-child-create')), findsNothing);
    expect(find.byKey(const Key('pr-line-add')), findsNothing);
  });
}
