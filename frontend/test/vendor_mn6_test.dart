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
import 'package:vietbank_procurement_360/screens/contract_screens.dart';
import 'package:vietbank_procurement_360/screens/vendor_mn6_screens.dart';
import 'package:vietbank_procurement_360/screens/vendor_screens.dart';

// Phase MN-6 (REQ-MN-037, 041…045, AT-MN-27): hồ sơ NCC mở rộng, người liên hệ, người ký / uỷ quyền, lịch sử quan hệ,
// loại NCC cấu hình được, kho tài liệu. Fixture mn6_*.json ghi từ API thật:
//   cd backend && DUMP_FIXTURES=$PWD/../frontend/test/fixtures npx vitest run test/api/vendors-mn6.test.ts
Map<String, dynamic> fx(String name) => (jsonDecode(File('test/fixtures/$name').readAsStringSync()) as Map).cast<String, dynamic>();

typedef Call = (String, String, Map<String, dynamic>?, Map<String, String>);

void main() {
  Future<(List<Call>, AppState)> pump(WidgetTester tester, Widget Function(BuildContext, AppState) home, Object? Function(String method, String path, Map<String, String> q) handler,
      {List<String> perms = const ['vendor.read', 'vendor.manage', 'master.read', 'master.manage', 'contract.read', 'contract.update', 'contract.view_value', 'pr.read']}) async {
    final calls = <Call>[];
    final client = MockClient((req) async {
      final path = req.url.path.replaceFirst('/api/v1', '');
      final body = req.body.isNotEmpty ? (jsonDecode(req.body) as Map).cast<String, dynamic>() : null;
      calls.add((req.method, path, body, req.url.queryParameters));
      final res = handler(req.method, path, req.url.queryParameters);
      if (res is http.Response) return res;
      if (res == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': path}}), 404);
      return http.Response.bytes(utf8.encode(jsonEncode(res)), req.method == 'POST' ? 201 : 200, headers: {'content-type': 'application/json; charset=utf-8'});
    });
    final s = AppState(ApiClient(client: client, baseUrl: 'http://test/api/v1'));
    s.user = CurrentUser({'id': 'u1', 'username': 'proc.admin', 'fullName': 'Tester', 'roles': ['PROCUREMENT_ADMIN'], 'permissions': {for (final p in perms) p: 'all'}});
    s.master = {'departments': [], 'projects': [], 'categories': [], 'package_types': []};
    tester.view.physicalSize = const Size(1600, 2600);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    final router = GoRouter(initialLocation: '/', routes: [
      GoRoute(path: '/', builder: (ctx, _) => Scaffold(body: home(ctx, s))),
      GoRoute(path: '/prs/:id', builder: (_, st) => Scaffold(body: Text('PR ${st.pathParameters['id']}'))),
    ]);
    await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp.router(routerConfig: router)));
    await tester.pumpAndSettle();
    return (calls, s);
  }

  Finder lastDialogField(int i) => find.descendant(of: find.byType(AlertDialog).last, matching: find.byType(TextFormField)).at(i);

  test('profile and signatory bodies: blanks clear values, money stays a string, no float', () {
    final p = vendorProfileBody({'name': 'Công ty A', 'vendor_type': 'SI', 'website': 'https://a.vn'}, 3);
    expect(p['version'], 3);
    expect(p['website'], 'https://a.vn');
    expect(p.containsKey('address'), isTrue);
    expect(p['address'], isNull); // bỏ trống = xoá giá trị cũ
    final s = signatoryBody({'full_name': 'A', 'authority_type': 'POWER_OF_ATTORNEY', 'valid_from': '2026-01-01', 'max_amount_vnd': '500000000', 'authorization_no': 'UQ-1'});
    expect(s, {'full_name': 'A', 'authority_type': 'POWER_OF_ATTORNEY', 'valid_from': '2026-01-01', 'authorization_no': 'UQ-1', 'max_amount_vnd': '500000000'});
    expect(s['max_amount_vnd'], isA<String>());
    expect(statusForState('EFFECTIVE'), 'ACTIVE');
    expect(statusForState('NOT_YET_EFFECTIVE'), 'PENDING');
    expect(statusForState('EXPIRED'), 'CANCELLED');
  });

  testWidgets('vendor detail shows contacts, signatories by state; adds a signatory and revokes only with a reason', (tester) async {
    final v = fx('mn6_vendor_detail.json');
    final id = v['id'] as String;
    final (calls, _) = await pump(tester, (ctx, s) => Center(child: TextButton(onPressed: () => showDialog<void>(context: ctx, builder: (_) => VendorDetailDialog(id: id, api: s.api, manage: true)), child: const Text('open'))), (m, p, q) {
      if (p == '/vendors/$id') return v;
      if (m == 'POST' || m == 'PATCH') return {'id': 'x'};
      return {'items': []};
    });
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('vd-contact-Trần Thị Bán')), findsOneWidget);
    expect(find.textContaining('Đầu mối chính'), findsWidgets);
    expect(find.byKey(const Key('vd-sig-Nguyễn Đại Diện')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('vd-sig-Nguyễn Đại Diện')), matching: find.text('Đang hiệu lực')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('vd-sig-Hoàng Hết Hạn')), matching: find.text('Hết hiệu lực')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('vd-sig-Phạm Uỷ Quyền')), matching: find.text('Đã thu hồi')), findsOneWidget);
    // Uỷ quyền đã thu hồi không có nút thu hồi lại.
    expect(find.byKey(const Key('vd-sig-revoke-Phạm Uỷ Quyền')), findsNothing);
    expect(find.byKey(const Key('vd-history')), findsOneWidget);

    await tester.ensureVisible(find.byKey(const Key('vd-sig-add')));
    await tester.tap(find.byKey(const Key('vd-sig-add')));
    await tester.pumpAndSettle();
    await tester.enterText(lastDialogField(0), 'Đỗ Uỷ Quyền');
    await tester.enterText(lastDialogField(2), 'UQ-2026/01');
    await tester.enterText(lastDialogField(5), '500000000');
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    final post = calls.lastWhere((x) => x.$1 == 'POST' && x.$2 == '/vendors/$id/signatories').$3!;
    expect(post['full_name'], 'Đỗ Uỷ Quyền');
    expect(post['authority_type'], 'POWER_OF_ATTORNEY');
    expect(post['authorization_no'], 'UQ-2026/01');
    expect(post['max_amount_vnd'], isA<String>());
    expect(post['max_amount_vnd'].toString().replaceAll(RegExp(r'[^0-9]'), ''), '500000000');
    expect(post['valid_from'], matches(RegExp(r'^\d{4}-\d{2}-\d{2}$')));

    final rep = (v['signatories'] as List).cast<Map>().firstWhere((s) => s['full_name'] == 'Nguyễn Đại Diện');
    await tester.ensureVisible(find.byKey(const Key('vd-sig-revoke-Nguyễn Đại Diện')));
    await tester.tap(find.byKey(const Key('vd-sig-revoke-Nguyễn Đại Diện')));
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(of: find.byType(AlertDialog).last, matching: find.byType(FilledButton)));
    await tester.pumpAndSettle();
    expect(calls.where((x) => x.$1 == 'PATCH' && x.$2.contains('/signatories/')), isEmpty); // thiếu lý do: không gửi
    await tester.enterText(lastDialogField(0), 'Đã thay người đại diện');
    await tester.tap(find.descendant(of: find.byType(AlertDialog).last, matching: find.byType(FilledButton)));
    await tester.pumpAndSettle();
    final patch = calls.lastWhere((x) => x.$1 == 'PATCH' && x.$2 == '/vendors/$id/signatories/${rep['id']}').$3!;
    expect(patch, {'version': rep['version'], 'status': 'REVOKED', 'revoked_reason': 'Đã thay người đại diện'});
  });

  testWidgets('relationship history separates first evidence date from the user-entered date and lists events (AT-MN-27)', (tester) async {
    final h = fx('mn6_history.json');
    await pump(tester, (ctx, s) => const VendorHistoryDialog(vendorId: 'v1'), (m, p, q) => p == '/vendors/v1/history' ? h : null);
    expect(tester.widget<Text>(find.byKey(const Key('vh-first'))).data, '01/11/2025');
    expect(tester.widget<Text>(find.byKey(const Key('vh-since'))).data, '01/05/2015');
    expect(tester.widget<Text>(find.byKey(const Key('vh-rfx'))).data, '2 / 0 / 1');
    expect(tester.widget<Text>(find.byKey(const Key('vh-contracts'))).data, '1 (1)');
    expect(tester.widget<Text>(find.byKey(const Key('vh-value'))).data, contains('300.000.000'));
    expect(tester.widget<Text>(find.byKey(const Key('vh-paid'))).data, contains('100.000.000'));
    final events = h['events'] as List;
    for (var i = 0; i < events.length; i++) {
      expect(find.byKey(Key('vh-ev-$i')), findsOneWidget);
    }
    expect(find.textContaining('Thanh toán · ${events[0]['ref_code']}'), findsOneWidget);
    expect(find.textContaining('Ký hợp đồng · ${events[1]['ref_code']}'), findsOneWidget);
    expect(find.textContaining('Trúng thầu RFx'), findsOneWidget);
  });

  testWidgets('signatory register shows state per row and sends state / expiring filters', (tester) async {
    final r = fx('mn6_signatories.json');
    final (calls, _) = await pump(tester, (ctx, s) => const VendorSignatoriesScreen(), (m, p, q) => p == '/vendors/signatories' ? r : null);
    for (final s in (r['items'] as List).cast<Map>()) {
      expect(find.byKey(Key('vs-${s['vendor_code']}-${s['full_name']}')), findsOneWidget);
    }
    expect(find.text('Đang hiệu lực'), findsWidgets);
    expect(find.text('Hết hiệu lực'), findsWidgets);
    await tester.tap(find.byKey(const Key('vs-expiring')));
    await tester.pumpAndSettle();
    expect(calls.last.$4['expiring_within_days'], isNotNull);
    await tester.tap(find.byKey(const Key('vs-state')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Đã thu hồi').last);
    await tester.pumpAndSettle();
    expect(calls.last.$4['state'], 'REVOKED');
  });

  testWidgets('relationships list shows evidence counts per vendor', (tester) async {
    final r = fx('mn6_relationships.json');
    final (calls, _) = await pump(tester, (ctx, s) => const VendorRelationshipsScreen(), (m, p, q) => p == '/vendors/relationships' ? r : null);
    final row = (r['items'] as List).first as Map;
    expect(find.byKey(Key('vr-${row['code']}')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('vr-search')), row['code'] as String);
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(calls.last.$4['q'], row['code']);
  });

  testWidgets('vendor type catalogue lists usage, adds a type with an upper-case code and toggles active', (tester) async {
    final t = fx('mn6_types.json');
    final (calls, _) = await pump(tester, (ctx, s) => const VendorTypesScreen(), (m, p, q) {
      if (p == '/vendors/types' && m == 'GET') return t;
      return {'code': 'X'};
    });
    final inactive = (t['items'] as List).cast<Map>().firstWhere((x) => x['is_active'] == false);
    expect(find.byKey(Key('vt-${inactive['code']}')), findsOneWidget);
    expect(tester.widget<Switch>(find.byKey(Key('vt-active-${inactive['code']}'))).value, isFalse);
    await tester.tap(find.byKey(Key('vt-active-${inactive['code']}')));
    await tester.pumpAndSettle();
    expect(calls.lastWhere((x) => x.$1 == 'PATCH').$2, '/vendors/types/${inactive['code']}');
    expect(calls.lastWhere((x) => x.$1 == 'PATCH').$3, {'is_active': true});

    await tester.tap(find.byKey(const Key('vt-add')));
    await tester.pumpAndSettle();
    await tester.enterText(lastDialogField(0), 'fintech');
    await tester.enterText(lastDialogField(1), 'Công nghệ tài chính');
    await tester.enterText(lastDialogField(2), 'Fintech');
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    final post = calls.lastWhere((x) => x.$1 == 'POST').$3!;
    expect(post['code'], 'FINTECH');
    expect(post['name_vi'], 'Công nghệ tài chính');
  });

  testWidgets('document library lists metadata within scope and filters by module', (tester) async {
    final r = fx('mn6_library.json');
    final (calls, _) = await pump(tester, (ctx, s) => const DocumentLibraryScreen(), (m, p, q) => p == '/documents/library' ? r : null);
    final d = (r['items'] as List).first as Map;
    expect(find.byKey(Key('dl-${d['filename']}')), findsOneWidget);
    expect(find.byKey(Key('dl-download-${d['filename']}')), findsOneWidget);
    expect(tester.widget<Text>(find.byKey(const Key('dl-total'))).data, '${r['total']} tài liệu');
    expect(find.textContaining('${d['ref_code']}'), findsWidgets);
    await tester.tap(find.byKey(const Key('dl-entity')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Hợp đồng').last);
    await tester.pumpAndSettle();
    expect(calls.last.$4['entity'], 'contract');
  });

  testWidgets('contract detail shows the vendor signatory and lets the manager pick an effective one', (tester) async {
    final c0 = fx('contract_renewal.json');
    final sig = fx('mn6_signatories.json');
    final c = {...c0, 'vendor_signatory_id': null, 'vendor_signatory_name': null, 'vendor_signatory_position': null};
    final eff = (sig['items'] as List).cast<Map>().firstWhere((s) => s['state'] == 'EFFECTIVE');
    final (calls, _) = await pump(tester, (ctx, s) => Center(child: TextButton(onPressed: () => showContractDialog(ctx, c['id'] as String), child: const Text('open'))), (m, p, q) {
      if (p == '/contracts/${c['id']}') return c;
      if (p == '/vendors/signatories') return sig;
      if (p == '/documents') return {'items': [], 'can_download': true};
      return {'items': []};
    });
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(tester.widget<Text>(find.byKey(const Key('ct-vendor-signatory'))).data, 'Chưa chọn');
    await tester.tap(find.byKey(const Key('ct-vendor-signatory-edit')));
    await tester.pumpAndSettle();
    expect(calls.last.$4['vendor_id'], c['vendor_id']);
    await tester.tap(find.text('Chưa chọn').last);
    await tester.pumpAndSettle();
    // Chỉ người còn hiệu lực được liệt kê.
    expect(find.textContaining('Hoàng Hết Hạn'), findsNothing);
    expect(find.textContaining('Phạm Uỷ Quyền'), findsNothing);
    await tester.tap(find.textContaining('${eff['full_name']}').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    final patch = calls.lastWhere((x) => x.$1 == 'PATCH' && x.$2 == '/contracts/${c['id']}').$3!;
    expect(patch, {'vendor_signatory_id': eff['id'], 'version': c['version']});
  });

  testWidgets('a signatory rejected by the server (limit / not effective) is explained inside the contract dialog', (tester) async {
    final c = {...fx('contract_renewal.json'), 'vendor_signatory_id': null, 'vendor_signatory_name': null, 'vendor_signatory_position': null};
    final sig = fx('mn6_signatories.json');
    final eff = (sig['items'] as List).cast<Map>().firstWhere((s) => s['state'] == 'EFFECTIVE');
    await pump(tester, (ctx, s) => Center(child: TextButton(onPressed: () => showContractDialog(ctx, c['id'] as String), child: const Text('open'))), (m, p, q) {
      if (m == 'PATCH' && p == '/contracts/${c['id']}') {
        return http.Response(jsonEncode({'error': {'code': 'SIGNATORY_LIMIT_EXCEEDED', 'message': 'limit'}}), 422, headers: {'content-type': 'application/json'});
      }
      if (p == '/contracts/${c['id']}') return c;
      if (p == '/vendors/signatories') return sig;
      return {'items': []};
    });
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('ct-vendor-signatory-edit')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chưa chọn').last);
    await tester.pumpAndSettle();
    await tester.tap(find.textContaining('${eff['full_name']}').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    expect(tester.widget<Text>(find.byKey(const Key('ct-vendor-signatory-error'))).data, 'Giá trị hợp đồng vượt hạn mức ký của người ký phía NCC.');
    await tester.tap(find.text('Đóng').last);
    await tester.pumpAndSettle();
    expect(tester.widget<Text>(find.byKey(const Key('ct-vendor-signatory'))).data, 'Chưa chọn');
  });
}
