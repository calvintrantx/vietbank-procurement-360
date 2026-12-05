import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/benchmark_screen.dart';
import 'package:vietbank_procurement_360/screens/rfq_screens.dart';
import 'package:vietbank_procurement_360/screens/savings_screen.dart';

// Phase MN-4b: mời ngoại lệ, mẫu / nhập báo giá Excel, thư mời PDF, Price Benchmark, mốc chi phí tránh được.
class Res {
  const Res(this.status, this.body);
  final int status;
  final Object? body;
}

class Fake {
  Fake(this.routes);
  final Map<String, Object? Function(http.Request req)> routes;
  final List<(String, String, http.Request)> calls = [];
  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    calls.add((req.method, path, req));
    final h = routes['${req.method} $path'];
    if (h == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
    final out = h(req);
    final res = out is Res ? out : Res(200, out);
    return http.Response.bytes(utf8.encode(jsonEncode(res.body)), res.status, headers: {'content-type': 'application/json; charset=utf-8'});
  });
  Iterable<(String, String, http.Request)> where(String m, String p) => calls.where((c) => c.$1 == m && c.$2 == p);
}

AppState stateFor(Fake f, List<String> perms) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': 'u1', 'username': 'x', 'fullName': 'Tester', 'roles': ['BUYER'], 'permissions': {for (final p in perms) p: 'all'}});
  return s;
}

Future<void> pump(WidgetTester tester, AppState s, Widget child) async {
  tester.view.physicalSize = const Size(1600, 2400);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(home: Scaffold(body: child))));
  await tester.pumpAndSettle();
}

Map<String, dynamic> detail({String status = 'ISSUED', Map<String, dynamic>? savings}) => {
  'id': 'r1', 'code': 'RFQ-2026-0042', 'kind': 'RFQ', 'title': 'Thiết bị mạng', 'status': status, 'pr_id': null, 'currency': 'VND',
  'category_id': 'c1', 'category_name': 'Thiết bị mạng', 'benchmark_amount': '2500.00', 'benchmark_source': 'Báo giá tham khảo',
  'evaluation_method': 'LOWEST_PRICE', 'is_confidential': false, 'version': 2, 'awarded_vendor_id': status == 'AWARDED' ? 'v0' : null,
  'can_manage': true, 'can_award': false, 'savings': savings,
  'items': [{'id': 'i1', 'line_no': 1, 'description': 'Chuyển mạch', 'uom': 'bộ', 'quantity': '2.000'}],
  'invitations': [
    {'vendor_id': 'v0', 'vendor_code': 'NCC-A', 'vendor_name': 'Công ty A', 'vendor_status': 'ACTIVE', 'has_quote': false, 'is_exception': false},
    {'vendor_id': 'v9', 'vendor_code': 'NCC-Z', 'vendor_name': 'Công ty Z', 'vendor_status': 'ACTIVE', 'has_quote': false, 'is_exception': true, 'exception_reason': 'NCC độc quyền phân phối'},
  ],
  'evaluations': [],
  'comparison': {'quote_count': 0, 'fewer_than_three': true, 'quotes': [], 'items': [], 'evaluation': null},
};

void main() {
  testWidgets('RFx detail: exception invite flagged; Excel import previews, then records after confirmation', (tester) async {
    final f = Fake({
      'GET /rfqs/r1': (_) => detail(),
      'POST /rfqs/r1/quotes/import': (req) => req.body.contains('name="dry_run"')
          ? {'dry_run': true, 'kind': 'INITIAL', 'vendor': {'id': 'v0', 'code': 'NCC-A', 'name': 'Công ty A'}, 'amount_before_vat': '2000.00',
              'lines': [{'line_no': 1, 'description': 'Chuyển mạch', 'quantity': '2.000', 'unit_price': '1000.00', 'amount': '2000.00'}]}
          : const Res(201, {'dry_run': false, 'quote_id': 'q1', 'kind': 'INITIAL'}),
    });
    RfqDetailScreen.pickOverride = () async => (name: 'bao-gia.xlsx', bytes: Uint8List.fromList([80, 75, 3, 4]));
    addTearDown(() => RfqDetailScreen.pickOverride = null);
    await pump(tester, stateFor(f, ['rfq.read', 'rfq.manage']), const RfqDetailScreen(id: 'r1'));

    expect(find.textContaining('Mời ngoại lệ: NCC độc quyền phân phối'), findsOneWidget);
    expect(find.textContaining('Giá benchmark (nội bộ, chưa VAT)'), findsOneWidget);
    expect(find.byKey(const Key('rfx-quote-template')), findsOneWidget);
    expect(find.byKey(const Key('rfx-inv-pdf-NCC-A')), findsOneWidget);

    await tester.tap(find.byKey(const Key('rfx-import')));
    await tester.pumpAndSettle();
    final dlg = find.byType(AlertDialog);
    expect(find.descendant(of: dlg, matching: find.text('NCC-A · Công ty A')), findsOneWidget);
    expect(find.descendant(of: dlg, matching: find.textContaining('Báo giá ban đầu')), findsOneWidget);
    expect(f.where('POST', '/rfqs/r1/quotes/import').length, 1);
    await tester.tap(find.byKey(const Key('rfx-import-confirm')));
    await tester.pumpAndSettle();
    final posts = f.where('POST', '/rfqs/r1/quotes/import').toList();
    expect(posts.length, 2);
    expect(posts[0].$3.body.contains('name="dry_run"'), isTrue);
    expect(posts[1].$3.body.contains('name="dry_run"'), isFalse);
    expect(f.where('GET', '/rfqs/r1').length, 2);
  });

  testWidgets('Excel import with cell errors shows the list and records nothing', (tester) async {
    final f = Fake({
      'GET /rfqs/r1': (_) => detail(),
      'POST /rfqs/r1/quotes/import': (_) => const Res(422, {'error': {'code': 'QUOTE_FILE_INVALID', 'message': 'The file has 2 error(s)', 'details': {'issues': [
        {'cell': 'H11', 'code': 'PRICE_REQUIRED', 'message': 'Unit price is required for item 1'},
        {'cell': 'B1', 'code': 'RFX_MISMATCH', 'message': 'The file belongs to RFQ-2026-0001, not RFQ-2026-0042'},
      ]}}}),
    });
    RfqDetailScreen.pickOverride = () async => (name: 'x.xlsx', bytes: Uint8List.fromList([80, 75, 3, 4]));
    addTearDown(() => RfqDetailScreen.pickOverride = null);
    await pump(tester, stateFor(f, ['rfq.read', 'rfq.manage']), const RfqDetailScreen(id: 'r1'));
    // Chưa có báo giá: hạng mục của RFx vẫn hiển thị để kiểm tra trước khi nhập báo giá
    expect(find.descendant(of: find.byKey(const Key('rfx-items')), matching: find.text('1. Chuyển mạch (2.000 bộ)')), findsOneWidget);
    await tester.tap(find.byKey(const Key('rfx-import')));
    await tester.pumpAndSettle();
    expect(find.text('File có 2 lỗi, chưa ghi nhận'), findsOneWidget);
    expect(find.byKey(const Key('rfx-import-issue-PRICE_REQUIRED')), findsOneWidget);
    expect(find.text('H11: Unit price is required for item 1'), findsOneWidget);
    expect(find.byKey(const Key('rfx-import-confirm')), findsNothing);
    expect(f.where('POST', '/rfqs/r1/quotes/import').length, 1);
  });

  testWidgets('Read-only user sees no template / import / PDF controls; savings show the baseline and the pending-Finance flag', (tester) async {
    final d = detail(status: 'AWARDED', savings: {
      'initial_quote': '2210.00', 'final_price': '2110.00', 'negotiated_savings': '100.00', 'negotiated_savings_pct': '4.52', 'cost_avoidance': '352.50', 'cost_avoidance_pct': '14.32',
      'budget_variance': null, 'cost_avoidance_basis': 'AVERAGE_INITIAL', 'cost_avoidance_basis_used': 'AVERAGE_INITIAL', 'cost_avoidance_baseline': '2462.50', 'cost_avoidance_finance_confirmed': false,
    })..['can_manage'] = false;
    final f = Fake({'GET /rfqs/r1': (_) => d});
    await pump(tester, stateFor(f, ['rfq.read']), const RfqDetailScreen(id: 'r1'));
    expect(find.byKey(const Key('rfx-quote-template')), findsNothing);
    expect(find.byKey(const Key('rfx-import')), findsNothing);
    expect(find.byKey(const Key('rfx-inv-pdf-NCC-A')), findsNothing);
    expect(find.byKey(const Key('rfx-benchmark')), findsOneWidget);
    final basis = tester.widget<Text>(find.byKey(const Key('rfx-savings-basis'))).data!;
    expect(basis, contains('Bình quân báo giá ban đầu'));
    expect(basis, contains('chờ Khối Tài chính xác nhận'));
  });

  testWidgets('Price Benchmark screen searches by keyword or SKU and lists awarded prices', (tester) async {
    final f = Fake({
      'GET /rfqs/benchmark': (req) => {
        'items': [{'rfq_id': 'r1', 'rfq_code': 'RFQ-2026-0042', 'rfq_title': 'Thiết bị mạng', 'currency': 'VND', 'awarded_at': '2026-12-01T03:00:00Z', 'vendor_code': 'NCC-A',
          'vendor_name': 'Công ty A', 'description': 'Chuyển mạch', 'uom': 'bộ', 'sku': req.url.queryParameters['sku'] ?? 'SW-1', 'quantity': '2.000', 'unit_price': '950.00'}],
        'stats': [{'currency': 'VND', 'uom': 'bộ', 'n': 1, 'min_price': '950.00', 'max_price': '950.00', 'avg_price': '950.00', 'latest_price': '950.00'}],
        'note': 'Đơn giá chưa VAT',
      },
    });
    await pump(tester, stateFor(f, ['rfq.read']), const BenchmarkScreen());
    await tester.enterText(find.byKey(const Key('bm-query')), 'a');
    await tester.tap(find.byKey(const Key('bm-search')));
    await tester.pumpAndSettle();
    expect(f.where('GET', '/rfqs/benchmark'), isEmpty); // từ khoá quá ngắn
    await tester.enterText(find.byKey(const Key('bm-query')), 'chuyển mạch');
    await tester.tap(find.byKey(const Key('bm-search')));
    await tester.pumpAndSettle();
    expect(f.where('GET', '/rfqs/benchmark').single.$3.url.queryParameters, {'q': 'chuyển mạch'});
    expect(find.byKey(const Key('bm-stat-VND-bộ')), findsOneWidget);
    expect(find.textContaining('RFQ-2026-0042 · Thiết bị mạng'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bm-mode-sku')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bm-query')), 'SW-9');
    await tester.tap(find.byKey(const Key('bm-search')));
    await tester.pumpAndSettle();
    expect(f.where('GET', '/rfqs/benchmark').last.$3.url.queryParameters, {'sku': 'SW-9'});
  });

  testWidgets('Savings screen shows the active cost-avoidance policy', (tester) async {
    final f = Fake({
      'GET /rfqs/savings': (_) => {'items': [], 'totals': []},
      'GET /rfqs/financial-dictionary': (_) => {'items': [], 'cost_avoidance_policy': {'basis': 'BENCHMARK', 'finance_confirmed': true, 'source': 'CA_POLICY v2'}},
    });
    await pump(tester, stateFor(f, ['rfq.read']), const SavingsScreen());
    final t = tester.widget<Text>(find.byKey(const Key('savings-policy'))).data!;
    expect(t, contains('Giá benchmark của RFx'));
    expect(t, contains('CA_POLICY v2'));
    expect(t, isNot(contains('chờ Khối Tài chính')));
  });
}
