import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:vietbank_procurement_360/ai/copilot_controller.dart';
import 'package:vietbank_procurement_360/ai/copilot_panel.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/core/i18n.dart';
import 'package:vietbank_procurement_360/core/i18n_ai.dart';
import 'package:vietbank_procurement_360/screens/ai_admin_screen.dart';

typedef Handler = Object? Function(Map<String, dynamic>? body, Map<String, String> query);

/// Backend giả lập cho module AI (chỉ kiểm thử giao diện; logic AI thật được kiểm thử ở backend).
class Fake {
  Fake(this.routes);
  final Map<String, Handler> routes;
  final List<(String, String, Map<String, dynamic>?)> calls = [];

  MockClient get client => MockClient((req) async {
    final path = req.url.path.replaceFirst('/api/v1', '');
    final body = req.body.isEmpty ? null : (jsonDecode(req.body) as Map).cast<String, dynamic>();
    calls.add((req.method, path, body));
    final h = routes['${req.method} $path'];
    if (h == null) return http.Response(jsonEncode({'error': {'code': 'NOT_FOUND', 'message': 'nf $path'}}), 404);
    final out = h(body, req.url.queryParameters);
    if (out is http.Response) return out;
    return http.Response.bytes(utf8.encode(jsonEncode(out)), 200, headers: {'content-type': 'application/json; charset=utf-8'});
  });
}

AppState stateFor(Fake f, List<String> perms) {
  final s = AppState(ApiClient(client: f.client, baseUrl: 'http://test/api/v1'));
  s.user = CurrentUser({'id': 'u1', 'username': 'x', 'fullName': 'Tester', 'roles': ['MANAGER'], 'permissions': {for (final p in perms) p: 'all'}});
  return s;
}

Future<CopilotController> pumpShell(WidgetTester tester, AppState s, {String location = '/prs', bool withSpacer = false}) async {
  tester.view.physicalSize = const Size(1440, 1000);
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  final ctl = CopilotController(s.api);
  await tester.pumpWidget(MultiProvider(
    providers: [ChangeNotifierProvider.value(value: s), ChangeNotifierProvider.value(value: ctl)],
    child: MaterialApp(
      home: Scaffold(
        body: Row(children: [
          Expanded(child: withSpacer ? const Column(children: [Expanded(child: Text('core-screen')), CopilotFabSpacer()]) : const Text('core-screen')),
          CopilotSidePanel(location: location),
        ]),
        floatingActionButton: CopilotFab(location: location),
      ),
    ),
  ));
  await tester.pumpAndSettle();
  return ctl;
}

Map<String, dynamic> status({bool available = true, String mode = 'RETRIEVAL_ONLY'}) => {
  'available': available, 'reason': available ? null : 'AI_DISABLED', 'mode': available ? mode : 'NONE',
  'features': available ? ['USER_GUIDE', 'DATA_QUERY'] : [], 'suggestions': available ? ['Cách tạo PR?'] : [], 'max_input_chars': 4000,
};

void main() {
  test('AI strings have the same keys in Vietnamese and English, and every static key used in AI code exists', () {
    expect(aiStrings['vi']!.keys.toSet(), aiStrings['en']!.keys.toSet());
    final files = [...Directory('lib/ai').listSync().whereType<File>(), File('lib/screens/ai_admin_screen.dart')];
    final re = RegExp(r"tr\('([A-Za-z0-9_.]+)'");
    final missing = <String>[];
    for (final f in files) {
      for (final m in re.allMatches(f.readAsStringSync())) {
        final k = m.group(1)!;
        if (k.endsWith('.')) continue; // khoá ghép động, ví dụ 'ai.class.$c'
        for (final l in ['vi', 'en']) {
          if (trLang(l, k) == k) missing.add('$l:$k');
        }
      }
    }
    expect(missing, isEmpty);
    expect(trLang('en', 'err.AI_DISABLED'), contains('core system'));
  });

  test('copilotContextOf maps routes to modules and PR detail to an entity', () {
    expect(copilotContextOf('/dashboard').module, 'dashboard');
    expect(copilotContextOf('/analytics/reports').module, 'analytics');
    expect(copilotContextOf('/something-else').module, 'general');
    final pr = copilotContextOf('/prs/0d6e8a3c-1111-4222-8333-444455556666');
    expect(pr.module, 'pr');
    expect(pr.entityType, 'pr');
    expect(pr.entityId, '0d6e8a3c-1111-4222-8333-444455556666');
    expect(copilotContextOf('/prs/new').entityId, isNull);
  });

  testWidgets('Copilot button stays hidden when AI is disabled or the AI API fails; core screen unaffected', (tester) async {
    final off = Fake({'GET /ai/status': (_, _) => status(available: false)});
    await pumpShell(tester, stateFor(off, ['ai.use']));
    expect(find.byKey(const Key('copilot-fab')), findsNothing);
    expect(find.text('core-screen'), findsOneWidget);

    final broken = Fake({'GET /ai/status': (_, _) => http.Response('boom', 500)});
    await pumpShell(tester, stateFor(broken, ['ai.use']));
    expect(find.byKey(const Key('copilot-fab')), findsNothing);
    expect(find.text('core-screen'), findsOneWidget);
  });

  testWidgets('Content reserves space above the footer while the Copilot button shows, so it never covers a form Save button (MN-8)', (tester) async {
    double spacer() => tester.getSize(find.byKey(const Key('copilot-fab-spacer'))).height;
    final off = Fake({'GET /ai/status': (_, _) => status(available: false)});
    await pumpShell(tester, stateFor(off, ['ai.use']), withSpacer: true);
    expect(spacer(), 0);

    final on = Fake({'GET /ai/status': (_, _) => status()});
    await pumpShell(tester, stateFor(on, ['ai.use']), withSpacer: true);
    expect(find.byKey(const Key('copilot-fab')), findsOneWidget);
    expect(spacer(), 72);
    final fabTop = tester.getTopLeft(find.byKey(const Key('copilot-fab'))).dy;
    final contentBottom = tester.getBottomLeft(find.byKey(const Key('copilot-fab-spacer'))).dy - 72;
    expect(contentBottom, lessThanOrEqualTo(fabTop), reason: 'vùng nội dung kết thúc phía trên nút Copilot');

    await tester.tap(find.byKey(const Key('copilot-fab')));
    await tester.pumpAndSettle();
    expect(spacer(), 0, reason: 'khung Copilot mở thì nút ẩn, không cần chừa chỗ');
  });

  testWidgets('Copilot sends screen context and renders answer, citations and a withheld data card', (tester) async {
    final f = Fake({
      'GET /ai/status': (_, q) => status(),
      'POST /ai/chat': (b, _) => {
        'conversation_id': '11111111-2222-4333-8444-555555555555',
        'request_id': 'r1',
        'mode': 'RETRIEVAL_ONLY',
        'status': 'OK',
        'message': {
          'id': '99999999-2222-4333-8444-555555555555',
          'role': 'assistant',
          'content': 'Theo **Knowledge Base**: tạo PR tại màn hình Yêu cầu mua sắm.',
          'citations': [{'n': 1, 'type': 'kb', 'ref': 'guide.pr.create', 'title': 'Tạo PR', 'version_no': 1, 'effective_from': '2026-11-28'}],
          'cards': [{
            'type': 'table', 'title': 'Giá trị PR theo trạng thái', 'source': 'pr.amount_by_status', 'as_of': '2026-11-28T05:00:00Z', 'scope': 'Toàn hàng',
            'withheld_from_ai': true,
            'columns': [{'key': 'status', 'label': 'Trạng thái'}, {'key': 'amount', 'label': 'Giá trị', 'unit': 'VND', 'masked': true}],
            'rows': [{'status': 'SUBMITTED', 'amount': null}],
          }],
          'links': [],
        },
      },
      'POST /ai/messages/99999999-2222-4333-8444-555555555555/feedback': (_, _) => {'ok': true},
    });
    final s = stateFor(f, ['ai.use', 'pr.read']);
    await pumpShell(tester, s, location: '/prs/0d6e8a3c-1111-4222-8333-444455556666');
    expect(find.byKey(const Key('copilot-fab')), findsOneWidget);
    await tester.tap(find.byKey(const Key('copilot-fab')));
    await tester.pumpAndSettle();
    expect(find.text(trLang('vi', 'ai.retrieval_notice')), findsOneWidget);
    expect(find.text('Cách tạo PR?'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('copilot-input')), 'Tạo PR thế nào?');
    await tester.tap(find.byKey(const Key('copilot-send')));
    await tester.pumpAndSettle();

    final sent = f.calls.where((c) => c.$1 == 'POST' && c.$2 == '/ai/chat').single.$3!;
    expect(sent['message'], 'Tạo PR thế nào?');
    expect(sent['context'], {'module': 'pr', 'route': '/prs/0d6e8a3c-1111-4222-8333-444455556666', 'entity_type': 'pr', 'entity_id': '0d6e8a3c-1111-4222-8333-444455556666'});
    expect(find.text('Tạo PR thế nào?'), findsOneWidget);
    expect(find.textContaining('tạo PR tại màn hình', findRichText: true), findsOneWidget);
    expect(find.textContaining('[1] Tạo PR'), findsOneWidget);
    expect(find.text('•••'), findsOneWidget); // giá trị bị che theo quyền
    expect(find.textContaining(trLang('vi', 'ai.withheld')), findsOneWidget);

    await tester.tap(find.byTooltip(trLang('vi', 'ai.helpful')));
    await tester.pumpAndSettle();
    expect(f.calls.where((c) => c.$2.endsWith('/feedback')).single.$3, {'value': 1});

    await tester.tap(find.byKey(const Key('copilot-close')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('copilot-fab')), findsOneWidget);
  });

  testWidgets('Copilot shows the server error instead of an invented answer when chat fails', (tester) async {
    final f = Fake({
      'GET /ai/status': (_, _) => status(),
      'POST /ai/chat': (_, _) => http.Response(jsonEncode({'error': {'code': 'AI_QUOTA_EXCEEDED', 'message': 'quota'}}), 429),
    });
    await pumpShell(tester, stateFor(f, ['ai.use']));
    await tester.tap(find.byKey(const Key('copilot-fab')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('copilot-input')), 'Xin chào');
    await tester.tap(find.byKey(const Key('copilot-send')));
    await tester.pumpAndSettle();
    expect(find.text(trLang('vi', 'err.AI_QUOTA_EXCEEDED')), findsOneWidget);
  });

  testWidgets('AI admin console: tabs follow permissions, enabling AI sends the settings version', (tester) async {
    var enabled = false;
    final f = Fake({
      'GET /ai/admin/settings': (_, _) => {
        'settings': {
          'enabled': enabled, 'active_provider_id': null, 'fallback_provider_id': null,
          'features': {'USER_GUIDE': true, 'DATA_QUERY': false, 'REPORT_BUILDER': false},
          'allowed_modules': [], 'allowed_roles': [], 'retention_days': 180, 'version': 7,
          'quotas': {'user_daily_requests': 100, 'user_per_minute': 10, 'user_daily_tokens': 200000, 'max_input_chars': 4000, 'history_messages': 10, 'max_tool_rounds': 4, 'budget_currency': 'USD', 'daily_budget': null, 'monthly_budget': null, 'budget_alert_pct': 80},
        },
        'features': [
          {'code': 'USER_GUIDE', 'phase': 1, 'implemented': true, 'vi': 'Hướng dẫn sử dụng', 'en': 'User guide'},
          {'code': 'REPORT_BUILDER', 'phase': 2, 'implemented': false, 'vi': 'AI tạo báo cáo', 'en': 'Report builder'},
        ],
        'modules': ['general', 'pr'], 'data_classes': ['PUBLIC'], 'provider_kinds': ['azure_openai'],
        'tools': [{'name': 'search_knowledge_base', 'feature': 'USER_GUIDE', 'level': 1, 'description': 'Search KB'}],
        'action_levels': [{'level': 1, 'code': 'READ_ONLY', 'implemented': true}, {'level': 2, 'code': 'DRAFT', 'implemented': false}],
      },
      'GET /ai/admin/providers': (_, _) => {'items': []},
      'PUT /ai/admin/settings': (b, _) {
        enabled = b!['enabled'] == true;
        return {'ok': true};
      },
      'GET /ai/status': (_, _) => status(),
    });
    final s = stateFor(f, ['ai.admin']);
    tester.view.physicalSize = const Size(1440, 1400);
    tester.view.devicePixelRatio = 1.0;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MultiProvider(
      providers: [ChangeNotifierProvider.value(value: s), ChangeNotifierProvider.value(value: CopilotController(s.api))],
      child: const MaterialApp(home: Scaffold(body: AiAdminScreen())),
    ));
    await tester.pumpAndSettle();
    expect(find.text(trLang('vi', 'ai.admin.tab.settings')), findsOneWidget);
    expect(find.text(trLang('vi', 'ai.admin.tab.prompts')), findsOneWidget);
    expect(find.text(trLang('vi', 'ai.admin.tab.kb')), findsNothing); // không có ai.kb_manage
    expect(find.text(trLang('vi', 'ai.admin.tab.monitor')), findsNothing); // không có ai.monitor
    expect(find.text(trLang('vi', 'ai.admin.no_provider')), findsOneWidget);
    // Tính năng chưa phát triển: công tắc bị khoá.
    final rb = tester.widget<SwitchListTile>(find.ancestor(of: find.text('AI tạo báo cáo'), matching: find.byType(SwitchListTile)));
    expect(rb.onChanged, isNull);

    await tester.tap(find.byKey(const Key('ai-enabled')));
    await tester.pumpAndSettle();
    final put = f.calls.where((c) => c.$1 == 'PUT').single.$3!;
    expect(put, {'version': 7, 'enabled': true});
    expect(enabled, isTrue);
  });

  testWidgets('AI evaluation tab: shows real run metrics, skipped data questions, and only admins can start a run', (tester) async {
    final run = {
      'id': 'r1', 'status': 'DONE', 'mode': 'RETRIEVAL_ONLY', 'provider_code': null, 'model': null, 'started_at': '2026-11-28T10:00:00Z', 'started_by_name': 'Admin',
      'total': 3, 'evaluated': 2, 'skipped': 1, 'passed': 1, 'source_hit_rate': 0.5, 'keyword_recall': 1.0, 'forbidden_violations': 0,
    };
    var posted = 0;
    Fake fake() => Fake({
      'GET /ai/admin/settings': (_, _) => {'settings': {'enabled': true, 'features': {}, 'allowed_modules': [], 'allowed_roles': [], 'quotas': {}, 'version': 1}, 'features': [], 'modules': [], 'data_classes': [], 'provider_kinds': [], 'tools': [], 'action_levels': []},
      'GET /ai/admin/providers': (_, _) => {'items': []},
      'GET /ai/admin/eval/cases': (_, _) => {'items': [
        {'id': 'c1', 'code': 'starter.pr.create', 'category': 'USER_GUIDE', 'lang': 'vi', 'question': 'Hướng dẫn tạo PR mới', 'expected_sources': ['guide.pr.create'], 'expected_keywords': ['PR'], 'forbidden_terms': [], 'origin': 'STARTER', 'active': true, 'version': 1},
        {'id': 'c2', 'code': 'starter.data.overdue', 'category': 'DATA_QUERY', 'lang': 'vi', 'question': 'Có bao nhiêu PR quá hạn?', 'expected_sources': [], 'expected_keywords': ['PR'], 'forbidden_terms': [], 'origin': 'STARTER', 'active': true, 'version': 1},
      ]},
      'GET /ai/admin/eval/runs': (_, _) => {'items': [run]},
      'POST /ai/admin/eval/runs': (_, _) {
        posted++;
        return {'id': 'r2', 'status': 'RUNNING', 'total': 2};
      },
      'GET /ai/admin/eval/runs/r1': (_, _) => {...run, 'answers_visible': false, 'results': [
        {'case_code': 'starter.data.overdue', 'status': 'SKIPPED', 'skip_reason': 'NEEDS_LLM', 'passed': false, 'source_hit': null, 'keyword_ratio': null, 'cited_sources': [], 'missing_keywords': [], 'forbidden_found': [], 'security_flags': [], 'answer_excerpt': null},
        {'case_code': 'starter.pr.create', 'status': 'EVALUATED', 'passed': true, 'source_hit': true, 'keyword_ratio': 1.0, 'cited_sources': ['guide.pr.create'], 'missing_keywords': [], 'forbidden_found': [], 'security_flags': [], 'answer_excerpt': null},
      ]},
      'GET /ai/status': (_, _) => status(),
    });
    Future<Fake> pump(List<String> perms) async {
      final f = fake();
      final s = stateFor(f, perms);
      tester.view.physicalSize = const Size(1440, 1400);
      tester.view.devicePixelRatio = 1.0;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(MultiProvider(
        providers: [ChangeNotifierProvider.value(value: s), ChangeNotifierProvider.value(value: CopilotController(s.api))],
        child: MaterialApp(key: UniqueKey(), home: const Scaffold(body: AiAdminScreen())),
      ));
      await tester.pumpAndSettle();
      await tester.tap(find.text(trLang('vi', 'ai.admin.tab.eval')));
      await tester.pumpAndSettle();
      return f;
    }

    // Người giám sát: xem được kết quả, không có nút chạy / sửa
    await pump(['ai.monitor']);
    expect(find.textContaining('Đạt: 1/2'), findsOneWidget);
    expect(find.textContaining('Bỏ qua: 1'), findsOneWidget);
    expect(find.textContaining('Đúng nguồn: 50%'), findsOneWidget);
    expect(find.byKey(const Key('ai-eval-run')), findsNothing);
    expect(find.text(trLang('vi', 'ai.eval.starter')), findsNWidgets(2));
    await tester.tap(find.byKey(const Key('eval-run-r1')));
    await tester.pumpAndSettle();
    expect(find.text(trLang('vi', 'ai.eval.answers_hidden')), findsOneWidget);
    expect(find.text(trLang('vi', 'ai.eval.skip.NEEDS_LLM')), findsOneWidget);
    await tester.tap(find.text(trLang('vi', 'common.close')));
    await tester.pumpAndSettle();

    // Quản trị AI: chạy đánh giá gửi POST
    await pump(['ai.admin']);
    expect(find.text('Chạy đánh giá (2 câu)'), findsOneWidget);
    await tester.tap(find.byKey(const Key('ai-eval-run')));
    await tester.pumpAndSettle();
    expect(posted, 1);
  });

  testWidgets('Copilot action proposal: nothing happens until the user confirms; expired proposals show the server error', (tester) async {
    final f = Fake({
      'GET /ai/status': (_, _) => status(mode: 'LLM'),
      'POST /ai/chat': (b, _) => {
        'conversation_id': '11111111-2222-4333-8444-555555555555', 'request_id': 'r1', 'mode': 'LLM', 'status': 'OK',
        'message': {
          'id': '99999999-2222-4333-8444-555555555555', 'role': 'assistant', 'content': 'Tôi đã chuẩn bị đề xuất, vui lòng xác nhận.', 'citations': [], 'links': [],
          'cards': [
            {'type': 'action', 'proposal_id': 'p1', 'level': 2, 'action_code': 'DRAFT_PR', 'title': 'Mua 5 màn hình', 'status': 'PROPOSED', 'expires_at': '2026-11-29T10:00:00Z',
              'payload': {'title': 'Mua 5 màn hình', 'pr_type': 'it', 'expense_type': 'OPEX', 'priority': 'high'}},
            {'type': 'action', 'proposal_id': 'p2', 'level': 3, 'action_code': 'CREATE_TASK', 'title': 'Theo dõi báo giá', 'status': 'PROPOSED', 'expires_at': '2026-11-29T10:00:00Z',
              'payload': {'title': 'Theo dõi báo giá', 'priority': 'normal'}},
          ],
        },
      },
      'POST /ai/actions/p1/confirm': (_, _) => {'id': 'p1', 'status': 'CONFIRMED', 'result_entity_type': 'pr', 'result_entity_id': 'e1', 'result_code': 'PR-2026-0099', 'route': '/prs/e1'},
      'POST /ai/actions/p2/confirm': (_, _) => http.Response(jsonEncode({'error': {'code': 'ACTION_EXPIRED', 'message': 'expired'}}), 422),
    });
    await pumpShell(tester, stateFor(f, ['ai.use', 'pr.create']));
    await tester.tap(find.byKey(const Key('copilot-fab')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('copilot-input')), 'Tạo PR mua 5 màn hình');
    await tester.tap(find.byKey(const Key('copilot-send')));
    await tester.pumpAndSettle();
    expect(find.text(trLang('vi', 'ai.action.code.DRAFT_PR')), findsOneWidget);
    expect(find.textContaining('Loại: it'), findsOneWidget);
    expect(find.text(trLang('vi', 'ai.action.confirm_hint')), findsNWidgets(2));
    expect(f.calls.where((c) => c.$2.startsWith('/ai/actions')), isEmpty); // chưa gọi gì khi chưa xác nhận

    await tester.tap(find.descendant(of: find.byKey(const Key('ai-action-p1')), matching: find.byKey(const Key('ai-action-confirm'))));
    await tester.pumpAndSettle();
    expect(f.calls.where((c) => c.$2 == '/ai/actions/p1/confirm'), hasLength(1));
    expect(find.text(trLang('vi', 'ai.action.done')), findsOneWidget);
    expect(find.text('${trLang('vi', 'ai.action.status.CONFIRMED')}: PR-2026-0099'), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('ai-action-p1')), matching: find.byKey(const Key('ai-action-confirm'))), findsNothing);

    await tester.tap(find.descendant(of: find.byKey(const Key('ai-action-p2')), matching: find.byKey(const Key('ai-action-confirm'))));
    await tester.pumpAndSettle();
    // Lỗi máy chủ phản ánh lên thẻ (thông báo snackbar xếp hàng sau thông báo trước)
    expect(find.text(trLang('vi', 'ai.action.status.EXPIRED')), findsOneWidget);
    expect(find.descendant(of: find.byKey(const Key('ai-action-p2')), matching: find.byKey(const Key('ai-action-confirm'))), findsNothing);
  });
}

