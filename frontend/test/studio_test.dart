import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/screens/studio_screens.dart';

/// Backend giả lập cho Administration Studio: ghi lại lời gọi và trả dữ liệu theo route.
class Fake {
  Fake(this.routes);
  final Map<String, Object? Function(Map<String, dynamic>? body, Map<String, String> query)> routes;
  final List<(String, String, Map<String, dynamic>?)> calls = [];

  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    final body = req.body.isEmpty ? null : (jsonDecode(req.body) as Map).cast<String, dynamic>();
    calls.add((req.method, path, body));
    final h = routes['${req.method} $path'];
    if (h == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': 'nf $path'}}), 404);
    return http.Response.bytes(utf8.encode(jsonEncode(h(body, req.url.queryParameters))), 200, headers: {'content-type': 'application/json; charset=utf-8'});
  });

  Iterable<(String, String, Map<String, dynamic>?)> where(String method, String path) => calls.where((c) => c.$1 == method && c.$2 == path);
}

AppState stateFor(Fake f, List<String> perms) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': 'u1', 'username': 'x', 'fullName': 'Tester', 'roles': ['ADMIN'], 'permissions': {for (final p in perms) p: 'all'}});
  return s;
}

Future<void> pump(WidgetTester tester, AppState s, Widget screen) async {
  tester.view.physicalSize = const Size(1440, 1400);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  final router = GoRouter(routes: [
    GoRoute(path: '/', builder: (_, _) => Scaffold(body: screen)),
    GoRoute(path: '/studio/items/:id', builder: (_, st) => Scaffold(body: Text('item ${st.pathParameters['id']}'))),
    GoRoute(path: '/studio/versions/:id', builder: (_, st) => Scaffold(body: Text('version ${st.pathParameters['id']}'))),
  ]);
  await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp.router(routerConfig: router)));
  await tester.pumpAndSettle();
}

Map<String, dynamic> itemRow({String code = 'PR_FIELDS', Map<String, dynamic>? open}) => {
  'id': 'i1', 'kind': 'CUSTOM_FIELD_SET', 'code': code, 'name': 'Trường PR', 'description': null, 'entity': 'pr', 'is_active': true,
  'active': {'id': 'v1', 'version_no': 1, 'effective_from': '2026-11-28T00:00:00Z'}, 'open_version': open, 'scheduled': 0,
};

Map<String, dynamic> version(String status) => {
  'id': 'v2', 'item_id': 'i1', 'version_no': 2, 'status': status, 'code': 'PR_FIELDS', 'kind': 'CUSTOM_FIELD_SET', 'entity': 'pr',
  'payload': {'entity': 'pr', 'fields': []}, 'validation': {'valid': true, 'issues': []}, 'change_note': 'Thêm trường',
};

void main() {
  testWidgets('Studio list: hides create without config.design, shows items and open version', (tester) async {
    final f = Fake({'GET /config/items': (_, _) => {'items': [itemRow(open: {'id': 'v2', 'version_no': 2, 'status': 'IN_REVIEW'})]}});
    await pump(tester, stateFor(f, ['config.read']), const StudioItemsTab());
    expect(find.byKey(const Key('studio-item-PR_FIELDS')), findsOneWidget);
    expect(find.textContaining('Chờ kiểm tra'), findsOneWidget);
    expect(find.byKey(const Key('studio-create')), findsNothing);
  });

  testWidgets('Studio list: filter by kind sends kind query', (tester) async {
    final queries = <Map<String, String>>[];
    final f = Fake({'GET /config/items': (_, q) { queries.add(q); return {'items': []}; }});
    await pump(tester, stateFor(f, ['config.read']), const StudioItemsTab());
    await tester.tap(find.byKey(const Key('studio-filter-AUTOMATION_RULE')));
    await tester.pumpAndSettle();
    expect(queries.first.containsKey('kind'), isFalse);
    expect(queries.last['kind'], 'AUTOMATION_RULE');
    expect(find.text('Chưa có cấu hình nào.'), findsOneWidget);
  });

  testWidgets('Studio create: posts kind, code, name and parsed JSON payload, then opens the item', (tester) async {
    final f = Fake({
      'GET /config/items': (_, _) => {'items': []},
      'POST /config/items': (b, _) => {'item': {'id': 'new1'}, 'version': {'id': 'nv1'}},
    });
    await pump(tester, stateFor(f, ['config.read', 'config.design']), const StudioItemsTab());
    await tester.tap(find.byKey(const Key('studio-create')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('studio-kind-AUTOMATION_RULE')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('studio-code')), 'NOTIFY_NEW_PR');
    await tester.enterText(find.byKey(const Key('studio-name')), 'Báo PR mới');
    await tester.tap(find.byKey(const Key('studio-create-submit')));
    await tester.pumpAndSettle();
    final post = f.where('POST', '/config/items').single.$3!;
    expect(post['kind'], 'AUTOMATION_RULE');
    expect(post['code'], 'NOTIFY_NEW_PR');
    expect((post['payload'] as Map)['trigger'], {'event': 'PR_RECEIVED'});
    expect(find.text('item new1'), findsOneWidget);
  });

  testWidgets('Studio create: invalid JSON blocks submit', (tester) async {
    final f = Fake({'GET /config/items': (_, _) => {'items': []}});
    await pump(tester, stateFor(f, ['config.read', 'config.design']), const StudioItemsTab());
    await tester.tap(find.byKey(const Key('studio-create')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('studio-kind-WORKFLOW')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('studio-code')), 'WF_PR');
    await tester.enterText(find.byKey(const Key('studio-name')), 'Quy trình PR');
    await tester.enterText(find.byKey(const Key('studio-payload')), '{ not json');
    await tester.tap(find.byKey(const Key('studio-create-submit')));
    await tester.pumpAndSettle();
    expect(find.text('Nội dung không phải JSON hợp lệ'), findsOneWidget);
    expect(f.where('POST', '/config/items'), isEmpty);
  });

  testWidgets('Version DRAFT: maker sees edit / submit, not review or approve; submit calls API', (tester) async {
    final f = Fake({'GET /config/versions/v2': (_, _) => version('DRAFT'), 'POST /config/versions/v2/submit': (_, _) => {'id': 'v2', 'status': 'IN_REVIEW'}});
    await pump(tester, stateFor(f, ['config.read', 'config.design']), const StudioVersionScreen(id: 'v2'));
    expect(find.byKey(const Key('studio-edit')), findsOneWidget);
    expect(find.byKey(const Key('studio-review-pass')), findsNothing);
    expect(find.byKey(const Key('studio-approve')), findsNothing);
    expect(find.text('Cấu hình hợp lệ'), findsOneWidget);
    await tester.tap(find.byKey(const Key('studio-submit')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/config/versions/v2/submit'), hasLength(1));
  });

  testWidgets('Version DRAFT CUSTOM_FIELD_SET: table editor saves the new field via PUT payload', (tester) async {
    final f = Fake({
      'GET /config/versions/v2': (_, _) => version('DRAFT'),
      'PUT /config/versions/v2': (b, _) => {'id': 'v2', 'validation': {'valid': true, 'issues': []}},
    });
    await pump(tester, stateFor(f, ['config.read', 'config.design']), const StudioVersionScreen(id: 'v2'));
    expect(find.byKey(const Key('studio-edit-json')), findsOneWidget);
    await tester.tap(find.byKey(const Key('studio-edit')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('fse-add')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('fse-key-0')), 'cost_center');
    await tester.enterText(find.byKey(const Key('fse-label-0')), 'Trung tâm chi phí');
    await tester.tap(find.byKey(const Key('fse-save')));
    await tester.pumpAndSettle();
    final body = f.where('PUT', '/config/versions/v2').single.$3!;
    expect(body['payload'], {'entity': 'pr', 'fields': [{'key': 'cost_center', 'label_vi': 'Trung tâm chi phí', 'type': 'TEXT', 'order': 10}]});
  });

  testWidgets('Preview by role: sends the draft payload with the role; shows editable / read-only / hidden fields by group', (tester) async {
    final payload = {
      'entity': 'pr',
      'groups': [{'key': 'finance', 'label_vi': 'Tài chính'}],
      'fields': [
        {'key': 'qty', 'label_vi': 'Số lượng', 'type': 'NUMBER'},
        {'key': 'total', 'label_vi': 'Thành tiền', 'type': 'FORMULA', 'formula': 'qty * 2', 'group': 'finance'},
        {'key': 'secret_note', 'label_vi': 'Ghi chú tài chính', 'type': 'TEXT', 'view_permission': 'pr.view_financial'},
      ],
    };
    final f = Fake({
      'GET /config/versions/v2': (_, _) => {...version('IN_REVIEW'), 'payload': payload},
      'GET /config/form-preview/roles': (_, _) => [{'code': 'PURCHASER', 'name_vi': 'Chuyên viên mua sắm'}, {'code': 'DIRECTOR', 'name_vi': 'Giám đốc'}],
      'POST /config/form-preview': (b, _) => {
        'role': b!['role'], 'entity': 'pr', 'groups': payload['groups'],
        'record_access': {'read': true, 'update': true, 'read_scope': 'team', 'update_scope': 'own'},
        'fields': [
          {...(payload['fields'] as List)[0] as Map, 'visible': true, 'editable': true},
          {...(payload['fields'] as List)[1] as Map, 'visible': true, 'editable': false},
          {...(payload['fields'] as List)[2] as Map, 'visible': false, 'editable': false},
        ],
      },
    });
    await pump(tester, stateFor(f, ['config.read', 'config.review']), const StudioVersionScreen(id: 'v2'));
    await tester.tap(find.byKey(const Key('studio-preview-role')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('fp-role')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chuyên viên mua sắm (PURCHASER)').last);
    await tester.pumpAndSettle();
    final body = f.where('POST', '/config/form-preview').single.$3!;
    expect(body['role'], 'PURCHASER');
    expect(body['payload'], payload);
    expect(find.text('2 trường hiển thị, 1 trường sửa được, 1 trường bị ẩn'), findsOneWidget);
    expect(find.byKey(const Key('fp-group-finance')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('fp-field-qty')), matching: find.textContaining('Sửa được')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('fp-field-total')), matching: find.textContaining('Chỉ xem')), findsOneWidget);
    expect(find.byKey(const Key('fp-field-secret_note')), findsNothing);
    expect(find.byKey(const Key('fp-hidden-secret_note')), findsOneWidget);
    expect(find.text('Phạm vi hồ sơ: xem theo nhóm, cập nhật hồ sơ của mình'), findsOneWidget);
  });

  testWidgets('Version IN_REVIEW: reviewer passes review', (tester) async {
    final f = Fake({'GET /config/versions/v2': (_, _) => version('IN_REVIEW'), 'POST /config/versions/v2/review': (_, _) => {'id': 'v2', 'status': 'REVIEWED'}});
    await pump(tester, stateFor(f, ['config.read', 'config.review']), const StudioVersionScreen(id: 'v2'));
    expect(find.byKey(const Key('studio-edit')), findsNothing);
    await tester.tap(find.byKey(const Key('studio-review-pass')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Xác nhận'));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/config/versions/v2/review').single.$3!['decision'], 'pass');
  });

  testWidgets('Version IN_REVIEW: reject requires a reason', (tester) async {
    final f = Fake({'GET /config/versions/v2': (_, _) => version('IN_REVIEW'), 'POST /config/versions/v2/review': (_, _) => {'id': 'v2', 'status': 'REJECTED'}});
    await pump(tester, stateFor(f, ['config.read', 'config.review']), const StudioVersionScreen(id: 'v2'));
    await tester.tap(find.byKey(const Key('studio-review-reject')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Xác nhận'));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/config/versions/v2/review'), isEmpty);
    await tester.enterText(find.byType(TextFormField).last, 'Thiếu trường bắt buộc');
    await tester.tap(find.text('Xác nhận'));
    await tester.pumpAndSettle();
    final body = f.where('POST', '/config/versions/v2/review').single.$3!;
    expect(body['decision'], 'reject');
    expect(body['comment'], 'Thiếu trường bắt buộc');
  });

  testWidgets('Version REVIEWED: approver publishes without date (effective now)', (tester) async {
    final f = Fake({'GET /config/versions/v2': (_, _) => version('REVIEWED'), 'POST /config/versions/v2/approve': (_, _) => {'id': 'v2', 'status': 'PUBLISHED'}});
    await pump(tester, stateFor(f, ['config.read', 'config.approve']), const StudioVersionScreen(id: 'v2'));
    await tester.tap(find.byKey(const Key('studio-approve')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Lưu'));
    await tester.pumpAndSettle();
    final body = f.where('POST', '/config/versions/v2/approve').single.$3!;
    expect(body['decision'], 'approve');
    expect(body.containsKey('effective_from'), isFalse);
  });

  testWidgets('Version PUBLISHED: rollback only with config.approve', (tester) async {
    final f = Fake({'GET /config/versions/v2': (_, _) => version('PUBLISHED')});
    await pump(tester, stateFor(f, ['config.read', 'config.design', 'config.review']), const StudioVersionScreen(id: 'v2'));
    expect(find.byKey(const Key('studio-rollback')), findsNothing);
    expect(find.byKey(const Key('studio-submit')), findsNothing);
  });

  testWidgets('Version: validate shows issues from the server', (tester) async {
    final f = Fake({
      'GET /config/versions/v2': (_, _) => {...version('DRAFT'), 'validation': null},
      'POST /config/versions/v2/validate': (_, _) => {'valid': false, 'issues': [{'level': 'error', 'path': 'fields[0].formula', 'message': 'Tham chiếu vòng'}]},
    });
    await pump(tester, stateFor(f, ['config.read']), const StudioVersionScreen(id: 'v2'));
    await tester.tap(find.byKey(const Key('studio-validate')));
    await tester.pumpAndSettle();
    expect(find.text('Cấu hình chưa hợp lệ'), findsOneWidget);
    expect(find.textContaining('Tham chiếu vòng'), findsOneWidget);
  });

  testWidgets('Automation monitor: retry only on FAILED runs with config.approve', (tester) async {
    final f = Fake({
      'GET /config/automation/runs': (_, _) => {
        'items': [
          {'id': 'r1', 'status': 'FAILED', 'attempts': 3, 'max_attempts': 3, 'last_error': 'boom', 'created_at': '2026-11-28T01:00:00Z', 'rule_name': 'Báo PR', 'rule_version': 1, 'event': 'PR_RECEIVED'},
          {'id': 'r2', 'status': 'SUCCEEDED', 'attempts': 1, 'max_attempts': 3, 'created_at': '2026-11-28T01:00:00Z', 'rule_name': 'Báo PR', 'rule_version': 1, 'event': 'PR_RECEIVED'},
        ],
        'stats': {'FAILED': 1, 'SUCCEEDED': 1},
        'pending_events': 0,
      },
      'POST /config/automation/runs/r1/retry': (_, _) => {'id': 'r1', 'status': 'RETRY'},
    });
    await pump(tester, stateFor(f, ['config.read', 'config.approve']), const AutomationRunsTab());
    expect(find.byKey(const Key('run-retry-r2')), findsNothing);
    await tester.tap(find.byKey(const Key('run-retry-r1')));
    await tester.pumpAndSettle();
    expect(f.where('POST', '/config/automation/runs/r1/retry'), hasLength(1));
  });

  testWidgets('Formula tester: sends expression and context, shows value', (tester) async {
    final f = Fake({
      'GET /config/catalog': (_, _) => {'functions': ['ROUND', 'IF']},
      'POST /config/expressions/evaluate': (b, _) => {'ok': true, 'refs': ['qty', 'unit_price'], 'value': '412500'},
    });
    await pump(tester, stateFor(f, ['config.read']), const FormulaTesterTab());
    await tester.tap(find.byKey(const Key('formula-run')));
    await tester.pumpAndSettle();
    final body = f.where('POST', '/config/expressions/evaluate').single.$3!;
    expect(body['context'], {'qty': 3, 'unit_price': 125000});
    expect(find.byKey(const Key('formula-value')), findsOneWidget);
    expect(find.text('ROUND'), findsOneWidget);
  });
}
