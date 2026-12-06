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
import 'package:vietbank_procurement_360/screens/cash_flow_screens.dart';
import 'package:vietbank_procurement_360/screens/contract_screens.dart';
import 'package:vietbank_procurement_360/screens/procurement_package_screens.dart';

// Phase MN-5b (AT-MN-20…26, REQ-MN-029…034): gia hạn / hạn báo trước, lịch thanh toán theo sự kiện, chứng từ thanh toán,
// dòng tiền, tab gói còn lại, Tổng quan gói. Fixture lấy từ API thật (test/fixtures/*.json, DB test sau API test MN-5b).
Map<String, dynamic> fx(String name) => (jsonDecode(File('test/fixtures/$name').readAsStringSync()) as Map).cast<String, dynamic>();

typedef Call = (String, String, Map<String, dynamic>?, Map<String, String>);

void main() {
  Future<List<Call>> pump(WidgetTester tester, Widget Function(BuildContext) home, Object? Function(String method, String path, Map<String, String> q) handler,
      {List<String> perms = const ['contract.read', 'contract.update', 'payment.read', 'payment.request', 'payment.confirm', 'package.read', 'package.manage', 'pr.view_financial']}) async {
    final calls = <Call>[];
    final client = MockClient((req) async {
      final path = req.url.path.replaceFirst('/api/v1', '');
      final body = req.body.isNotEmpty ? (jsonDecode(req.body) as Map).cast<String, dynamic>() : null;
      calls.add((req.method, path, body, req.url.queryParameters));
      final res = handler(req.method, path, req.url.queryParameters);
      if (res == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
      return http.Response.bytes(utf8.encode(jsonEncode(res)), req.method == 'POST' ? 201 : 200, headers: {'content-type': 'application/json; charset=utf-8'});
    });
    final s = AppState(ApiClient(client: client, baseUrl: 'http://test/api/v1'));
    s.user = CurrentUser({'id': 'u1', 'username': 'manager', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
    s.master = {'departments': [], 'projects': [], 'categories': [], 'package_types': []};
    tester.view.physicalSize = const Size(1600, 2600);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final router = GoRouter(initialLocation: '/', routes: [
      GoRoute(path: '/', builder: (ctx, _) => Scaffold(body: home(ctx))),
      GoRoute(path: '/procurement-packages/:id', builder: (_, st) => Scaffold(body: Text('PKG ${st.pathParameters['id']}'))),
      GoRoute(path: '/prs/:id', builder: (_, st) => Scaffold(body: Text('PR ${st.pathParameters['id']}'))),
    ]);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp.router(routerConfig: router)));
    await tester.pumpAndSettle();
    return calls;
  }

  Future<void> tab(WidgetTester tester, String label) async {
    final f = find.widgetWithText(Tab, label);
    await tester.ensureVisible(f);
    await tester.pumpAndSettle();
    await tester.tap(f);
    await tester.pumpAndSettle();
  }

  Widget opener(String id) => Builder(builder: (ctx) => Center(child: TextButton(onPressed: () => showContractDialog(ctx, id), child: const Text('open'))));

  test('renewal and milestone bodies are typed for the API; renew is offered only when allowed', () {
    expect(renewalBody({'auto_renewal': 'true', 'renewal_term_months': '12', 'renewal_notice_days': '30', 'renewal_decision': 'RENEW'}), {
      'auto_renewal': true, 'initial_term_months': null, 'renewal_term_months': 12, 'max_renewals': null, 'renewal_notice_days': 30,
      'termination_notice_days': null, 'renewal_decision': 'RENEW',
    });
    expect(milestoneBody({'due_basis': 'INVOICE', 'due_days': '30', 'description': 'x'}), {'due_basis': 'INVOICE', 'due_days': 30, 'description': 'x'});
    final c = fx('contract_renewal.json');
    expect(canRecordRenewal(c), isFalse); // đã gia hạn 1 / tối đa 1
    expect(canRecordRenewal({...c, 'max_renewals': 3}), isTrue); // tự gia hạn: không cần quyết định
    expect(canRecordRenewal({...c, 'max_renewals': 3, 'auto_renewal': false}), isFalse);
    expect(canRecordRenewal({...c, 'max_renewals': 3, 'auto_renewal': false, 'renewal_decision': 'RENEW'}), isTrue);
    expect(canRecordRenewal({...c, 'max_renewals': 3, 'renewal_decision': 'NOT_RENEW'}), isFalse);
  });

  testWidgets('contract detail shows renewal terms, notice deadline, history and saves renewal fields with typed values', (tester) async {
    final c = fx('contract_renewal.json');
    final calls = await pump(tester, (_) => opener(c['id'] as String), (m, p, q) {
      if (p == '/contracts/${c['id']}') return c;
      if (p == '/documents') return {'items': [], 'can_download': true};
      if (p.startsWith('/contracts/') && p.endsWith('/deliveries')) return {'items': []};
      return {'items': []};
    });
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.text('Gia hạn & hạn báo trước'), findsOneWidget);
    expect((tester.widget<Text>(find.byKey(const Key('ct-rn-auto')))).data, 'Có');
    expect(find.byKey(const Key('ct-rn-deadline')), findsOneWidget);
    expect(find.textContaining('còn ${c['days_to_notice']} ngày'), findsWidgets);
    expect(find.textContaining('Lần 1:'), findsOneWidget);
    expect(find.byKey(const Key('ct-act-renew')), findsNothing);
    await tester.tap(find.byKey(const Key('ct-rn-edit')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    final patch = calls.lastWhere((x) => x.$1 == 'PATCH').$3!;
    expect(patch['auto_renewal'], true);
    expect(patch['renewal_term_months'], 12);
    expect(patch['max_renewals'], 1);
    expect(patch['renewal_notice_days'], c['renewal_notice_days']);
    expect(patch['version'], c['version']);
  });

  testWidgets('milestones show trigger, due-date basis and due date; Paid needs uploaded evidence', (tester) async {
    final c = fx('contract_schedule.json');
    final pay = {...(c['payments'] as List).first as Map, 'status': 'SUBMITTED_TO_FINANCE', 'version': 4};
    final withPay = {...c, 'payments': [pay]};
    var docs = <Map<String, dynamic>>[];
    final calls = await pump(tester, (_) => opener(c['id'] as String), (m, p, q) {
      if (p == '/contracts/${c['id']}') return withPay;
      if (p == '/documents') return {'items': q['entity'] == 'payment' ? docs : [], 'can_download': true};
      if (m == 'POST' && p.startsWith('/contracts/payments/')) return withPay;
      return {'items': []};
    });
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    final acc = (c['milestones'] as List).cast<Map>().firstWhere((x) => x['due_basis'] == 'ACCEPTANCE');
    expect(tester.widget<Text>(find.byKey(Key('ct-ms-due-${acc['seq']}'))).data, contains('Ngày nghiệm thu + 15 ngày'));
    expect(find.textContaining('Theo hoá đơn').evaluate().isEmpty, isTrue);
    expect(find.text('Quá hạn'), findsWidgets);
    expect(find.byKey(Key('ct-ms-events-${acc['seq']}')), findsOneWidget);

    // Chưa có chứng từ: không gọi mark_paid, mở hộp chứng từ.
    await tester.tap(find.byKey(Key('pay-act-${pay['code']}-mark_paid')));
    await tester.pumpAndSettle();
    expect(calls.where((x) => x.$1 == 'POST' && x.$2.startsWith('/contracts/payments/')), isEmpty);
    expect(find.textContaining('Chứng từ thanh toán · ${pay['code']}'), findsOneWidget);
    expect(find.byKey(const Key('pay-evidence-missing')), findsOneWidget); // thông báo nằm trong hộp thoại, không bị lớp phủ che
    await tester.tap(find.text('Đóng').last);
    await tester.pumpAndSettle();

    docs = [{'id': 'doc-1', 'filename': 'unc.pdf', 'doc_kind': 'PAYMENT_EVIDENCE'}];
    await tester.tap(find.byKey(Key('pay-act-${pay['code']}-mark_paid')));
    await tester.pumpAndSettle();
    final ref = find.descendant(of: find.byType(AlertDialog).last, matching: find.byType(TextFormField)).at(1);
    await tester.enterText(ref, 'UNC-001');
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    final post = calls.lastWhere((x) => x.$1 == 'POST' && x.$2 == '/contracts/payments/${pay['id']}/actions').$3!;
    expect(post, containsPair('action', 'mark_paid'));
    expect(post, containsPair('evidence_document_id', 'doc-1'));
    expect(post, containsPair('payment_ref', 'UNC-001'));
  });

  testWidgets('cash flow screen shows planned / actual / forecast per month and totals from the server', (tester) async {
    final cf = fx('cash_flow.json');
    final calls = await pump(tester, (_) => const CashFlowScreen(), (m, p, q) => p == '/contracts/cash-flow' ? cf : null);
    final q = calls.firstWhere((x) => x.$2 == '/contracts/cash-flow').$4;
    expect(q['months'], '12');
    expect(q['from'], matches(RegExp(r'^\d{4}-\d{2}$')));
    expect(find.text('Lịch thanh toán & dòng tiền'), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('cf-total-outstanding')), matching: find.textContaining('750.000.000')), findsOneWidget);
    final first = (cf['months'] as List).first as Map;
    expect(find.byKey(ValueKey('cf-${first['month']}')), findsNothing); // DataRow key không là widget; kiểm tra theo nội dung
    expect(find.text('${first['month']}'), findsOneWidget);
    expect(find.textContaining('450.000.000'), findsWidgets);
    expect(find.byKey(Key('cf-ms-${((cf['schedule'] as List).first as Map)['code']}')), findsOneWidget);
    await tester.tap(find.byKey(const Key('cf-months')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('24').last);
    await tester.pumpAndSettle();
    expect(calls.last.$4['months'], '24');
  });

  testWidgets('renewals screen asks for active contracts by notice deadline and filters missed / auto-renewing', (tester) async {
    final c = fx('contract_renewal.json');
    final calls = await pump(tester, (_) => const ContractRenewalsScreen(), (m, p, q) => p == '/contracts' ? {'items': [c], 'total': 1} : null);
    final q = calls.first.$4;
    expect(q, containsPair('sort', 'renewal_notice_deadline'));
    expect(q, containsPair('notice_within_days', '90'));
    expect(q, containsPair('status', 'ACTIVE'));
    expect(find.byKey(Key('rn-${c['code']}')), findsOneWidget);
    expect(find.byIcon(Icons.autorenew), findsOneWidget);
    await tester.tap(find.byKey(const Key('rn-missed')));
    await tester.pumpAndSettle();
    expect(calls.last.$4, containsPair('notice_missed', 'true'));
    expect(calls.last.$4.containsKey('notice_within_days'), isFalse);
    await tester.tap(find.byKey(const Key('rn-auto')));
    await tester.pumpAndSettle();
    expect(calls.last.$4, containsPair('auto_renewal', 'true'));
  });

  testWidgets('package detail: risks, milestones, approvals, tasks, documents and savings tabs; risk form sends integers', (tester) async {
    final g = fx('package_detail_mn5b.json');
    final calls = await pump(tester, (_) => PackageDetailScreen(id: g['id'] as String), (m, p, q) {
      if (p == '/procurement-packages/${g['id']}' || p.startsWith('/procurement-packages/${g['id']}/')) return g;
      if (p == '/users') return {'items': []};
      if (p == '/contracts/cash-flow') return fx('cash_flow.json');
      return null;
    });
    await tab(tester, 'Rủi ro');
    final risk = (g['risks']['items'] as List).first as Map;
    expect(find.byKey(Key('pg-risk-${risk['title']}')), findsOneWidget);
    expect(find.text('${risk['score']}'), findsOneWidget);
    expect(find.textContaining('Đang mở: ${g['risks']['open']}'), findsOneWidget);
    await tester.tap(find.byKey(const Key('pg-risk-add')));
    await tester.pumpAndSettle();
    await tester.enterText(find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextFormField)).first, 'Chậm thông quan');
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final post = calls.lastWhere((x) => x.$1 == 'POST').$3!;
    expect(post, {'title': 'Chậm thông quan', 'likelihood': 3, 'impact': 3});

    await tab(tester, 'Mốc tiến độ');
    expect(find.byKey(const Key('pg-ms-Hoàn tất RFP')), findsOneWidget);
    expect(find.byKey(const Key('pg-sys-CONTRACT_SIGNED')), findsOneWidget);
    expect(find.text('Ký hợp đồng'), findsOneWidget);

    await tab(tester, 'Phê duyệt');
    expect(find.textContaining('TTMS '), findsWidgets);
    await tab(tester, 'Công việc');
    expect(find.byKey(Key('pg-task-${((g['tasks'] as List).first as Map)['code']}')), findsOneWidget);
    expect(find.text('Quá hạn', findRichText: true), findsNothing);
    await tab(tester, 'Tài liệu');
    expect(find.byKey(const Key('pg-doc-yeu-cau-ky-thuat.pdf')), findsOneWidget);
    await tab(tester, 'Savings');
    expect(find.text('Cách tính chi phí tránh được chưa được Tài chính xác nhận.'), findsOneWidget);
    await tab(tester, 'Giao hàng & nghiệm thu');
    expect(find.byKey(Key('pg-acc-${((g['acceptances'] as List).first as Map)['code']}')), findsOneWidget);
  });

  testWidgets('read-only package viewer cannot add milestones or risks and does not see savings', (tester) async {
    final g = {...fx('package_detail_mn5b.json'), 'can_manage': false, 'financials': null, 'can_view_financial': false, 'savings': null};
    await pump(tester, (_) => PackageDetailScreen(id: g['id'] as String), (m, p, q) => p == '/procurement-packages/${g['id']}' ? g : null, perms: const ['package.read']);
    await tab(tester, 'Rủi ro');
    expect(find.byKey(const Key('pg-risk-add')), findsNothing);
    expect(find.byIcon(Icons.delete_outline), findsNothing);
    await tab(tester, 'Mốc tiến độ');
    expect(find.byKey(const Key('pg-ms-add')), findsNothing);
    await tab(tester, 'Savings');
    expect(find.text('Bạn không có quyền xem số liệu tài chính của gói.'), findsOneWidget);
  });

  testWidgets('package overview shows totals, status counts and financial sums', (tester) async {
    final o = fx('package_overview.json');
    final calls = await pump(tester, (_) => const PackageOverviewScreen(), (m, p, q) => p == '/procurement-packages/overview' ? o : null);
    expect(calls.single.$2, '/procurement-packages/overview');
    expect(find.text('Tổng số gói: ${o['total']}'), findsOneWidget);
    expect(find.byKey(const Key('pg-ov-fin')), findsOneWidget);
    expect(find.textContaining('500.000.000'), findsWidgets);
    expect(find.byKey(const Key('pg-ov-risk')), findsOneWidget);
    await tester.tap(find.byKey(const Key('pg-ov-year')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('${DateTime.now().year}').last);
    await tester.pumpAndSettle();
    expect(calls.last.$4['fiscal_year'], '${DateTime.now().year}');
  });
}
