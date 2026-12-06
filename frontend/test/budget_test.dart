import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/core/format.dart';
import 'package:vietbank_procurement_360/screens/budget_screens.dart';
import 'package:vietbank_procurement_360/screens/plan_screens.dart';

// Phase MN-2a: màn hình Ngân sách gốc và mục Chi tiết hạng mục của gói kế hoạch.
typedef Handler = Object? Function(Map<String, dynamic>? body, Uri url);

class Fake {
  Fake(this.routes);
  final Map<String, Handler> routes;
  final List<(String, String, Map<String, dynamic>?, Uri)> calls = [];
  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    final body = req.body.isEmpty ? null : (jsonDecode(req.body) as Map).cast<String, dynamic>();
    calls.add((req.method, path, body, req.url));
    final h = routes['${req.method} $path'];
    if (h == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
    return http.Response.bytes(utf8.encode(jsonEncode(h(body, req.url))), 200, headers: {'content-type': 'application/json; charset=utf-8'});
  });
  Iterable<(String, String, Map<String, dynamic>?, Uri)> where(String m, String p) => calls.where((c) => c.$1 == m && c.$2 == p);
}

AppState stateFor(Fake f, List<String> perms, {String id = 'u1'}) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': id, 'username': 'x', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
  return s;
}

Future<void> pump(WidgetTester tester, AppState s, Widget w) async {
  tester.view.physicalSize = const Size(1440, 1400);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(home: Scaffold(body: w))));
  await tester.pumpAndSettle();
}

const master = {'departments': [{'id': 'd1', 'code': 'IT', 'name_vi': 'Khối CNTT', 'name_en': 'IT'}], 'categories': [], 'purchase_types': []};

Map<String, dynamic> budgetRow(String status, {String createdBy = 'u2', List revisions = const []}) => {
  'id': 'b1', 'code': 'BG-IT-01', 'name': 'Hạ tầng CNTT', 'fiscal_year': DateTime.now().year, 'status': status, 'version': 2,
  'owner_department_id': 'd1', 'owner_department_name': 'Khối CNTT', 'expense_type': 'CAPEX', 'created_by': createdBy,
  'approved_amount_vnd': '1000000000', 'contingency_vnd': '100000000', 'original_amount_vnd': status == 'DRAFT' ? null : '1000000000',
  'package_count': 1, 'can_manage': true, 'can_approve': true,
  'figures': {'approved_vnd': '1000000000', 'contingency_vnd': '100000000', 'allocatable_vnd': '900000000', 'allocated_vnd': '600000000',
              'pending_vnd': '0', 'available_vnd': '300000000', 'committed_vnd': '0', 'paid_vnd': '0'},
  'packages': [{'id': 'p1', 'code': 'PL-2026-0001', 'name': 'Máy chủ', 'status': 'APPROVED', 'approved_amount_vnd': '600000000'}],
  'revisions': revisions,
};

void main() {
  testWidgets('Budget master: lists budgets with available amount, hides approve for the creator, approves a pending revision', (tester) async {
    final f = Fake({
      'GET /budgets': (_, _) => {'items': [budgetRow('APPROVED')], 'total': 1},
      'GET /master/all': (_, _) => master,
      'GET /budgets/b1': (_, _) => budgetRow('APPROVED', revisions: [
        {'id': 'r1', 'revision_no': 1, 'status': 'PENDING', 'old_amount_vnd': '1000000000', 'new_amount_vnd': '1200000000', 'reason': 'Bổ sung'},
      ]),
      'POST /budgets/b1/revisions/r1/decision': (_, _) => budgetRow('APPROVED'),
    });
    await pump(tester, stateFor(f, ['plan.read', 'plan.approve']), const BudgetsScreen());
    expect(find.text('BG-IT-01 · Hạ tầng CNTT'), findsOneWidget);
    expect(find.byKey(const Key('budget-create')), findsNothing); // thiếu budget.manage
    expect(find.textContaining(formatMoney('300000000', 'VND', 'vi')), findsWidgets);

    await tester.tap(find.byKey(const Key('budget-BG-IT-01')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('budget-fig-available_vnd')), findsOneWidget);
    expect(find.textContaining('PL-2026-0001 · Máy chủ'), findsOneWidget);
    expect(find.byKey(const Key('budget-revise')), findsOneWidget);
    await tester.tap(find.byKey(const Key('budget-rev-approve-1')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/budgets/b1/revisions/r1/decision').single.$3, {'decision': 'approve'});
  });

  testWidgets('Budget master: the creator does not see Approve on their own draft; another approver does', (tester) async {
    final f = Fake({
      'GET /budgets': (_, _) => {'items': [budgetRow('DRAFT', createdBy: 'u1')], 'total': 1},
      'GET /master/all': (_, _) => master,
      'GET /budgets/b1': (_, _) => budgetRow('DRAFT', createdBy: 'u1'),
      'POST /budgets/b1/actions': (_, _) => budgetRow('APPROVED', createdBy: 'u1'),
    });
    await pump(tester, stateFor(f, ['plan.read', 'plan.approve', 'budget.manage']), const BudgetsScreen());
    expect(find.byKey(const Key('budget-create')), findsOneWidget);
    await tester.tap(find.byKey(const Key('budget-BG-IT-01')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('budget-approve')), findsNothing);
    await tester.tap(find.text('Đóng'));
    await tester.pumpAndSettle();

    final f2 = Fake({
      'GET /budgets': (_, _) => {'items': [budgetRow('DRAFT', createdBy: 'u1')], 'total': 1},
      'GET /master/all': (_, _) => master,
      'GET /budgets/b1': (_, _) => budgetRow('DRAFT', createdBy: 'u1'),
      'POST /budgets/b1/actions': (_, _) => budgetRow('APPROVED', createdBy: 'u1'),
    });
    await tester.pumpWidget(const SizedBox());
    await pump(tester, stateFor(f2, ['plan.read', 'plan.approve'], id: 'u9'), const BudgetsScreen());
    await tester.tap(find.byKey(const Key('budget-BG-IT-01')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('budget-approve')));
    await tester.pumpAndSettle();
    expect(f2.where('POST', '/budgets/b1/actions').single.$3, {'action': 'approve', 'version': 2});
  });

  testWidgets('Plan line items: adds a line, shows the server total and the over-budget warning; read-only users see no edit controls', (tester) async {
    Map<String, dynamic> plan({List lines = const [], String total = '0.00', bool exceeds = false}) =>
        {'id': 'p1', 'currency': 'VND', 'lines': lines, 'lines_total': total, 'lines_exceed_budget': exceeds};
    var current = plan();
    final f = Fake({
      'POST /plans/p1/lines': (b, _) => current = plan(
        lines: [{'id': 'l1', 'line_no': 1, 'description': b!['description'], 'uom': b['uom'], 'quantity': b['quantity'], 'unit_price': b['unit_price'], 'line_total': '3870370.34', 'version': 1}],
        total: '3870370.34', exceeds: true),
    });
    final s = stateFor(f, ['plan.read', 'plan.update']);
    await pump(tester, s, StatefulBuilder(builder: (context, set) => SingleChildScrollView(
      child: PlanLinesSection(plan: current, editable: true, onChanged: (r) => set(() => current = r)),
    )));
    expect(find.text('Chưa có chi tiết hạng mục.'), findsOneWidget);
    await tester.tap(find.byKey(const Key('line-add')));
    await tester.pumpAndSettle();
    final fields = find.byType(TextFormField);
    await tester.enterText(fields.at(0), 'Máy chủ ứng dụng');
    await tester.enterText(fields.at(5), 'Bộ');
    await tester.enterText(fields.at(6), '3');
    await tester.enterText(fields.at(7), '1234567.89');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/plans/p1/lines').single.$3, {'description': 'Máy chủ ứng dụng', 'uom': 'Bộ', 'quantity': '3', 'unit_price': '1234567.89'});
    expect(find.byKey(const Key('line-1')), findsOneWidget);
    expect(find.byKey(const Key('line-total')), findsOneWidget);
    expect(find.byKey(const Key('line-exceeds')), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    await pump(tester, s, PlanLinesSection(plan: current, editable: false, onChanged: (_) {}));
    expect(find.byKey(const Key('line-add')), findsNothing);
    expect(find.byIcon(Icons.edit_outlined), findsNothing);
  });
}
