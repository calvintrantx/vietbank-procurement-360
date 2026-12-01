import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/plan_import_screen.dart';

// Phase MN-2b: màn hình Excel Template & Import (REQ-MN-009).
class Fake {
  Fake(this.routes);
  final Map<String, Object? Function(Map<String, dynamic>? body, http.Request req)> routes;
  final List<(String, String, Map<String, dynamic>?, http.Request)> calls = [];
  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    final isJson = (req.headers['content-type'] ?? '').contains('json');
    final body = isJson && req.body.isNotEmpty ? (jsonDecode(req.body) as Map).cast<String, dynamic>() : null;
    calls.add((req.method, path, body, req));
    final h = routes['${req.method} $path'];
    if (h == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
    return http.Response.bytes(utf8.encode(jsonEncode(h(body, req))), 200, headers: {'content-type': 'application/json; charset=utf-8'});
  });
  Iterable<(String, String, Map<String, dynamic>?, http.Request)> where(String m, String p) => calls.where((c) => c.$1 == m && c.$2 == p);
}

const master = {'departments': [{'id': 'd1', 'code': 'IT', 'name_vi': 'Khối CNTT', 'name_en': 'IT'}], 'categories': [], 'purchase_types': []};

Map<String, dynamic> batch({String status = 'VALIDATED', String skip = 'CREATE', bool canConfirm = false, int version = 1, Map? rec}) => {
  'id': 'b1', 'code': 'IMP-2027-0001', 'mode': 'STANDARD', 'fiscal_year': 2027, 'file_name': 'kh.xlsx', 'status': status, 'created_by': 'u1',
  'created_by_name': 'Tester', 'created_at': '2026-12-01T10:00:00Z', 'version': version, 'reconciliation': rec,
  'extraction': {'warnings': [], 'skipped': [], 'mappings': {'PACKAGE': {'sheet': 'Procurement Packages', 'header_row': 2, 'columns': {}, 'unmapped_headers': []}}},
  'summary': {
    'packages': {'total': 2, 'errors': 1, 'warnings': 0, 'to_import': skip == 'SKIP' ? 1 : 2, 'blocking': skip == 'SKIP' ? 0 : 1},
    'lines': {'total': 0, 'errors': 0, 'warnings': 0, 'to_import': 0, 'blocking': 0},
    'payments': {'total': 0, 'errors': 0, 'warnings': 0, 'to_import': 0, 'blocking': 0},
    'package_totals': {'VND': '1500000000.00'}, 'line_totals': {}, 'payment_total_vnd': '0', 'declared_total_check': null, 'can_confirm': canConfirm,
  },
  'rows': [
    {'id': 'r1', 'target': 'PACKAGE', 'seq': 1, 'sheet': 'Procurement Packages', 'row_no': 3, 'action': 'CREATE',
     'data': {'package_ref': 'IT-01', 'name': 'Máy chủ', 'proposed_amount': '1500000000.00', 'currency': 'VND', 'department_label': 'IT · Khối CNTT', 'expense_type': 'CAPEX'},
     'errors': [], 'warnings': []},
    {'id': 'r2', 'target': 'PACKAGE', 'seq': 2, 'sheet': 'Procurement Packages', 'row_no': 4, 'action': skip,
     'data': {'package_ref': 'IT-02', 'name': 'Gói lỗi'}, 'errors': [{'field': 'proposed_amount', 'code': 'NOT_A_NUMBER', 'message': 'Not a number', 'cell': 'Procurement Packages!E4'}], 'warnings': []},
  ],
};

AppState stateFor(Fake f, List<String> perms) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': 'u1', 'username': 'x', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
  return s;
}

Future<void> pump(WidgetTester tester, AppState s) async {
  tester.view.physicalSize = const Size(1440, 1600);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: const MaterialApp(home: Scaffold(body: PlanImportScreen()))));
  await tester.pumpAndSettle();
}

void main() {
  tearDown(() => PlanImportScreen.pickOverride = null);

  testWidgets('Upload sends the file with mode and year, preview blocks confirm until the error row is skipped, then confirms with version', (tester) async {
    var current = batch();
    final f = Fake({
      'GET /plan-imports': (_, _) => {'items': []},
      'GET /plan-imports/profiles': (_, _) => {'items': []},
      'GET /master/all': (_, _) => master,
      'POST /plan-imports': (_, _) => current,
      'PATCH /plan-imports/b1/rows/r2': (b, _) => current = batch(skip: b!['action'] as String, canConfirm: true, version: 2),
      'POST /plan-imports/b1/confirm': (_, _) => current = batch(status: 'IMPORTED', skip: 'SKIP', version: 3, rec: {
        'packages': {'match': true, 'count_imported': 1}, 'lines': {'match': true, 'count_imported': 0}, 'payments': {'match': true, 'count_imported': 0}}),
      'GET /plan-imports/b1': (_, _) => current,
    });
    PlanImportScreen.pickOverride = () async => (name: 'kh.xlsx', bytes: Uint8List.fromList(utf8.encode('PK-fake')));
    await pump(tester, stateFor(f, ['plan.read', 'plan.create']));
    expect(find.byKey(const Key('imp-template')), findsOneWidget);
    await tester.tap(find.byKey(const Key('imp-upload')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final up = f.where('POST', '/plan-imports').single.$4;
    expect(up.headers['content-type'], startsWith('multipart/form-data'));
    expect(up.body, contains('name="mode"\r\n\r\nSTANDARD'));
    expect(up.body, contains('name="fiscal_year"\r\n\r\n${DateTime.now().year + 1}'));
    expect(up.body, contains('filename="kh.xlsx"'));

    // Xem trước: dòng lỗi hiển thị ô nguồn, nút xác nhận bị khoá
    expect(find.byKey(const Key('imp-row-PACKAGE-2')), findsOneWidget);
    expect(find.textContaining('Procurement Packages!E4'), findsOneWidget);
    expect(tester.widget<ButtonStyleButton>(find.byKey(const Key('imp-confirm'))).enabled, isFalse);

    await tester.tap(find.descendant(of: find.byKey(const Key('imp-action-PACKAGE-2')), matching: find.text('Bỏ qua')));
    await tester.pumpAndSettle();
    expect(f.where('PATCH', '/plan-imports/b1/rows/r2').single.$3, {'action': 'SKIP', 'version': 1});

    await tester.tap(find.byKey(const Key('imp-confirm')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('confirm-ok')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/plan-imports/b1/confirm').single.$3, {'version': 2});
    expect(find.byKey(const Key('imp-reconcile')), findsOneWidget);
    expect(find.byKey(const Key('imp-confirm')), findsNothing); // lô đã đóng
  });

  testWidgets('Read-only users see history but no upload / template / profile controls; column spec parser', (tester) async {
    final f = Fake({
      'GET /plan-imports': (_, _) => {'items': [{'id': 'b1', 'code': 'IMP-2027-0001', 'mode': 'INTELLIGENT', 'file_name': 'kh.xlsx', 'status': 'IMPORTED', 'created_by_name': 'A', 'created_at': '2026-12-01T10:00:00Z'}]},
      'GET /plan-imports/profiles': (_, _) => {'items': [{'id': 'p1', 'name': 'Mẫu Tài chính', 'created_by': 'u2', 'version': 1, 'config': {'packages': {'sheet': 'KH', 'columns': {'name': 'B'}}}}]},
      'GET /master/all': (_, _) => master,
    });
    await pump(tester, stateFor(f, ['plan.read']));
    expect(find.byKey(const Key('imp-IMP-2027-0001')), findsOneWidget);
    expect(find.byKey(const Key('imp-upload')), findsNothing);
    expect(find.byKey(const Key('imp-template')), findsNothing);
    expect(find.byKey(const Key('imp-profile-create')), findsNothing);
    expect(find.textContaining('name=B'), findsOneWidget);
    expect(find.byIcon(Icons.delete_outline), findsNothing); // không phải chủ profile

    expect(parseColumnSpec('name=B; proposed_amount = E\nexpense_type=F'), {'name': 'B', 'proposed_amount': 'E', 'expense_type': 'F'});
    expect(parseColumnSpec('name'), isNull);
    expect(parseColumnSpec(''), <String, String>{});
  });
}
