import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/widgets/custom_fields_panel.dart';
import 'package:vietbank_procurement_360/widgets/field_set_editor.dart';

/// Lỗi API giả lập.
class Err {
  const Err(this.status, this.code, [this.details]);
  final int status;
  final String code;
  final Object? details;
}

class Fake {
  Fake(this.routes);
  final Map<String, Object? Function(Map<String, dynamic>? body)> routes;
  final List<(String, String, Map<String, dynamic>?)> calls = [];

  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    final body = req.body.isEmpty ? null : (jsonDecode(req.body) as Map).cast<String, dynamic>();
    calls.add((req.method, path, body));
    final h = routes['${req.method} $path'];
    final r = h == null ? const Err(404, 'NOT_FOUND') : h(body);
    if (r is Err) return http.Response.bytes(utf8.encode(jsonEncode({'error': {'code': r.code, 'message': r.code, 'details': r.details}})), r.status, headers: {'content-type': 'application/json; charset=utf-8'});
    return http.Response.bytes(utf8.encode(jsonEncode(r)), 200, headers: {'content-type': 'application/json; charset=utf-8'});
  });

  Iterable<(String, String, Map<String, dynamic>?)> where(String m, String p) => calls.where((c) => c.$1 == m && c.$2 == p);
}

AppState stateFor(Fake f) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': 'u1', 'username': 'x', 'fullName': 'Tester', 'roles': ['BUYER'], 'permissions': {'pr.read': 'all', 'pr.update': 'all'}});
  return s;
}

Future<void> pump(WidgetTester tester, AppState s, Widget w) async {
  tester.view.physicalSize = const Size(1400, 1400);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(ChangeNotifierProvider.value(value: s, child: MaterialApp(home: Scaffold(body: SingleChildScrollView(child: w)))));
  await tester.pumpAndSettle();
}

const path = '/config/custom-data/pr/p1';

Map<String, dynamic> data({bool editable = true, Map<String, dynamic>? values, int version = 3}) => {
  'entity': 'pr', 'id': 'p1', 'version': version,
  'fields': [
    {'key': 'cost_center', 'label_vi': 'Trung tâm chi phí', 'type': 'TEXT', 'editable': editable, 'order': 10},
    {'key': 'channel', 'label_vi': 'Hình thức', 'type': 'DROPDOWN', 'editable': editable, 'order': 20, 'options': [{'value': 'NEW', 'label_vi': 'Mua mới'}, {'value': 'URGENT', 'label_vi': 'Khẩn cấp'}]},
    {'key': 'unit_price', 'label_vi': 'Đơn giá', 'type': 'CURRENCY', 'editable': editable, 'order': 30},
    {'key': 'total', 'label_vi': 'Thành tiền', 'type': 'FORMULA', 'formula': 'unit_price * 2', 'editable': editable, 'order': 40},
    {'key': 'urgent_reason', 'label_vi': 'Lý do khẩn cấp', 'type': 'LONG_TEXT', 'visible_if': 'channel = "URGENT"', 'editable': editable, 'order': 50},
  ],
  'data': values ?? {'cost_center': 'CC-01', 'channel': 'NEW', 'unit_price': '1500000', 'total': '3000000', 'urgent_reason': null},
};

void main() {
  testWidgets('Panel is hidden when the entity has no active field set', (tester) async {
    final f = Fake({'GET $path': (_) => {'entity': 'pr', 'id': 'p1', 'version': 0, 'fields': [], 'data': {}}});
    await pump(tester, stateFor(f), const CustomFieldsPanel(entity: 'pr', entityId: 'p1'));
    expect(find.text('Thông tin bổ sung'), findsNothing);
  });

  testWidgets('Panel is hidden when the record is out of scope (404)', (tester) async {
    final f = Fake({});
    await pump(tester, stateFor(f), const CustomFieldsPanel(entity: 'pr', entityId: 'p1'));
    expect(find.text('Thông tin bổ sung'), findsNothing);
  });

  testWidgets('Panel shows formatted values, option labels, computed value; hides empty conditional field', (tester) async {
    final f = Fake({'GET $path': (_) => data()});
    await pump(tester, stateFor(f), const CustomFieldsPanel(entity: 'pr', entityId: 'p1'));
    expect(find.text('Thông tin bổ sung'), findsOneWidget);
    expect(find.text('CC-01'), findsOneWidget);
    expect(find.text('Mua mới'), findsOneWidget);
    expect(find.textContaining('1.500.000'), findsOneWidget);
    expect(find.textContaining('3.000.000'), findsOneWidget);
    expect(find.text('Lý do khẩn cấp'), findsNothing);
    expect(find.byKey(const Key('cf-edit')), findsOneWidget);
  });

  testWidgets('No edit button when no field is editable', (tester) async {
    final f = Fake({'GET $path': (_) => data(editable: false)});
    await pump(tester, stateFor(f), const CustomFieldsPanel(entity: 'pr', entityId: 'p1'));
    expect(find.byKey(const Key('cf-edit')), findsNothing);
  });

  testWidgets('Edit sends only changed editable fields with version; computed field is never sent', (tester) async {
    final f = Fake({'GET $path': (_) => data(), 'PUT $path': (_) => {'version': 4, 'data': {}, 'changed': ['cost_center', 'channel']}});
    await pump(tester, stateFor(f), const CustomFieldsPanel(entity: 'pr', entityId: 'p1'));
    await tester.tap(find.byKey(const Key('cf-edit')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cf-input-cost_center')), 'CC-99');
    await tester.tap(find.byKey(const Key('cf-input-channel')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Khẩn cấp').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cf-input-urgent_reason')), 'Máy chủ hỏng');
    await tester.tap(find.byKey(const Key('cf-save')));
    await tester.pumpAndSettle();
    final body = f.where('PUT', path).single.$3!;
    expect(body['version'], 3);
    expect(body['data'], {'cost_center': 'CC-99', 'channel': 'URGENT', 'urgent_reason': 'Máy chủ hỏng'});
    expect(f.where('GET', path), hasLength(2));
  });

  testWidgets('Invalid number blocks save; no change sends nothing', (tester) async {
    final f = Fake({'GET $path': (_) => data(), 'PUT $path': (_) => {'version': 4}});
    await pump(tester, stateFor(f), const CustomFieldsPanel(entity: 'pr', entityId: 'p1'));
    await tester.tap(find.byKey(const Key('cf-edit')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cf-input-unit_price')), '12abc');
    await tester.tap(find.byKey(const Key('cf-save')));
    await tester.pumpAndSettle();
    expect(find.text('Giá trị không hợp lệ'), findsOneWidget);
    await tester.enterText(find.byKey(const Key('cf-input-unit_price')), '1500000');
    await tester.tap(find.byKey(const Key('cf-save')));
    await tester.pumpAndSettle();
    expect(f.where('PUT', path), isEmpty);
  });

  testWidgets('Version conflict reloads the data', (tester) async {
    final f = Fake({'GET $path': (_) => data(), 'PUT $path': (_) => const Err(409, 'VERSION_CONFLICT')});
    await pump(tester, stateFor(f), const CustomFieldsPanel(entity: 'pr', entityId: 'p1'));
    await tester.tap(find.byKey(const Key('cf-edit')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cf-input-cost_center')), 'CC-02');
    await tester.tap(find.byKey(const Key('cf-save')));
    await tester.pumpAndSettle();
    expect(find.textContaining('người khác cập nhật'), findsOneWidget);
    expect(f.where('GET', path), hasLength(2));
  });

  testWidgets('Server validation errors are shown with field labels', (tester) async {
    final f = Fake({
      'GET $path': (_) => data(),
      'PUT $path': (_) => const Err(422, 'CUSTOM_DATA_INVALID', [{'field': 'urgent_reason', 'message': 'Bắt buộc nhập'}]),
    });
    await pump(tester, stateFor(f), const CustomFieldsPanel(entity: 'pr', entityId: 'p1'));
    await tester.tap(find.byKey(const Key('cf-edit')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('cf-input-cost_center')), 'CC-03');
    await tester.tap(find.byKey(const Key('cf-save')));
    await tester.pumpAndSettle();
    // Lỗi hiển thị ngay trong hộp thoại, dữ liệu vừa nhập được giữ nguyên để sửa tiếp.
    expect(find.textContaining('Lý do khẩn cấp: Bắt buộc nhập'), findsOneWidget);
    expect(find.byKey(const Key('cf-save')), findsOneWidget);
    expect(find.widgetWithText(TextFormField, 'CC-03'), findsOneWidget);
  });

  group('Field set editor', () {
    Future<Map<String, dynamic>?> open(WidgetTester tester, Map<String, dynamic> payload, Future<void> Function() act) async {
      Map<String, dynamic>? result;
      final f = Fake({});
      await pump(tester, stateFor(f), Builder(builder: (ctx) => TextButton(onPressed: () async => result = await editFieldSet(ctx, payload), child: const Text('open'))));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      await act();
      return result;
    }

    final base = {
      'entity': 'pr',
      'fields': [
        {'key': 'cost_center', 'label_vi': 'Trung tâm chi phí', 'type': 'TEXT', 'view_permission': 'pr.read', 'validation': {'max_length': 20}},
      ],
    };

    testWidgets('adds a dropdown field, keeps advanced props of existing fields, sets order', (tester) async {
      final r = await open(tester, base, () async {
        await tester.tap(find.byKey(const Key('fse-add')));
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('fse-key-1')), 'channel');
        await tester.enterText(find.byKey(const Key('fse-label-1')), 'Hình thức');
        await tester.tap(find.byKey(const Key('fse-type-1')));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Danh sách chọn').last);
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('fse-options-1')), 'NEW=Mua mới\nURGENT=Khẩn cấp');
        await tester.tap(find.byKey(const Key('fse-required-1')));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('fse-save')));
        await tester.pumpAndSettle();
      });
      final fields = (r!['fields'] as List).cast<Map<String, dynamic>>();
      expect(r['entity'], 'pr');
      expect(fields[0]['view_permission'], 'pr.read');
      expect(fields[0]['validation'], {'max_length': 20});
      expect(fields[0]['order'], 10);
      expect(fields[1]['key'], 'channel');
      expect(fields[1]['type'], 'DROPDOWN');
      expect(fields[1]['required'], true);
      expect(fields[1]['order'], 20);
      expect(fields[1]['options'], [{'value': 'NEW', 'label_vi': 'Mua mới'}, {'value': 'URGENT', 'label_vi': 'Khẩn cấp'}]);
    });

    testWidgets('duplicate or invalid keys block save', (tester) async {
      final r = await open(tester, base, () async {
        await tester.tap(find.byKey(const Key('fse-add')));
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('fse-key-1')), 'cost_center');
        await tester.enterText(find.byKey(const Key('fse-label-1')), 'Trùng');
        await tester.tap(find.byKey(const Key('fse-save')));
        await tester.pumpAndSettle();
        expect(find.text('Mã trường bị trùng'), findsWidgets);
        await tester.enterText(find.byKey(const Key('fse-key-1')), 'Bad Key');
        await tester.tap(find.byKey(const Key('fse-save')));
        await tester.pumpAndSettle();
        expect(find.textContaining('Chữ thường, số'), findsOneWidget);
      });
      expect(r, isNull);
    });

    testWidgets('formula type requires a formula; removing a field works', (tester) async {
      final r = await open(tester, base, () async {
        await tester.tap(find.byKey(const Key('fse-add')));
        await tester.pumpAndSettle();
        await tester.enterText(find.byKey(const Key('fse-key-1')), 'total');
        await tester.enterText(find.byKey(const Key('fse-label-1')), 'Thành tiền');
        await tester.tap(find.byKey(const Key('fse-type-1')));
        await tester.pumpAndSettle();
        await tester.tap(find.text('Công thức').last);
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('fse-save')));
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('fse-formula-1')), findsOneWidget);
        await tester.enterText(find.byKey(const Key('fse-formula-1')), 'ROUND(qty * 2, 0)');
        await tester.tap(find.byKey(const Key('fse-remove-0')));
        await tester.pumpAndSettle();
        await tester.tap(find.byKey(const Key('fse-save')));
        await tester.pumpAndSettle();
      });
      final fields = (r!['fields'] as List).cast<Map<String, dynamic>>();
      expect(fields, hasLength(1));
      expect(fields[0]['key'], 'total');
      expect(fields[0]['formula'], 'ROUND(qty * 2, 0)');
      expect(fields[0].containsKey('required'), isFalse);
    });
  });
}
