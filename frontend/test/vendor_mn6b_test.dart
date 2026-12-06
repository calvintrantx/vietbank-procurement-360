import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/vendor_mn6b_screens.dart';
import 'package:vietbank_procurement_360/screens/vendor_screens.dart';

// Phase MN-6b (REQ-MN-044, 045): Due Diligence có nguồn / xác minh, Scorecard theo tiêu chí cấu hình trong Studio,
// 6 trạng thái NCC và đổi trạng thái qua đề nghị + phê duyệt. Fixture mn6b_*.json ghi từ API thật:
//   cd backend && DUMP_FIXTURES=$PWD/../frontend/test/fixtures npx vitest run test/api/vendors-mn6b.test.ts
Map<String, dynamic> fx(String name) => (jsonDecode(File('test/fixtures/$name').readAsStringSync()) as Map).cast<String, dynamic>();

typedef Call = (String, String, Map<String, dynamic>?, Map<String, String>);

const _manage = ['vendor.read', 'vendor.manage', 'master.read'];

void main() {
  Future<List<Call>> pump(WidgetTester tester, Widget Function(BuildContext, AppState) home, Object? Function(String method, String path, Map<String, String> q) handler,
      {List<String> perms = _manage}) async {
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
    await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(home: Builder(builder: (ctx) => Scaffold(body: home(ctx, s))))));
    await tester.pumpAndSettle();
    return calls;
  }

  Widget opener(BuildContext ctx, AppState s, String id) =>
      Center(child: TextButton(onPressed: () => showDialog<void>(context: ctx, builder: (_) => VendorDetailDialog(id: id, api: s.api, manage: true)), child: const Text('open')));

  Finder inLastDialog(Finder f) => find.descendant(of: find.byType(AlertDialog).last, matching: f);
  http.Response err(int status, String code) => http.Response(jsonEncode({'error': {'code': code, 'message': code}}), status, headers: {'content-type': 'application/json'});

  test('bodies: scores keyed by configured criteria as integers, DD sends only filled fields', () {
    final criteria = (fx('mn6b_scorecard_config.json')['payload']['criteria'] as List).cast<Map>();
    final b = scorecardBody(criteria, {'period': '2026-FY', 'score_quality': '5', 'score_sla': '4', 'score_innovation': '3'});
    expect(b, {'period': '2026-FY', 'scores': {'quality': 5, 'sla': 4, 'innovation': 3}});
    final d = dueDiligenceBody({'check_type': 'LEGAL', 'result': 'PASS', 'source': 'Cổng ĐKKD', 'source_date': '2026-11-01', 'ai_assisted': 'true'});
    expect(d, {'check_type': 'LEGAL', 'result': 'PASS', 'source': 'Cổng ĐKKD', 'source_date': '2026-11-01', 'ai_assisted': true});
    expect(vendorStatuses, ['ACTIVE', 'CONDITIONAL', 'RESTRICTED', 'SUSPENDED', 'BLACKLISTED', 'INACTIVE']);
    expect(vendorStatusTag('ACTIVE'), 'ACTIVE');
    expect(vendorStatusTag('CONDITIONAL'), 'PENDING');
    expect(vendorStatusTag('BLACKLISTED'), 'CANCELLED');
  });

  testWidgets('vendor detail: status tag, snapshot criteria per scorecard, new score follows the Studio config', (tester) async {
    final v = fx('mn6b_vendor_detail.json');
    final cfg = fx('mn6b_scorecard_config.json');
    final id = v['id'] as String;
    final calls = await pump(tester, (ctx, s) => opener(ctx, s, id), (m, p, q) {
      if (p == '/vendors/$id') return v;
      if (p == '/vendors/scorecard-config') return cfg;
      if (m == 'POST') return {'id': 'x'};
      return {'items': []};
    });
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.descendant(of: find.byKey(const Key('vst-current')), matching: find.text('Đủ điều kiện')), findsOneWidget);
    expect(find.text('NCC đang ở trạng thái không được giao dịch mới.'), findsNothing);
    // Điểm cũ giữ tiêu chí / trọng số tại thời điểm chấm.
    expect(find.descendant(of: find.byKey(const Key('sc-2026-FY')), matching: find.textContaining('Đáp ứng SLA 4 (30)')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('sc-2025-Q4')), matching: find.textContaining('Giao hàng 3 (25)')), findsOneWidget);
    expect(find.textContaining('86.00/100'), findsOneWidget);

    await tester.ensureVisible(find.byKey(const Key('vendor-score-add')));
    await tester.tap(find.byKey(const Key('vendor-score-add')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Studio ${cfg['code']} v1'), findsOneWidget);
    expect(find.textContaining('Loại kỳ: FY'), findsOneWidget);
    expect(find.textContaining('Đổi mới (trọng số 20)'), findsOneWidget);
    expect(inLastDialog(find.textContaining('Giao hàng')), findsNothing); // bộ mặc định không còn dùng
    await tester.enterText(inLastDialog(find.byType(TextFormField)).first, '2027-FY');
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    final post = calls.lastWhere((x) => x.$1 == 'POST' && x.$2 == '/vendors/$id/scorecards').$3!;
    expect(post, {'period': '2027-FY', 'scores': {'quality': 3, 'sla': 3, 'innovation': 3}});
  });

  testWidgets('status change goes through a request; server errors show inside a dialog', (tester) async {
    final v = fx('mn6b_vendor_detail.json');
    final id = v['id'] as String;
    final calls = await pump(tester, (ctx, s) => opener(ctx, s, id), (m, p, q) {
      if (p == '/vendors/$id') return v;
      if (m == 'POST' && p == '/vendors/$id/status-requests') return err(409, 'PENDING_REQUEST_EXISTS');
      return {'items': []};
    });
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('vendor-status')));
    await tester.pumpAndSettle();
    expect(find.textContaining('không mời RFx'), findsOneWidget);
    await tester.tap(inLastDialog(find.byType(DropdownButtonFormField<String>)).first);
    await tester.pumpAndSettle();
    // Không có lựa chọn trùng trạng thái hiện tại.
    expect(find.text('Đủ điều kiện'), findsOneWidget); // chỉ thẻ trạng thái, không có trong menu
    await tester.tap(find.text('Tạm ngừng').last);
    await tester.pumpAndSettle();
    await tester.enterText(inLastDialog(find.byType(TextFormField)).last, 'Chậm giao hàng 3 lần');
    await tester.tap(find.text('Lưu').last);
    await tester.pumpAndSettle();
    final post = calls.lastWhere((x) => x.$1 == 'POST' && x.$2 == '/vendors/$id/status-requests').$3!;
    expect(post, {'to_status': 'SUSPENDED', 'reason': 'Chậm giao hàng 3 lần'});
    expect(tester.widget<Text>(find.byKey(const Key('error-dialog-text'))).data, 'NCC đang có đề nghị đổi trạng thái chờ duyệt.');
    expect(calls.where((x) => x.$1 == 'PATCH'), isEmpty); // không còn đổi trạng thái trực tiếp
  });

  testWidgets('pending request: approver sees approve / reject (reject needs a reason); requester only sees cancel', (tester) async {
    final v = fx('mn6b_vendor_detail.json');
    final req = (fx('mn6b_status_requests.json')['items'] as List).first as Map<String, dynamic>;
    final id = v['id'] as String;
    final detail = {...v, 'pending_status_request': {...req, 'vendor_code': v['code']}};
    final calls = await pump(tester, (ctx, s) => opener(ctx, s, id), (m, p, q) {
      if (p == '/vendors/$id') return detail;
      if (m == 'POST') return {'id': 'x'};
      return {'items': []};
    }, perms: [..._manage, 'vendor.status_approve']);
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    final code = v['code'];
    expect(find.byKey(const Key('vendor-status')), findsNothing); // đang có đề nghị chờ duyệt
    expect(find.textContaining('Đang chờ duyệt: Đủ điều kiện › Tạm ngừng'), findsOneWidget);
    expect(find.byKey(Key('vst-cancel-$code')), findsNothing); // không phải người đề nghị
    await tester.tap(find.byKey(Key('vst-reject-$code')));
    await tester.pumpAndSettle();
    await tester.tap(inLastDialog(find.byType(FilledButton)));
    await tester.pumpAndSettle();
    expect(calls.where((x) => x.$2.endsWith('/decision')), isEmpty); // thiếu lý do: không gửi
    await tester.enterText(inLastDialog(find.byType(TextFormField)), 'Chưa đủ căn cứ');
    await tester.tap(inLastDialog(find.byType(FilledButton)));
    await tester.pumpAndSettle();
    expect(calls.lastWhere((x) => x.$2 == '/vendors/status-requests/${req['id']}/decision').$3, {'decision': 'REJECT', 'note': 'Chưa đủ căn cứ'});
  });

  testWidgets('requester without approve permission can only cancel', (tester) async {
    final v = fx('mn6b_vendor_detail.json');
    final req = (fx('mn6b_status_requests.json')['items'] as List).first as Map<String, dynamic>;
    final id = v['id'] as String;
    final detail = {...v, 'pending_status_request': {...req, 'vendor_code': v['code'], 'requested_by': 'u1'}};
    final calls = await pump(tester, (ctx, s) => opener(ctx, s, id), (m, p, q) {
      if (p == '/vendors/$id') return detail;
      if (m == 'POST') return {'id': 'x'};
      return {'items': []};
    });
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    final code = v['code'];
    expect(find.byKey(Key('vst-approve-$code')), findsNothing);
    expect(find.byKey(Key('vst-reject-$code')), findsNothing);
    await tester.tap(find.byKey(Key('vst-cancel-$code')));
    await tester.pumpAndSettle();
    expect(calls.where((x) => x.$1 == 'POST' && x.$2 == '/vendors/status-requests/${req['id']}/cancel'), hasLength(1));
  });

  testWidgets('blocked vendor shows the no-new-business warning', (tester) async {
    final v = {...fx('mn6b_vendor_detail.json'), 'status': 'SUSPENDED', 'status_reason': 'Vi phạm SLA', 'can_transact': false};
    final id = v['id'] as String;
    await pump(tester, (ctx, s) => opener(ctx, s, id), (m, p, q) => p == '/vendors/$id' ? v : {'items': []});
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.descendant(of: find.byKey(const Key('vst-current')), matching: find.text('Tạm ngừng')), findsOneWidget);
    expect(find.text('NCC đang ở trạng thái không được giao dịch mới.'), findsOneWidget);
    expect(find.text('Vi phạm SLA'), findsOneWidget);
  });

  testWidgets('due diligence list: source and verification shown, verify only on unverified, filters sent', (tester) async {
    final d = fx('mn6b_due_diligence.json');
    final items = (d['items'] as List).cast<Map>();
    final calls = await pump(tester, (ctx, s) => const VendorDueDiligenceScreen(), (m, p, q) {
      if (p == '/vendors/due-diligence') return d;
      if (m == 'POST') return {'id': 'x'};
      return null;
    });
    expect(calls.first.$4['verification_status'], isNull);
    final legal = find.byKey(const Key('dd-NCC-00008-LEGAL'));
    expect(find.descendant(of: legal, matching: find.textContaining('Cổng thông tin quốc gia về đăng ký doanh nghiệp (MSDN 0312345678)')), findsOneWidget);
    expect(find.descendant(of: legal, matching: find.text('Đã xác minh')), findsOneWidget);
    expect(find.descendant(of: legal, matching: find.textContaining('Xác minh bởi Trần Thị Bình')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('dd-NCC-00008-TAX')), matching: find.text('Không xác minh được')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('dd-NCC-00008-TAX')), matching: find.textContaining('Có AI hỗ trợ soạn')), findsOneWidget);
    expect(find.byKey(const Key('dd-verify-NCC-00008-LEGAL')), findsNothing);
    expect(find.byKey(const Key('dd-verify-NCC-00008-TAX')), findsNothing);

    final fin = items.firstWhere((x) => x['check_type'] == 'FINANCIAL');
    await tester.tap(find.byKey(const Key('dd-verify-NCC-00008-FINANCIAL')));
    await tester.pumpAndSettle();
    await tester.tap(inLastDialog(find.byType(FilledButton)));
    await tester.pumpAndSettle();
    expect(calls.lastWhere((x) => x.$2 == '/vendors/due-diligence/${fin['id']}/verify').$3, {'decision': 'VERIFIED'});

    await tester.tap(find.byKey(const Key('dd-expiring')));
    await tester.pumpAndSettle();
    expect(calls.last.$4['expiring_within_days'], '30');
    await tester.tap(find.byKey(const Key('dd-ver')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chưa xác minh').last);
    await tester.pumpAndSettle();
    expect(calls.last.$4['verification_status'], 'UNVERIFIED');
  });

  testWidgets('due diligence list is read-only without vendor.manage', (tester) async {
    final d = fx('mn6b_due_diligence.json');
    await pump(tester, (ctx, s) => const VendorDueDiligenceScreen(), (m, p, q) => p == '/vendors/due-diligence' ? d : null, perms: ['vendor.read']);
    expect(find.byKey(const Key('dd-verify-NCC-00008-FINANCIAL')), findsNothing);
    expect(find.byKey(const Key('dd-reject-NCC-00008-FINANCIAL')), findsNothing);
  });

  testWidgets('scorecards list shows the active config and sends the period filter', (tester) async {
    final sc = fx('mn6b_scorecards.json');
    final cfg = fx('mn6b_scorecard_config.json');
    final calls = await pump(tester, (ctx, s) => const VendorScorecardsScreen(), (m, p, q) {
      if (p == '/vendors/scorecard-config') return cfg;
      if (p == '/vendors/scorecards') return sc;
      return null;
    });
    expect(find.descendant(of: find.byKey(const Key('sc-config')), matching: find.textContaining('Studio ${cfg['code']} v1')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('sc-config')), matching: find.text('Chất lượng 50% · Đáp ứng SLA 30% · Đổi mới 20%')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('sc-NCC-00011-2026-FY')), matching: find.text('86.00/100')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('sc-NCC-00011-2026-FY')), matching: find.textContaining('${cfg['code']} v1')), findsOneWidget);
    expect(find.byKey(const Key('sc-NCC-00011-2025-Q4')), findsOneWidget);
    await tester.enterText(find.byKey(const Key('sc-period')), '2026-fy');
    await tester.testTextInput.receiveAction(TextInputAction.done);
    await tester.pumpAndSettle();
    expect(calls.lastWhere((x) => x.$2 == '/vendors/scorecards').$4['period'], '2026-FY');
  });

  testWidgets('status request queue defaults to pending and approves', (tester) async {
    final r = fx('mn6b_status_requests.json');
    final req = (r['items'] as List).first as Map;
    final calls = await pump(tester, (ctx, s) => const VendorStatusRequestsScreen(), (m, p, q) {
      if (p == '/vendors/status-requests') return r;
      if (m == 'POST') return {'id': 'x'};
      return null;
    }, perms: [..._manage, 'vendor.status_approve']);
    expect(calls.first.$4['status'], 'PENDING');
    expect(find.textContaining('${req['vendor_code']} · ${req['vendor_name']} · Đang chờ duyệt: Đủ điều kiện › Tạm ngừng'), findsOneWidget);
    await tester.tap(find.byKey(Key('vst-approve-${req['vendor_code']}')));
    await tester.pumpAndSettle();
    await tester.tap(inLastDialog(find.byType(FilledButton)));
    await tester.pumpAndSettle();
    expect(calls.lastWhere((x) => x.$2.endsWith('/decision')).$3, {'decision': 'APPROVE'});
    expect(calls.last.$2, '/vendors/status-requests'); // tải lại sau khi duyệt
    await tester.tap(find.byKey(const Key('vst-filter')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Tất cả').last);
    await tester.pumpAndSettle();
    expect(calls.last.$4.containsKey('status'), isFalse);
  });
}
