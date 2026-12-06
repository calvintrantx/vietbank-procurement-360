import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/assignment_screens.dart';
import 'package:vietbank_procurement_360/screens/contract_screens.dart';
import 'package:vietbank_procurement_360/screens/package_screens.dart';
import 'package:vietbank_procurement_360/screens/plan_screens.dart';
import 'package:vietbank_procurement_360/screens/ttms_screens.dart';
import 'package:vietbank_procurement_360/screens/rfq_screens.dart';
import 'package:vietbank_procurement_360/screens/users_about_screens.dart';
import 'package:vietbank_procurement_360/screens/vendor_screens.dart';
import 'package:vietbank_procurement_360/screens/security_screen.dart';
import 'package:vietbank_procurement_360/widgets/approval_matrix_tab.dart';
import 'package:vietbank_procurement_360/widgets/audit_tab.dart';
import 'package:vietbank_procurement_360/widgets/delivery_panel.dart';
import 'package:vietbank_procurement_360/widgets/documents_panel.dart';
import 'package:vietbank_procurement_360/widgets/forms.dart';
import 'package:vietbank_procurement_360/widgets/intake_sla_panel.dart';

/// Backend giả lập: ghi lại mọi lời gọi (method, path, body) và trả dữ liệu theo bảng route.
class Fake {
  Fake(this.routes);
  final Map<String, Object? Function(Map<String, dynamic>? body, Map<String, String> query)> routes;
  final List<(String, String, Map<String, dynamic>?)> calls = [];

  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    final body = req.body.isEmpty ? null : (jsonDecode(req.body) as Map).cast<String, dynamic>();
    calls.add((req.method, path, body));
    final h = routes['${req.method} $path'];
    if (h == null) {
      return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': 'nf $path'}}), 404);
    }
    final out = h(body, req.url.queryParameters);
    if (out is http.Response) return out; // kịch bản lỗi (4xx) dựng sẵn
    return http.Response.bytes(utf8.encode(jsonEncode(out)), 200, headers: {'content-type': 'application/json; charset=utf-8'});
  });

  Iterable<(String, String, Map<String, dynamic>?)> where(String method, String path) => calls.where((c) => c.$1 == method && c.$2 == path);
}

AppState stateFor(Fake f, List<String> perms) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({
    'id': 'u1',
    'username': 'x',
    'fullName': 'Tester',
    'roles': ['MANAGER'],
    'permissions': {for (final p in perms) p: 'all'},
  });
  return s;
}

Future<void> pumpScreen(WidgetTester tester, AppState s, Widget screen) async {
  tester.view.physicalSize = const Size(1440, 1200);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ChangeNotifierProvider.value(
      value: s,
      child: MaterialApp(home: Scaffold(body: screen)),
    ),
  );
  await tester.pumpAndSettle();
}

const master = {
  'departments': [
    {'id': 'd1', 'code': 'IT', 'name_vi': 'Khối CNTT', 'name_en': 'IT Division'},
  ],
  'categories': [],
  'purchase_types': [],
  'package_types': [
    {'code': 'INFRA_PACKAGE', 'name_vi': 'Gói mua sắm Thiết bị hạ tầng', 'name_en': 'Infra', 'pricing_mode': 'LUMP_SUM'},
  ],
};

Map<String, dynamic> planRow(String status) => {
  'id': 'p1',
  'code': 'KH-2026-0001',
  'name': 'Mua máy chủ',
  'status': status,
  'version': 3,
  'department_id': 'd1',
  'department_name': 'Khối CNTT',
  'department_name_en': 'IT Division',
  'expense_type': 'CAPEX',
  'plan_type': 'PLANNED',
  'proposed_amount': '500000000.00',
  'approved_amount_vnd': '0',
  'justification': 'Thay máy chủ hết khấu hao',
  'pr_links': [],
  'revisions': [],
  'figures': {'approved_vnd': '0', 'allocated_vnd': '0', 'available_vnd': '0', 'committed_vnd': '0', 'ordered_vnd': '0', 'paid_vnd': '0', 'remaining_vnd': '0'},
};

void main() {
  testWidgets('FormDialog validates required and money fields before returning values', (tester) async {
    final f = Fake({});
    Map<String, String>? result;
    await pumpScreen(
      tester,
      stateFor(f, []),
      Builder(
        builder: (c) => TextButton(
          onPressed: () async => result = await showFormDialog(c, title: 'Form', fields: const [FieldSpec('name', 'Tên', required: true), FieldSpec('amount', 'Tiền', type: FieldType.money, required: true)]),
          child: const Text('open'),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    expect(find.text('Bắt buộc'), findsNWidgets(2));
    await tester.enterText(find.byType(TextFormField).at(0), 'A');
    await tester.enterText(find.byType(TextFormField).at(1), '12abc');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    expect(find.text('Giá trị không hợp lệ'), findsOneWidget);
    await tester.enterText(find.byType(TextFormField).at(1), '1500000.50');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    expect(result, {'name': 'A', 'amount': '1500000.50'});
  });

  test('plan, contract and payment actions follow the status', () {
    expect(planActionsFor('DRAFT').map((a) => a.$1), ['submit']);
    expect(planActionsFor('UNIT_REVIEW').map((a) => a.$1), ['unit_confirm', 'unit_return']);
    expect(planActionsFor('SUBMITTED').map((a) => a.$1), ['approve', 'return']);
    expect(planActionsFor('CANCELLED'), isEmpty);
    expect(contractActionsFor('DRAFT'), ['activate', 'cancel']);
    expect(contractActionsFor('ACTIVE'), ['complete', 'terminate']);
    expect(contractActionsFor('COMPLETED'), isEmpty);
    expect(paymentActionsFor('SUBMITTED_TO_FINANCE'), contains('mark_paid'));
    expect(paymentActionsFor('PAID'), isEmpty);
  });

  testWidgets('Plans: lists items with summary, approves with an amount and shows only permitted actions', (tester) async {
    final f = Fake({
      'GET /plans': (_, _) => {'items': [planRow('SUBMITTED')], 'total': 1},
      'GET /plans/summary': (_, _) => {'approved_vnd': '8500000000', 'allocated_vnd': '0', 'committed_vnd': '0', 'paid_vnd': '0', 'remaining_vnd': '0'},
      'GET /master/all': (_, _) => master,
      'GET /plans/p1': (_, _) => planRow('SUBMITTED'),
      'POST /plans/p1/actions': (_, _) => planRow('APPROVED'),
    });
    await pumpScreen(tester, stateFor(f, ['plan.read', 'plan.approve']), const PlansScreen());
    expect(find.text('KH-2026-0001 · Mua máy chủ'), findsOneWidget);
    expect(find.text('8,5 tỷ'), findsOneWidget);
    expect(find.byKey(const Key('plan-create')), findsNothing); // thiếu plan.create

    await tester.tap(find.byKey(const Key('plan-KH-2026-0001')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('plan-act-approve')), findsOneWidget);
    expect(find.byKey(const Key('plan-act-return')), findsOneWidget);
    expect(find.byKey(const Key('plan-edit')), findsNothing);

    await tester.tap(find.byKey(const Key('plan-act-approve')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).first, '450000000');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final post = f.where('POST', '/plans/p1/actions').single.$3!;
    expect(post, {'action': 'approve', 'version': 3, 'approved_amount': '450000000'});
    expect(find.text('Đã duyệt'), findsWidgets);
  });

  testWidgets('TTMS: builds one TTMS from a whole-PR package line with a vendor and posts pr_id (no unit cost per item)', (tester) async {
    final f = Fake({
      'GET /ttms': (_, _) => {'items': [], 'total': 0},
      'GET /prs': (_, _) => {'items': [{'id': 'pr1', 'code': 'PR-2026-0001', 'title': 'Gói hạ tầng mạng', 'budget_amount': '800000000.00', 'package_type': 'INFRA_PACKAGE'}]},
      'GET /prs/pr1': (_, _) => {'id': 'pr1', 'lines': []},
      'GET /vendors': (_, _) => {'items': [{'id': 'v1', 'code': 'NCC-00001', 'name': 'Công ty ABC'}]},
      'POST /ttms': (_, _) => {'id': 't1', 'code': 'TTMS-2026-0001', 'title': 'TTMS hạ tầng', 'status': 'DRAFT', 'version': 1, 'total_vnd': '880000000', 'prepared_by_name': 'Tester', 'lines': [], 'approvals': [], 'comments': [], 'allowed_actions': ['edit', 'submit', 'cancel']},
      'GET /ttms/t1': (_, _) => {'id': 't1', 'code': 'TTMS-2026-0001', 'title': 'TTMS hạ tầng', 'status': 'DRAFT', 'version': 1, 'total_vnd': '880000000', 'prepared_by_name': 'Tester', 'lines': [], 'approvals': [], 'comments': [], 'allowed_actions': ['edit', 'submit', 'cancel']},
    });
    await pumpScreen(tester, stateFor(f, ['ttms.read', 'ttms.create']), const TtmsListScreen());
    await tester.tap(find.byKey(const Key('ttms-create')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('ttms-title')), 'TTMS hạ tầng');
    await tester.tap(find.byKey(const Key('ttms-save')));
    await tester.pumpAndSettle();
    expect(find.text('Cần ít nhất một dòng.'), findsWidgets); // chưa có dòng nào

    await tester.tap(find.byKey(const Key('ttms-add-line')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('pick-pr-PR-2026-0001')));
    await tester.pumpAndSettle();
    expect(find.text('Cả gói theo ngân sách PR'), findsWidgets);
    // Giá trị gói mặc định = ngân sách PR
    expect(tester.widget<TextField>(find.byKey(const Key('ttms-price'))).controller!.text, '800000000.00');
    await tester.tap(find.byKey(const Key('ttms-vendor')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('NCC-00001 · Công ty ABC').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('ttms-line-ok')));
    await tester.pumpAndSettle();
    expect(find.textContaining('880.000.000'), findsWidgets); // 800 triệu + VAT 10%

    await tester.tap(find.byKey(const Key('ttms-save')));
    await tester.pumpAndSettle();
    final body = f.where('POST', '/ttms').single.$3!;
    expect(body['title'], 'TTMS hạ tầng');
    final line = (body['lines'] as List).single as Map;
    expect(line['pr_id'], 'pr1');
    expect(line.containsKey('pr_line_id'), isFalse);
    expect(line['vendor_id'], 'v1');
    expect(line['quantity'], '1');
    expect(line['unit_price'], '800000000.00');
    expect(find.text('TTMS-2026-0001 · TTMS hạ tầng'), findsWidgets); // mở chi tiết sau khi tạo
    expect(find.byKey(const Key('ttms-act-submit')), findsOneWidget);
  });

  testWidgets('TTMS: opens from a drill-down link and shows a blocked final approval in a readable dialog (not behind the barrier)', (tester) async {
    Map<String, dynamic> t() => {'id': 't1', 'code': 'TTMS-2026-0001', 'title': 'TTMS hạ tầng', 'status': 'INTERNAL_REVIEW', 'version': 3, 'total_vnd': '110000000',
      'prepared_by_name': 'Người lập', 'lines': [], 'approvals': [], 'comments': [], 'can_update': false, 'allowed_actions': ['approve', 'reject', 'return']};
    final f = Fake({
      'GET /ttms': (_, _) => {'items': [t()], 'total': 1},
      'GET /ttms/t1': (_, _) => t(),
      'GET /documents': (_, _) => {'items': [], 'can_download': true},
      'POST /ttms/t1/decision': (_, _) => http.Response(jsonEncode({'error': {'code': 'FINAL_DOCUMENT_REQUIRED', 'message': 'Upload the approved TTMS PDF'}}), 422,
          headers: {'content-type': 'application/json'}),
    });
    await pumpScreen(tester, stateFor(f, ['ttms.read', 'ttms.approve']), const TtmsListScreen(openId: 't1'));
    expect(find.text('TTMS-2026-0001 · TTMS hạ tầng'), findsWidgets); // mở sẵn chi tiết (?open=)
    await tester.tap(find.byKey(const Key('ttms-act-approve')));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Xác nhận'));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/ttms/t1/decision').single.$3, {'action': 'approve', 'version': 3});
    expect(tester.widget<Text>(find.byKey(const Key('error-dialog-text'))).data, 'Cần tải lên bản TTMS đã duyệt (PDF) hoặc bản đã ký trước khi phê duyệt bước cuối.');
  });

  testWidgets('TTMS: vendor list offers ACTIVE and CONDITIONAL vendors once each', (tester) async {
    final f = Fake({
      'GET /ttms': (_, _) => {'items': [], 'total': 0},
      'GET /prs': (_, _) => {'items': [{'id': 'pr1', 'code': 'PR-2026-0001', 'title': 'Gói mạng', 'budget_amount': '100000000.00'}]},
      'GET /prs/pr1': (_, _) => {'id': 'pr1', 'lines': []},
      'GET /vendors': (_, q) => {'items': q['status'] == 'CONDITIONAL'
          ? [{'id': 'v2', 'code': 'NCC-00002', 'name': 'Công ty Có điều kiện'}]
          : [{'id': 'v1', 'code': 'NCC-00001', 'name': 'Công ty ABC'}]},
    });
    await pumpScreen(tester, stateFor(f, ['ttms.read', 'ttms.create']), const TtmsListScreen());
    await tester.tap(find.byKey(const Key('ttms-create')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('ttms-add-line')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('pick-pr-PR-2026-0001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('ttms-vendor')));
    await tester.pumpAndSettle();
    expect(find.text('NCC-00001 · Công ty ABC'), findsWidgets);
    expect(find.text('NCC-00002 · Công ty Có điều kiện'), findsWidgets);
    expect(f.calls.where((c) => c.$2 == '/vendors').length, 2);
  });

  testWidgets('Contracts: hides values the viewer may not see and offers payment actions by status', (tester) async {
    Map<String, dynamic> detail(String payStatus) => {
      'id': 'c1',
      'code': 'HD-2026-0001',
      'title': 'Hợp đồng hạ tầng',
      'status': 'ACTIVE',
      'version': 2,
      'doc_type': 'CONTRACT',
      'vendor_code': 'NCC-00001',
      'vendor_name': 'Công ty ABC',
      'total_vnd': '880000000',
      'can_update': true,
      'can_request_payment': true,
      'summary': {'paid_to_date': '0.00', 'outstanding': '880000000.00', 'overdue_milestones': 0},
      'lines': [],
      'milestones': [
        {'id': 'm1', 'seq': 1, 'description': 'Tạm ứng 30%', 'derived_status': 'NOT_DUE', 'planned_total_vnd': '264000000', 'paid_to_date': '0.00', 'outstanding': '264000000.00'},
      ],
      'payments': [
        {'id': 'pay1', 'code': 'PMT-2026-0001', 'milestone_id': 'm1', 'payment_type': 'ADVANCE', 'status': payStatus, 'amount_vnd': '264000000', 'version': 4},
      ],
    };
    final f = Fake({
      'GET /contracts': (_, _) => {
        'items': [
          {'id': 'c1', 'code': 'HD-2026-0001', 'title': 'Hợp đồng hạ tầng', 'vendor_name': 'Công ty ABC', 'doc_type': 'CONTRACT', 'status': 'ACTIVE', 'total_vnd': null},
        ],
      },
      'GET /contracts/c1': (_, _) => detail('SUBMITTED_TO_FINANCE'),
      'POST /contracts/payments/pay1/actions': (_, _) => detail('PAID'),
      // AT-MN-24: chỉ xác nhận Đã thanh toán khi đề nghị đã có chứng từ.
      'GET /documents': (_, _) => {
        'items': [
          {'id': 'doc1', 'filename': 'unc.pdf', 'doc_kind': 'PAYMENT_EVIDENCE'},
        ],
      },
    });
    await pumpScreen(tester, stateFor(f, ['contract.read']), const ContractsScreen());
    expect(find.textContaining('Ẩn theo phân quyền'), findsOneWidget); // total_vnd null -> không hiện 0
    await tester.tap(find.byKey(const Key('ct-HD-2026-0001')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Tạm ứng 30%'), findsOneWidget);
    expect(find.byKey(const Key('pay-act-PMT-2026-0001-mark_paid')), findsOneWidget);
    expect(find.byKey(const Key('pay-act-PMT-2026-0001-approve')), findsNothing);
    expect(find.byKey(const Key('ct-act-complete')), findsOneWidget);
    await tester.tap(find.byKey(const Key('pay-act-PMT-2026-0001-mark_paid')));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(TextFormField).at(1)); // mã tham chiếu
    await tester.enterText(find.byType(TextFormField).at(1), 'UNC-001');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final body = f.where('POST', '/contracts/payments/pay1/actions').single.$3!;
    expect(body['action'], 'mark_paid');
    expect(body['version'], 4);
    expect(body['payment_ref'], 'UNC-001');
    expect(body['actual_date'], isNotEmpty);
    expect(body['evidence_document_id'], 'doc1');
    expect(find.byKey(const Key('pay-act-PMT-2026-0001-mark_paid')), findsNothing); // đã PAID
  });

  testWidgets('Packages: lists with pricing mode and lets only master.manage users switch a package off', (tester) async {
    final f = Fake({
      'GET /master/package-types': (_, _) => {
        'items': [
          {'code': 'INFRA_PACKAGE', 'name_vi': 'Gói mua sắm Thiết bị hạ tầng', 'name_en': 'Infra', 'pricing_mode': 'LUMP_SUM', 'is_active': true, 'pr_count': 2, 'sort_order': 2},
          {'code': 'EVENT_PACKAGE', 'name_vi': 'Gói mua sắm Sự kiện', 'name_en': 'Event', 'pricing_mode': 'MIXED', 'is_active': true, 'pr_count': 0, 'sort_order': 6},
        ],
      },
      'GET /master/all': (_, _) => master,
      'PATCH /master/package-types/EVENT_PACKAGE': (_, _) => {'code': 'EVENT_PACKAGE'},
    });
    await pumpScreen(tester, stateFor(f, ['master.read']), const PackageTypesScreen());
    expect(find.text('Gói mua sắm Thiết bị hạ tầng'), findsOneWidget);
    expect(find.textContaining('Trọn gói (theo ngân sách PR)'), findsOneWidget);
    expect(find.textContaining('Hỗn hợp (cả hai)'), findsOneWidget);
    expect(find.byType(Switch), findsNothing); // chỉ xem
    expect(find.byKey(const Key('pkg-create')), findsNothing);

    final f2 = Fake({
      'GET /master/package-types': (_, _) => {
        'items': [
          {'code': 'EVENT_PACKAGE', 'name_vi': 'Gói mua sắm Sự kiện', 'name_en': 'Event', 'pricing_mode': 'MIXED', 'is_active': true, 'pr_count': 0, 'sort_order': 6},
        ],
      },
      'GET /master/all': (_, _) => master,
      'PATCH /master/package-types/EVENT_PACKAGE': (_, _) => {'code': 'EVENT_PACKAGE'},
    });
    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    await pumpScreen(tester, stateFor(f2, ['master.read', 'master.manage']), const PackageTypesScreen());
    expect(find.byKey(const Key('pkg-create')), findsOneWidget);
    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(f2.where('PATCH', '/master/package-types/EVENT_PACKAGE').single.$3, {'is_active': false});
  });

  testWidgets('Audit tab: lists entries, filters by entity, reports chain verification', (tester) async {
    final f = Fake({
      'GET /audit-logs': (_, q) => {
        'items': [
          {'id': '9', 'occurred_at': '2026-11-27T01:00:00Z', 'actor_username': 'manager', 'action': 'PLAN_APPROVE', 'entity': q['entity'] ?? 'plan', 'entity_id': 'p1', 'ip': '10.0.0.1'},
        ],
        'total': 1,
      },
      'GET /audit-logs/verify': (_, _) => {'valid': true, 'checked': 42},
    });
    await pumpScreen(tester, stateFor(f, ['audit.read']), const Scaffold(body: AuditTab()));
    expect(find.text('PLAN_APPROVE'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('audit-entity')), 'ttms');
    await tester.tap(find.byKey(const Key('audit-search')));
    await tester.pumpAndSettle();
    expect(f.calls.where((c) => c.$2 == '/audit-logs').length, 2);
    expect(find.text('ttms'), findsWidgets);
    await tester.tap(find.byKey(const Key('audit-verify')));
    await tester.pumpAndSettle();
    expect(find.textContaining('42'), findsWidgets);
    expect(find.byKey(const Key('audit-verify-result')), findsOneWidget);
  });

  testWidgets('Users: add/edit controls only for user.manage; edit sends only changed fields', (tester) async {
    Map<String, Object?> user(String status) => {
      'id': 'u9', 'username': 'buyer9', 'full_name': 'Nguyễn Mua', 'title': 'CV', 'status': status, 'roles': ['PURCHASER'],
      'team_name': null, 'department_name': 'Mua sắm', 'mfa_enabled': false, 'last_login_at': null,
    };
    Fake mk() => Fake({
      'GET /users': (_, _) => {'items': [user('locked')]},
      'GET /roles': (_, _) => {
        'roles': [
          {'code': 'PURCHASER', 'name_vi': 'Chuyên viên', 'name_en': 'Purchaser', 'permissions': {}},
          {'code': 'MANAGER', 'name_vi': 'Trưởng phòng', 'name_en': 'Manager', 'permissions': {}},
        ],
        'permissions': [],
      },
      'PATCH /users/u9': (_, _) => {'id': 'u9'},
    });
    final ro = mk();
    await pumpScreen(tester, stateFor(ro, ['user.read']), const UsersScreen());
    expect(find.text('buyer9'), findsOneWidget);
    expect(find.byKey(const Key('user-add')), findsNothing);
    expect(find.byKey(const Key('user-edit-buyer9')), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    final rw = mk();
    await pumpScreen(tester, stateFor(rw, ['user.read', 'user.manage']), const UsersScreen());
    expect(find.byKey(const Key('user-add')), findsOneWidget);
    await tester.tap(find.byKey(const Key('user-edit-buyer9')));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextFormField, 'Họ và tên *'), 'Nguyễn Mua Hàng');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final body = rw.where('PATCH', '/users/u9').single.$3!;
    expect(body, {'full_name': 'Nguyễn Mua Hàng'});
  });

  testWidgets('Intake & SLA panel: checklist, decision with conditions, milestone completion', (tester) async {
    Map<String, dynamic> pr({bool empty = false}) => {
      'id': 'pr1',
      'status': 'SUBMITTED',
      'version': 4,
      'intake': {
        'checklist': {
          'items': empty
              ? []
              : [
                  {'id': 'i1', 'name': 'Thuyết minh nhu cầu', 'requirement': 'MANDATORY', 'status': 'MISSING', 'note': null},
                  {'id': 'i2', 'name': 'Báo giá tham khảo', 'requirement': 'OPTIONAL', 'status': 'ACCEPTED', 'note': null},
                ],
          'missing_mandatory': 1,
        },
        'latest_decision': null,
      },
      'sla': empty
          ? null
          : {
              'milestones': [
                {'code': 'INTAKE', 'seq': 1, 'name_vi': 'Tiếp nhận', 'name_en': 'Intake', 'target_days': 2, 'status': 'OPEN', 'state': 'ON_TRACK', 'elapsed_days': 1},
                {'code': 'RFQ', 'seq': 2, 'name_vi': 'Hỏi giá', 'name_en': 'RFQ', 'target_days': 5, 'status': 'DONE', 'state': 'DONE_ON_TIME', 'elapsed_days': 4},
              ],
              'pauses': [],
              'summary': {'total_lead_time_days': 5, 'target_total_days': 7, 'compliance_pct': 100, 'overdue_count': 0},
            },
    };
    final f = Fake({
      'POST /prs/pr1/intake-decisions': (_, _) => pr(),
      'POST /prs/pr1/sla/milestones/INTAKE/complete': (_, _) => pr(),
      'POST /prs/pr1/intake/initialize': (_, _) => pr(),
    });
    Map<String, dynamic>? latest;
    Widget panel(Map<String, dynamic> p) => SingleChildScrollView(child: IntakeSlaPanel(pr: p, onChanged: (n) => latest = n));
    await pumpScreen(tester, stateFor(f, ['pr.read', 'pr.transition']), panel(pr()));
    expect(find.text('Thuyết minh nhu cầu'), findsOneWidget);
    expect(find.text('1. Tiếp nhận'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('decide-ACCEPT_WITH_CONDITIONS')));
    await tester.tap(find.byKey(const Key('decide-ACCEPT_WITH_CONDITIONS')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Xác nhận'));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/prs/pr1/intake-decisions'), isEmpty); // thiếu điều kiện: bị chặn
    await tester.enterText(find.byType(TextFormField), 'Bổ sung báo giá trong 3 ngày');
    await tester.tap(find.text('Xác nhận'));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/prs/pr1/intake-decisions').single.$3, {'decision': 'ACCEPT_WITH_CONDITIONS', 'version': 4, 'conditions': 'Bổ sung báo giá trong 3 ngày'});
    expect(latest, isNotNull);
    expect(find.byKey(const Key('ms-done-RFQ')), findsNothing); // mốc đã xong thì không còn nút
    await tester.ensureVisible(find.byKey(const Key('ms-done-INTAKE')));
    await tester.tap(find.byKey(const Key('ms-done-INTAKE')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/prs/pr1/sla/milestones/INTAKE/complete').length, 1);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    final ro = Fake({});
    await pumpScreen(tester, stateFor(ro, ['pr.read']), panel(pr()));
    expect(find.byKey(const Key('decide-ACCEPT')), findsNothing);
    expect(find.byKey(const Key('ms-done-INTAKE')), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    await pumpScreen(tester, stateFor(f, ['pr.read', 'pr.transition']), panel(pr(empty: true)));
    expect(find.byKey(const Key('intake-init')), findsOneWidget);
  });

  testWidgets('Handover: receiver can acknowledge, temporary handover can be reverted, workload is listed', (tester) async {
    Map<String, dynamic> ho(String id, String to, String type, {String? acked}) => {
      'id': id, 'from_user_id': 'ux', 'from_name': 'Đỗ Thị Hoa', 'to_user_id': to, 'to_name': 'Hoàng Văn Em', 'assignment_type': type,
      'valid_until': type == 'PERMANENT' ? null : '2026-12-31', 'reason': 'Nghỉ phép 2 tuần', 'pr_count': 3, 'task_count': 5,
      'acknowledged_at': acked, 'active_assignments': 3, 'expired': false,
    };
    final f = Fake({
      'GET /assignments/handovers': (_, _) => {'items': [ho('h1', 'u1', 'LEAVE_COVER'), ho('h2', 'other', 'PERMANENT')]},
      'GET /assignments/workload': (_, _) => {
        'items': [
          {'user_id': 'u1', 'full_name': 'Hoàng Văn Em', 'username': 'buyer1', 'team_code': 'PROC-IT', 'pr_pic_open': 4, 'pr_backup_open': 2, 'pr_overdue': 1, 'tasks_open': 3, 'tasks_overdue': 0, 'sla_overdue': 1, 'sla_at_risk': 2, 'covering_for': 1, 'on_leave': false, 'load_score': 6.1, 'load_level': 'NORMAL'},
        ],
      },
      'POST /assignments/handovers/h1/acknowledge': (_, _) => {'id': 'h1'},
      'POST /assignments/handovers/h1/revert': (_, _) => {'id': 'h1'},
    });
    await pumpScreen(tester, stateFor(f, ['pr.assign']), const AssignmentsScreen());
    expect(find.byKey(const Key('ho-add')), findsOneWidget);
    expect(find.byKey(const Key('ho-ack-h1')), findsOneWidget);
    expect(find.byKey(const Key('ho-ack-h2')), findsNothing); // không phải người nhận
    expect(find.byKey(const Key('ho-revert-h2')), findsNothing); // bàn giao vĩnh viễn không hoàn nguyên
    await tester.tap(find.byKey(const Key('ho-ack-h1')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/assignments/handovers/h1/acknowledge').length, 1);
    await tester.tap(find.byKey(const Key('ho-revert-h1')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/assignments/handovers/h1/revert').length, 1);
    await tester.tap(find.text('Khối lượng công việc'));
    await tester.pumpAndSettle();
    expect(find.text('Hoàng Văn Em'), findsWidgets);
    expect(find.text('6.1'), findsOneWidget);
    expect(find.text('Bình thường'), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    await pumpScreen(tester, stateFor(f, ['task.read']), const AssignmentsScreen());
    expect(find.byKey(const Key('ho-add')), findsNothing);
  });

  testWidgets('SLA pauses: another user approves a pending pause, requester cannot; approved pause can be ended', (tester) async {
    Map<String, dynamic> pr(String requester) => {
      'id': 'pr1', 'status': 'RFQ', 'version': 2,
      'intake': {'checklist': {'items': [], 'missing_mandatory': 0}, 'latest_decision': null},
      'sla': {
        'milestones': [],
        'pauses': [
          {'id': 'z1', 'status': 'PENDING', 'waiting_party': 'VENDOR', 'reason': 'Chờ NCC bổ sung báo giá', 'start_date': '2026-11-20', 'end_date': null, 'requested_by': requester, 'requested_by_name': 'A'},
          {'id': 'z2', 'status': 'APPROVED', 'waiting_party': 'LEGAL', 'reason': 'Chờ ý kiến pháp chế', 'start_date': '2026-11-10', 'end_date': null, 'requested_by': 'ux', 'requested_by_name': 'B'},
        ],
        'summary': {'total_lead_time_days': 5, 'target_total_days': 7, 'compliance_pct': null, 'overdue_count': 0},
      },
    };
    final f = Fake({
      'POST /prs/pr1/sla/pauses/z1/decision': (_, _) => pr('ux'),
      'POST /prs/pr1/sla/pauses/z2/end': (_, _) => pr('ux'),
    });
    await pumpScreen(tester, stateFor(f, ['pr.read', 'pr.transition', 'pr.update']), SingleChildScrollView(child: IntakeSlaPanel(pr: pr('ux'), onChanged: (_) {})));
    expect(find.byKey(const Key('pause-request')), findsOneWidget);
    await tester.ensureVisible(find.byKey(const Key('pause-approve-z1')));
    await tester.tap(find.byKey(const Key('pause-approve-z1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Xác nhận'));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/prs/pr1/sla/pauses/z1/decision').single.$3, {'decision': 'approve'});
    await tester.ensureVisible(find.byKey(const Key('pause-end-z2')));
    await tester.tap(find.byKey(const Key('pause-end-z2')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/prs/pr1/sla/pauses/z2/end').length, 1);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    // người yêu cầu (u1) không được tự duyệt: nút duyệt bị ẩn
    await pumpScreen(tester, stateFor(f, ['pr.read', 'pr.transition', 'pr.update']), SingleChildScrollView(child: IntakeSlaPanel(pr: pr('u1'), onChanged: (_) {})));
    expect(find.byKey(const Key('pause-approve-z1')), findsNothing);
  });
  testWidgets('Approval matrix: maker edits thresholds and submits a proposal; checker approves only others\' proposals', (tester) async {
    Map<String, Object?> row(int step, String role, String name) => {
      'id': 'm$step', 'pr_type': null, 'min_amount_vnd': '0', 'max_amount_vnd': '100000000', 'step_no': step,
      'required_role_code': role, 'level_name': name, 'approver_user_id': null, 'approver_name': null,
    };
    Map<String, Object?> proposal(String id, String by) => {
      'id': id, 'items': [], 'reason': 'Đổi ngưỡng', 'status': 'pending', 'proposed_at': '2026-11-28T02:00:00Z',
      'proposed_by': by, 'proposed_by_name': 'Người soạn', 'decided_at': null, 'decided_by_name': null, 'decision_comment': null,
    };
    final f = Fake({
      'GET /master/approval-matrix': (_, _) => {'items': [row(1, 'MANAGER', 'Cấp 1 - Trưởng phòng'), row(2, 'DIRECTOR', 'Cấp 2 - Giám đốc')]},
      'GET /master/approval-matrix/proposals': (_, _) => {'items': [proposal('own', 'u1'), proposal('other', 'u2')]},
      'GET /users': (_, _) => {'items': []},
      'GET /roles': (_, _) => {'roles': [], 'permissions': []},
      'POST /master/approval-matrix/proposals': (_, _) => {'id': 'new', 'status': 'pending'},
      'POST /master/approval-matrix/proposals/other/decision': (_, _) => {'id': 'other', 'status': 'approved'},
    });
    await pumpScreen(tester, stateFor(f, ['master.read', 'master.manage', 'master.approve_config']), const ApprovalMatrixTab());
    expect(find.text('Cấp 1 - Trưởng phòng'), findsOneWidget);
    expect(find.text('Cấp 2 - Giám đốc'), findsOneWidget);
    // người soạn (u1) không thấy nút duyệt đề xuất của chính mình; thấy nút cho đề xuất của người khác
    expect(find.byKey(const Key('matrix-approve-own')), findsNothing);
    expect(find.byKey(const Key('matrix-approve-other')), findsOneWidget);
    expect(tester.widget<FilledButton>(find.byKey(const Key('matrix-submit'))).onPressed, isNull);

    await tester.tap(find.byTooltip('Sửa ngưỡng tiền'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextFormField, 'Đến, không gồm (VND)'), '200000000');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('matrix-submit')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).last, 'Nâng ngưỡng cấp 1 lên 200 triệu');
    await tester.tap(find.text('Xác nhận'));
    await tester.pumpAndSettle();
    final sent = f.where('POST', '/master/approval-matrix/proposals').single.$3!;
    expect(sent['reason'], 'Nâng ngưỡng cấp 1 lên 200 triệu');
    final items = (sent['items'] as List).cast<Map>();
    expect(items.length, 2);
    expect(items.every((e) => e['max_amount_vnd'] == '200000000' && e['min_amount_vnd'] == '0'), isTrue);

    await tester.ensureVisible(find.byKey(const Key('matrix-approve-other')));
    await tester.tap(find.byKey(const Key('matrix-approve-other')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/master/approval-matrix/proposals/other/decision').single.$3, {'decision': 'approve'});
  });
  testWidgets('Vendors: list, detail with due diligence and scorecard, add scorecard sends integer scores; no manage = no add buttons', (tester) async {
    Map<String, Object?> detail() => {
      'id': 'v1', 'code': 'NCC-00001', 'name': 'Công ty ABC', 'tax_code': '0312345678', 'vendor_type': 'OEM', 'status': 'ACTIVE',
      'contact_name': 'Lan', 'email': 'a@vendor.test', 'phone': null,
      'due_diligence': [{'id': 'd1', 'check_type': 'LEGAL', 'result': 'PASS', 'valid_until': '2027-06-30', 'notes': 'Đủ giấy phép', 'checked_at': '2026-11-20T00:00:00Z', 'checked_by_name': 'Kiểm tra viên', 'verification_status': 'UNVERIFIED'}],
      'scorecards': [{'id': 's1', 'period': '2026-Q3', 'quality': 4, 'delivery': 3, 'price': 5, 'service': 2, 'compliance': 4, 'total_score': '73.00', 'comment': null, 'evaluated_at': '2026-10-01T00:00:00Z', 'evaluated_by_name': 'Kiểm tra viên'}],
      'average_score': 73,
    };
    Fake mk() => Fake({
      'GET /vendors': (_, _) => {'items': [{'id': 'v1', 'code': 'NCC-00001', 'name': 'Công ty ABC', 'tax_code': '0312345678', 'vendor_type': 'OEM', 'status': 'ACTIVE', 'contact_name': 'Lan', 'email': 'a@vendor.test'}], 'total': 1},
      'GET /vendors/v1': (_, _) => detail(),
      'POST /vendors/v1/scorecards': (_, _) => {'id': 's2'},
      // MN-6b: tiêu chí lấy từ cấu hình đang hiệu lực (ở đây: bộ mặc định).
      'GET /vendors/scorecard-config': (_, _) => {'source': 'DEFAULT', 'code': null, 'version_no': null, 'payload': {'criteria': [
        for (final (c, n, w) in const [('quality', 'Chất lượng', 30), ('delivery', 'Giao hàng', 25), ('price', 'Giá', 20), ('service', 'Dịch vụ', 15), ('compliance', 'Tuân thủ', 10)])
          {'code': c, 'name_vi': n, 'weight': w},
      ]}},
    });
    final ro = mk();
    await pumpScreen(tester, stateFor(ro, ['vendor.read']), const VendorsScreen());
    expect(find.byKey(const Key('vendor-add')), findsNothing);
    await tester.tap(find.byKey(const Key('vendor-NCC-00001')));
    await tester.pumpAndSettle();
    expect(find.textContaining('2026-Q3 · 73.00/100'), findsOneWidget);
    expect(find.textContaining('Đủ giấy phép'), findsOneWidget);
    expect(find.byKey(const Key('vendor-score-add')), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    final rw = mk();
    await pumpScreen(tester, stateFor(rw, ['vendor.read', 'vendor.manage']), const VendorsScreen());
    expect(find.byKey(const Key('vendor-add')), findsOneWidget);
    await tester.tap(find.byKey(const Key('vendor-NCC-00001')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('vendor-score-add')));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextFormField, 'Kỳ đánh giá *'), '2026-Q4');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final body = rw.where('POST', '/vendors/v1/scorecards').single.$3!;
    expect(body, {'period': '2026-Q4', 'scores': {'quality': 3, 'delivery': 3, 'price': 3, 'service': 3, 'compliance': 3}});
  });
  testWidgets('RFQ detail: comparison shows ranks; award button only for an eligible user; quote form blocks submit without a vendor', (tester) async {
    Map<String, Object?> rfq({required String status, required bool canAward}) => {
      'id': 'r1', 'code': 'RFQ-2026-0001', 'kind': 'RFQ', 'title': 'RFQ thiết bị', 'status': status, 'currency': 'VND', 'pr_code': 'PR-2026-0001', 'pr_title': 'Mua thiết bị',
      'due_date': null, 'awarded_vendor_id': null, 'award_reason': null, 'can_manage': true, 'can_award': canAward,
      'items': [{'id': 'i1', 'line_no': 1, 'description': 'Máy chủ', 'uom': 'cái', 'quantity': '2.000'}],
      'invitations': [
        {'vendor_id': 'v1', 'vendor_code': 'NCC-1', 'vendor_name': 'An', 'vendor_status': 'ACTIVE', 'has_quote': true},
        {'vendor_id': 'v2', 'vendor_code': 'NCC-2', 'vendor_name': 'Bình', 'vendor_status': 'ACTIVE', 'has_quote': true},
        {'vendor_id': 'v3', 'vendor_code': 'NCC-3', 'vendor_name': 'Chi', 'vendor_status': 'ACTIVE', 'has_quote': false},
      ],
      'comparison': {
        'quote_count': 2, 'fewer_than_three': true, 'lowest_vendor_id': 'v2',
        'quotes': [
          {'vendor_id': 'v2', 'vendor_code': 'NCC-2', 'vendor_name': 'Bình', 'vat_rate': '10.000', 'amount_before_vat': '190000000.00', 'vat_amount': '19000000.00', 'total_amount': '209000000.00', 'delivery_days': 30, 'rank': 1, 'delta_pct': '0.00'},
          {'vendor_id': 'v1', 'vendor_code': 'NCC-1', 'vendor_name': 'An', 'vat_rate': '10.000', 'amount_before_vat': '200000000.00', 'vat_amount': '20000000.00', 'total_amount': '220000000.00', 'delivery_days': null, 'rank': 2, 'delta_pct': '5.26'},
        ],
        'items': [{'id': 'i1', 'line_no': 1, 'description': 'Máy chủ', 'uom': 'cái', 'quantity': '2.000', 'prices': [
          {'vendor_id': 'v2', 'unit_price': '95000000.00', 'amount': '190000000.00', 'is_lowest': true},
          {'vendor_id': 'v1', 'unit_price': '100000000.00', 'amount': '200000000.00', 'is_lowest': false},
        ]}],
      },
    };
    final f1 = Fake({'GET /rfqs/r1': (_, _) => rfq(status: 'CLOSED', canAward: false)});
    await pumpScreen(tester, stateFor(f1, ['rfq.read', 'rfq.manage']), const RfqDetailScreen(id: 'r1'));
    expect(find.textContaining('dưới 3 báo giá'), findsOneWidget);
    expect(find.textContaining('#2 (+5.26%)'), findsOneWidget);
    expect(find.byKey(const Key('rfq-award')), findsNothing);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    final f2 = Fake({'GET /rfqs/r1': (_, _) => rfq(status: 'CLOSED', canAward: true), 'POST /rfqs/r1/award': (_, _) => {'id': 'r1', 'status': 'AWARDED'}});
    await pumpScreen(tester, stateFor(f2, ['rfq.read', 'rfq.manage', 'rfq.award']), const RfqDetailScreen(id: 'r1'));
    expect(find.byKey(const Key('rfq-award')), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    final f3 = Fake({'GET /rfqs/r1': (_, _) => rfq(status: 'ISSUED', canAward: false), 'POST /rfqs/r1/quotes': (_, _) => {}});
    await pumpScreen(tester, stateFor(f3, ['rfq.read', 'rfq.manage']), const RfqDetailScreen(id: 'r1'));
    await tester.tap(find.byKey(const Key('rfq-quote')));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextFormField, '1. Máy chủ (2.000 cái) *'), '98000000');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final posted = f3.where('POST', '/rfqs/r1/quotes');
    // chưa chọn nhà cung cấp: form phải chặn gửi (trường bắt buộc)
    expect(posted, isEmpty);
  });

  testWidgets('Documents panel: lists files with scan status; only PDFs get share links, shown once; read-only users cannot upload or share', (tester) async {
    Map<String, Object?> docs() => {
      'can_download': true,
      'items': [
        {'id': 'd1', 'doc_kind': 'CONTRACT_SIGNED', 'filename': 'hop-dong.pdf', 'mime_type': 'application/pdf', 'size_bytes': 100, 'sha256': 'x', 'uploaded_at': '2026-11-28T03:00:00Z', 'scan_status': 'CLEAN', 'scan_engine': 'builtin', 'is_confidential': true, 'uploaded_by_name': 'An'},
        {'id': 'd2', 'doc_kind': 'OTHER', 'filename': 'anh.png', 'mime_type': 'image/png', 'size_bytes': 100, 'sha256': 'y', 'uploaded_at': '2026-11-28T03:00:00Z', 'scan_status': 'CLEAN', 'scan_engine': 'builtin', 'is_confidential': false, 'uploaded_by_name': 'An'},
      ],
    };
    final f = Fake({
      'GET /documents': (_, _) => docs(),
      'POST /documents/d1/share-links': (_, _) => {'id': 'l1', 'token': 'TOKEN_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 'expires_at': '2026-11-29T03:00:00Z', 'max_downloads': 3},
    });
    await pumpScreen(tester, stateFor(f, []), const DocumentsPanel(entity: 'contract', entityId: 'c1'));
    expect(find.text('hop-dong.pdf'), findsOneWidget);
    expect(find.text('anh.png'), findsOneWidget);
    expect(find.textContaining('Đã quét mã độc'), findsNWidgets(2));
    expect(find.byKey(const Key('doc-upload')), findsOneWidget);
    expect(find.byKey(const Key('doc-share-d1')), findsOneWidget);
    expect(find.byKey(const Key('doc-share-d2')), findsNothing);
    // AT-MN-22: xem trước chỉ cho PDF (ảnh / tệp khác chỉ tải về)
    expect(find.byKey(const Key('doc-preview-d1')), findsOneWidget);
    expect(find.byKey(const Key('doc-preview-d2')), findsNothing);
    await tester.tap(find.byKey(const Key('doc-share-d1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final body = f.where('POST', '/documents/d1/share-links').single.$3!;
    expect(body['ttl_hours'], 24);
    expect(body['max_downloads'], 3);
    expect(find.byKey(const Key('share-url')), findsOneWidget);
    expect(find.textContaining('/shared-documents/TOKEN_ABCDEFGHIJ'), findsOneWidget);

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    final f2 = Fake({'GET /documents': (_, _) => docs()});
    await pumpScreen(tester, stateFor(f2, []), const DocumentsPanel(entity: 'contract', entityId: 'c1', canUpload: false));
    expect(find.byKey(const Key('doc-upload')), findsNothing);
    expect(find.byKey(const Key('doc-share-d1')), findsNothing);
    expect(find.byKey(const Key('doc-preview-d1')), findsOneWidget); // xem trước theo quyền tải, không cần quyền đính kèm
  });

  testWidgets('Delivery panel: maker cannot decide own acceptance, another user can; actions hidden unless contract is ACTIVE', (tester) async {
    Map<String, Object?> data() => {
      'contract_id': 'c1', 'contract_code': 'CT-1', 'contract_status': 'ACTIVE',
      'lines': [{'contract_line_id': 'l1', 'item_name': 'Máy chủ', 'uom': 'cái', 'ordered': '10.000', 'received': '6.000', 'remaining': '4.000'}],
      'deliveries': [{'id': 'd1', 'code': 'DLV-2026-0001', 'delivery_date': '2026-11-20', 'delivered_by': 'NCC', 'status': 'RECORDED', 'recorded_by_name': 'An', 'lines': []}],
      'acceptances': [
        {'id': 'a1', 'code': 'ACC-2026-0001', 'acceptance_type': 'GOODS', 'status': 'SUBMITTED', 'created_by': 'u1', 'created_by_name': 'Tester', 'decided_by_name': null, 'decision_comment': null, 'delivery_ids': ['d1']},
        {'id': 'a2', 'code': 'ACC-2026-0002', 'acceptance_type': 'SERVICE', 'status': 'SUBMITTED', 'created_by': 'u9', 'created_by_name': 'Khác', 'decided_by_name': null, 'decision_comment': null, 'delivery_ids': []},
      ],
    };
    final f = Fake({'GET /deliveries/contract/c1': (_, _) => data(), 'POST /deliveries/acceptances/a2/decision': (_, _) => {'id': 'a2', 'status': 'ACCEPTED'}});
    await pumpScreen(tester, stateFor(f, ['delivery.read', 'delivery.record', 'delivery.accept']), const DeliveryPanel(contractId: 'c1', contractStatus: 'ACTIVE'));
    expect(find.textContaining('6.000 / 10.000'), findsOneWidget);
    expect(find.byKey(const Key('dlv-record')), findsOneWidget);
    expect(find.byKey(const Key('acc-accept-ACC-2026-0001')), findsNothing); // người lập (u1) không tự duyệt
    expect(find.byKey(const Key('acc-accept-ACC-2026-0002')), findsOneWidget);
    await tester.tap(find.byKey(const Key('acc-accept-ACC-2026-0002')));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Xác nhận'));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/deliveries/acceptances/a2/decision').single.$3, {'decision': 'accept'});

    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    final f2 = Fake({'GET /deliveries/contract/c1': (_, _) => data()});
    await pumpScreen(tester, stateFor(f2, ['delivery.read', 'delivery.record', 'delivery.accept']), const DeliveryPanel(contractId: 'c1', contractStatus: 'COMPLETED'));
    expect(find.byKey(const Key('dlv-record')), findsNothing);
    await tester.pumpWidget(const SizedBox());
    await tester.pumpAndSettle();
    await pumpScreen(tester, stateFor(f2, []), const DeliveryPanel(contractId: 'c1', contractStatus: 'ACTIVE'));
    expect(find.textContaining('6.000 / 10.000'), findsNothing);
  });

  testWidgets('Security screen: Super Admin must enroll MFA, then the app is released; MFA cannot be turned off', (tester) async {
    var enabled = false;
    final f = Fake({
      'GET /auth/me': (_, _) => {'mfaEnabled': enabled, 'mfaEnrollmentRequired': !enabled},
      'POST /auth/mfa/setup': (_, _) => {'secret': 'JBSWY3DPEHPK3PXP', 'otpauthUrl': 'otpauth://totp/VB:x?secret=JBSWY3DPEHPK3PXP&issuer=VB'},
      'POST /auth/mfa/enable': (_, _) { enabled = true; return {}; },
    });
    final st = stateFor(f, []);
    st.user = CurrentUser({...st.user!.json, 'roles': ['SUPER_ADMIN'], 'mfaEnrollmentRequired': true});
    await pumpScreen(tester, st, const SecurityScreen());
    await tester.tap(find.byKey(const Key('mfa-start')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('mfa-otp')), '123456');
    await tester.tap(find.byKey(const Key('mfa-enable')));
    await tester.pumpAndSettle();
    expect(st.user!.mfaEnrollmentRequired, isFalse);
    expect(find.byKey(const Key('mfa-disable')), findsNothing);
    expect(find.textContaining('không thể tắt'), findsOneWidget);
  });

  testWidgets('Security screen: setup shows QR and key, enabling sends the 6-digit code; when on, disabling needs password and code', (tester) async {
    var enabled = false;
    final f = Fake({
      'GET /auth/me': (_, _) => {'mfaEnabled': enabled},
      'POST /auth/mfa/setup': (_, _) => {'secret': 'JBSWY3DPEHPK3PXP', 'otpauthUrl': 'otpauth://totp/VB:x?secret=JBSWY3DPEHPK3PXP&issuer=VB'},
      'POST /auth/mfa/enable': (_, _) { enabled = true; return {}; },
      'POST /auth/mfa/disable': (_, _) { enabled = false; return {}; },
    });
    await pumpScreen(tester, stateFor(f, []), const SecurityScreen());
    expect(find.textContaining('đang TẮT'), findsOneWidget);
    await tester.tap(find.byKey(const Key('mfa-start')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mfa-qr')), findsOneWidget);
    expect(find.text('JBSWY3DPEHPK3PXP'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('mfa-otp')), '123456');
    await tester.tap(find.byKey(const Key('mfa-enable')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/auth/mfa/enable').single.$3, {'otp': '123456'});
    expect(find.textContaining('đang BẬT'), findsOneWidget);
    expect(find.byKey(const Key('mfa-qr')), findsNothing);
    await tester.enterText(find.byKey(const Key('mfa-password')), 'Mat-khau-hien-tai-1!');
    await tester.enterText(find.byKey(const Key('mfa-otp')), '654321');
    await tester.tap(find.byKey(const Key('mfa-disable')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/auth/mfa/disable').single.$3, {'password': 'Mat-khau-hien-tai-1!', 'otp': '654321'});
    expect(find.textContaining('đang TẮT'), findsOneWidget);
  });
}
