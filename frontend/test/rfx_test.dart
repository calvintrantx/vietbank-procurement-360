import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/rfq_screens.dart';
import 'package:vietbank_procurement_360/screens/savings_screen.dart';

// Phase MN-4a: lọc RFI, RFx độc lập, đánh giá TCO / trọng số, phiên bản báo giá, Savings & Cost Analysis.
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

AppState stateFor(Fake f, List<String> perms) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': 'u1', 'username': 'x', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
  return s;
}

Future<void> pump(WidgetTester tester, AppState s, Widget child) async {
  tester.view.physicalSize = const Size(1600, 2400);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(home: Scaffold(body: child))));
  await tester.pumpAndSettle();
}

Map<String, dynamic> rfqDetail({String status = 'CLOSED', bool complete = true, Map<String, dynamic>? savings}) => {
  'id': 'r1', 'code': 'RFQ-2026-0009', 'kind': 'RFQ', 'title': 'Tường lửa', 'status': status, 'pr_id': null, 'pr_code': null, 'pr_title': null,
  'currency': 'VND', 'due_date': '2026-12-20', 'clarification_deadline': '2026-12-10', 'evaluation_method': 'WEIGHTED', 'technical_weight': '40.00',
  'commercial_weight': '60.00', 'is_confidential': false, 'version': 3, 'created_by': 'u2', 'awarded_vendor_id': status == 'AWARDED' ? 'v2' : null,
  'can_manage': true, 'can_award': true, 'savings': savings,
  'items': [{'id': 'i1', 'line_no': 1, 'description': 'Tường lửa', 'uom': 'bộ', 'quantity': '10.000'}],
  'invitations': [
    {'vendor_id': 'v0', 'vendor_code': 'NCC-A', 'vendor_name': 'Công ty A', 'vendor_status': 'ACTIVE', 'has_quote': true, 'current_quote_id': 'q0', 'revisions': 2},
    {'vendor_id': 'v2', 'vendor_code': 'NCC-C', 'vendor_name': 'Công ty C', 'vendor_status': 'ACTIVE', 'has_quote': true, 'current_quote_id': 'q2', 'revisions': 1},
  ],
  'evaluations': [],
  'comparison': {
    'quote_count': 2, 'fewer_than_three': true, 'lowest_vendor_id': 'v0', 'recommended_vendor_id': complete ? 'v2' : null,
    'quotes': [
      {'id': 'q0', 'vendor_id': 'v0', 'vendor_code': 'NCC-A', 'vendor_name': 'Công ty A', 'amount_before_vat': '950.00', 'vat_rate': '0.000', 'total_amount': '950.00', 'rank': 1, 'delta_pct': '0.00'},
      {'id': 'q2', 'vendor_id': 'v2', 'vendor_code': 'NCC-C', 'vendor_name': 'Công ty C', 'amount_before_vat': '1050.00', 'vat_rate': '0.000', 'total_amount': '1050.00', 'rank': 2, 'delta_pct': '10.53'},
    ],
    'items': [
      {'id': 'i1', 'line_no': 1, 'description': 'Tường lửa', 'uom': 'bộ', 'quantity': '10.000', 'prices': [
        {'vendor_id': 'v0', 'unit_price': '95.00', 'is_lowest': true}, {'vendor_id': 'v2', 'unit_price': '105.00', 'is_lowest': false},
      ]},
    ],
    'evaluation': {
      'method': 'WEIGHTED', 'technical_weight': '40.00', 'commercial_weight': '60.00', 'complete': complete,
      'rows': [
        {'vendor_id': 'v2', 'tco': '1050.00', 'commercial_score': '90.48', 'technical_score': '80.00', 'weighted_score': '86.29', 'rank': 1},
        {'vendor_id': 'v0', 'tco': '950.00', 'commercial_score': '100.00', 'technical_score': complete ? '50.00' : null, 'weighted_score': complete ? '80.00' : null, 'rank': 2},
      ],
    },
  },
};

void main() {
  testWidgets('RFx list filters by kind from the route and the chips, and shows standalone RFx', (tester) async {
    final f = Fake({
      'GET /rfqs': (_, req) => {'items': [
        {'id': 'r1', 'code': 'RFI-2026-0001', 'kind': 'RFI', 'title': 'Khảo sát tường lửa', 'status': 'DRAFT', 'pr_id': null, 'pr_code': null, 'invited_count': 1, 'quote_count': 0},
      ]},
    });
    await pump(tester, stateFor(f, ['rfq.read', 'rfq.manage']), const RfqListScreen(kind: 'RFI'));
    expect(f.where('GET', '/rfqs').last.$4.url.queryParameters['kind'], 'RFI');
    expect(find.textContaining('Độc lập'), findsOneWidget);
    await tester.tap(find.byKey(const Key('rfx-kind-RFQ')));
    await tester.pumpAndSettle();
    expect(f.where('GET', '/rfqs').last.$4.url.queryParameters['kind'], 'RFQ');
    await tester.tap(find.byKey(const Key('rfx-kind-ALL')));
    await tester.pumpAndSettle();
    expect(f.where('GET', '/rfqs').last.$4.url.queryParameters.containsKey('kind'), isFalse);
  });

  test('create body: standalone sends the first item and no PR; weights only for weighted evaluation', () {
    final standalone = rfxCreateBody({'pr_id': '', 'kind': 'RFI', 'title': 'Khảo sát', 'evaluation_method': 'LOWEST_PRICE', 'technical_weight': '40', 'is_confidential': 'true', 'item_description': 'Tường lửa', 'item_quantity': '10'});
    expect(standalone.containsKey('pr_id'), isFalse);
    expect(standalone.containsKey('technical_weight'), isFalse);
    expect(standalone['is_confidential'], isTrue);
    expect(standalone['items'], [{'description': 'Tường lửa', 'quantity': '10', 'uom': 'gói'}]);
    final linked = rfxCreateBody({'pr_id': 'p1', 'title': 'RFQ', 'evaluation_method': 'WEIGHTED', 'technical_weight': '40', 'commercial_weight': '60', 'item_description': 'bỏ qua'});
    expect(linked['pr_id'], 'p1');
    expect(linked['kind'], 'RFQ');
    expect(linked.containsKey('items'), isFalse);
    expect([linked['technical_weight'], linked['commercial_weight']], ['40', '60']);
  });

  testWidgets('weighted RFx detail shows the evaluation, revision, scoring and link-PR actions; negotiated price posts a revision', (tester) async {
    final f = Fake({
      'GET /rfqs/r1': (_, _) => rfqDetail(),
      'POST /rfqs/r1/quotes/q2/revisions': (b, _) => rfqDetail()['comparison'],
    });
    await pump(tester, stateFor(f, ['rfq.read', 'rfq.manage']), const RfqDetailScreen(id: 'r1'));
    expect(find.byKey(const Key('rfx-evaluation')), findsOneWidget);
    expect(find.textContaining('Đề xuất'), findsOneWidget);
    expect(find.text('86.29'), findsOneWidget);
    expect(find.byKey(const Key('rfx-negotiate')), findsOneWidget);
    expect(find.byKey(const Key('rfx-score')), findsOneWidget);
    expect(find.byKey(const Key('rfx-link-pr')), findsOneWidget);
    expect(find.byKey(const Key('rfx-revise')), findsNothing);
    expect(find.byKey(const Key('rfq-ttms')), findsNothing);

    await tester.tap(find.byKey(const Key('rfx-negotiate')));
    await tester.pumpAndSettle();
    await tester.tap(find.byType(DropdownButtonFormField<String>).first);
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('NCC-C').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField).last, '105');
    await tester.tap(find.widgetWithText(FilledButton, 'Lưu').last);
    await tester.pumpAndSettle();
    final post = f.where('POST', '/rfqs/r1/quotes/q2/revisions').single.$3!;
    expect(post['kind'], 'NEGOTIATED');
    expect(post['lines'], [{'rfq_item_id': 'i1', 'unit_price': '105'}]);
  });

  testWidgets('incomplete evaluation warns; awarded RFx shows savings and no TTMS button while standalone', (tester) async {
    final f1 = Fake({'GET /rfqs/r1': (_, _) => rfqDetail(complete: false)});
    await pump(tester, stateFor(f1, ['rfq.read', 'rfq.manage']), const RfqDetailScreen(id: 'r1'));
    expect(find.textContaining('Chưa chấm đủ điểm kỹ thuật'), findsOneWidget);
    expect(find.textContaining('Đề xuất'), findsNothing);

    final f2 = Fake({'GET /rfqs/r1': (_, _) => rfqDetail(status: 'AWARDED', savings: {
      'currency': 'VND', 'initial_quote': '1100.00', 'final_price': '1050.00', 'average_initial_quote': '1000.00', 'negotiated_savings': '50.00',
      'negotiated_savings_pct': '4.55', 'cost_avoidance': '0.00', 'cost_avoidance_pct': '0.00', 'budget_variance': null,
    })});
    await pump(tester, stateFor(f2, ['rfq.read', 'rfq.manage']), const RfqDetailScreen(key: ValueKey('awarded'), id: 'r1'));
    expect(find.byKey(const Key('rfx-savings')), findsOneWidget);
    expect(find.textContaining('4.55%'), findsOneWidget);
    expect(find.byKey(const Key('rfq-ttms')), findsNothing);
  });

  testWidgets('Savings screen shows per-currency totals, awarded RFx rows and the financial dictionary', (tester) async {
    final f = Fake({
      'GET /rfqs/savings': (_, _) => {
        'items': [
          {'id': 'r1', 'code': 'RFQ-2026-0009', 'title': 'Tường lửa', 'currency': 'VND', 'awarded_vendor_name': 'Công ty C', 'savings': {
            'initial_quote': '1100.00', 'final_price': '1050.00', 'negotiated_savings': '50.00', 'negotiated_savings_pct': '4.55', 'cost_avoidance': '0.00', 'cost_avoidance_pct': '0.00', 'budget_variance': '499998950.00',
          }},
        ],
        'totals': [{'currency': 'VND', 'rfq_count': 1, 'initial_quote': '1100.00', 'final_price': '1050.00', 'negotiated_savings': '50.00', 'negotiated_savings_pct': '4.55', 'cost_avoidance': '0.00'}],
      },
      'GET /rfqs/financial-dictionary': (_, _) => {'items': [
        {'key': 'negotiated_savings', 'name_vi': 'Tiết giảm do đàm phán', 'name_en': 'Negotiated savings', 'formula': 'max(0, báo giá ban đầu NCC trúng − giá chốt)', 'source': 'rfq_quotes', 'unit': 'tiền tệ RFx', 'note': 'Cùng phạm vi'},
      ]},
    });
    await pump(tester, stateFor(f, ['rfq.read']), const SavingsScreen());
    expect(find.byKey(const Key('savings-total-VND')), findsOneWidget);
    expect(find.textContaining('1 RFx'), findsOneWidget);
    expect(find.byKey(const Key('savings-row-RFQ-2026-0009')), findsOneWidget);
    expect(find.textContaining('Tiết giảm do đàm phán ('), findsOneWidget);
    expect(find.textContaining('max(0, báo giá ban đầu NCC trúng'), findsOneWidget);
  });
}
