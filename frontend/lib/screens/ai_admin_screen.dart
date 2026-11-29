import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../ai/copilot_controller.dart';
import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

List<Map<String, dynamic>> _rows(Object? v) => ((v as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();

/// Ánh xạ trạng thái AI sang màu chip dùng chung.
String _tagStatus(String? s) => switch (s) {
  'APPROVED' || 'PUBLISHED' || 'ACTIVE' => 'APPROVED',
  'PENDING_APPROVAL' => 'SUBMITTED',
  'REJECTED' => 'REJECTED',
  'DISABLED' || 'RETIRED' => 'CANCELLED',
  _ => 'DRAFT',
};

/// AI Admin Console: cấu hình, provider (Maker-Checker), Knowledge Base, giám sát, mẫu prompt.
/// Mỗi tab chỉ hiện khi người dùng có quyền tương ứng; máy chủ vẫn kiểm tra lại quyền ở mọi API.
class AiAdminScreen extends StatelessWidget {
  const AiAdminScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final u = context.watch<AppState>().user!;
    final admin = u.can('ai.admin');
    final monitor = u.can('ai.monitor');
    final tabs = <(String, Widget)>[
      if (admin || monitor) (context.tr('ai.admin.tab.settings'), _SettingsTab(readOnly: !admin)),
      if (admin || monitor || u.can('master.approve_config')) (context.tr('ai.admin.tab.providers'), _ProvidersTab(admin: admin, approver: u.can('master.approve_config'))),
      if (u.can('ai.kb_manage')) (context.tr('ai.admin.tab.kb'), const _KbTab()),
      if (monitor) (context.tr('ai.admin.tab.monitor'), const _MonitorTab()),
      if (admin) (context.tr('ai.admin.tab.prompts'), const _PromptsTab()),
      if (admin || monitor) (context.tr('ai.admin.tab.eval'), _EvalTab(admin: admin)),
    ];
    if (tabs.isEmpty) return Center(child: Text(context.tr('err.FORBIDDEN')));
    return DefaultTabController(
      length: tabs.length,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Text(context.tr('nav.ai_admin'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
          ),
          TabBar(isScrollable: true, tabAlignment: TabAlignment.start, tabs: [for (final t in tabs) Tab(text: t.$1)]),
          Expanded(child: TabBarView(children: [for (final t in tabs) t.$2])),
        ],
      ),
    );
  }
}

mixin _Loader<T extends StatefulWidget> on State<T> {
  Object? error;
  bool loaded = false;
  ApiClient get api => context.read<AppState>().api;

  Future<void> fetch();

  @override
  void initState() {
    super.initState();
    reload();
  }

  Future<void> reload() async {
    setState(() => error = null);
    try {
      await fetch();
      if (mounted) setState(() => loaded = true);
    } catch (e) {
      if (mounted) setState(() => error = e);
    }
  }

  Future<void> act(Future<void> Function() f, {String? okKey}) async {
    try {
      await f();
      if (mounted && okKey != null) showSnack(context, context.tr(okKey));
      await reload();
      // Cấu hình thay đổi: tải lại trạng thái Copilot cho chính người dùng này.
      if (mounted) {
        final s = context.read<AppState>();
        context.read<CopilotController>().refreshStatus(userId: s.user!.id, module: 'ai', lang: s.locale.languageCode, force: true);
      }
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }
}

// ---------------------------------------------------------------- Settings

class _SettingsTab extends StatefulWidget {
  const _SettingsTab({required this.readOnly});
  final bool readOnly;
  @override
  State<_SettingsTab> createState() => _SettingsTabState();
}

class _SettingsTabState extends State<_SettingsTab> with _Loader {
  Map<String, dynamic>? meta;
  Map<String, dynamic>? s;
  List<Map<String, dynamic>> providers = [];

  @override
  Future<void> fetch() async {
    final r = (await api.get('/ai/admin/settings') as Map).cast<String, dynamic>();
    final p = await api.get('/ai/admin/providers') as Map;
    meta = r;
    s = (r['settings'] as Map).cast<String, dynamic>();
    providers = _rows(p['items']);
  }

  Future<void> _put(Map<String, dynamic> patch) => act(() async {
    await api.put('/ai/admin/settings', {'version': s!['version'], ...patch});
  }, okKey: 'common.saved');

  Future<void> _editQuotas() async {
    final q = (s!['quotas'] as Map).cast<String, dynamic>();
    const intKeys = ['user_daily_requests', 'user_per_minute', 'user_daily_tokens', 'max_input_chars', 'history_messages', 'max_tool_rounds', 'budget_alert_pct'];
    final v = await showFormDialog(context, title: context.tr('ai.admin.quotas'), note: context.tr('ai.admin.quotas_note'), fields: [
      for (final k in intKeys) FieldSpec(k, context.tr('ai.q.$k'), type: FieldType.number, required: true, initial: '${q[k]}'),
      FieldSpec('budget_currency', context.tr('ai.q.budget_currency'), required: true, initial: '${q['budget_currency']}', maxLength: 3),
      FieldSpec('daily_budget', context.tr('ai.q.daily_budget'), type: FieldType.number, initial: q['daily_budget']?.toString()),
      FieldSpec('monthly_budget', context.tr('ai.q.monthly_budget'), type: FieldType.number, initial: q['monthly_budget']?.toString()),
      FieldSpec('retention_days', context.tr('ai.admin.retention'), type: FieldType.number, required: true, initial: '${s!['retention_days']}'),
    ]);
    if (v == null) return;
    await _put({
      'retention_days': int.parse(v['retention_days']!),
      'quotas': {
        for (final k in intKeys) k: int.parse(v[k]!),
        'budget_currency': v['budget_currency']!.toUpperCase(),
        'daily_budget': v['daily_budget'],
        'monthly_budget': v['monthly_budget'],
      },
    });
  }

  Future<void> _editRoles() async {
    final v = await askText(context, title: context.tr('ai.admin.roles'), label: context.tr('ai.admin.roles_hint'), initial: (s!['allowed_roles'] as List).join(', '), minLength: 0, maxLength: 800);
    if (v == null) return;
    await _put({'allowed_roles': v.split(',').map((e) => e.trim().toUpperCase()).where((e) => e.isNotEmpty).toList()});
  }

  @override
  Widget build(BuildContext context) {
    if (!loaded) return LoadingOrError(error: error, onRetry: reload);
    final ro = widget.readOnly;
    final features = _rows(meta!['features']);
    final enabledF = (s!['features'] as Map).cast<String, dynamic>();
    final modules = (meta!['modules'] as List).cast<String>();
    final allowedM = (s!['allowed_modules'] as List).cast<String>();
    final approved = providers.where((p) => p['status'] == 'APPROVED').toList();
    final q = (s!['quotas'] as Map).cast<String, dynamic>();
    final isVi = context.read<AppState>().isVi;
    DropdownMenuItem<String?> item(Map<String, dynamic> p) => DropdownMenuItem(value: p['id'] as String, child: Text('${p['name']} (${p['model']})'));
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (ro) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(context.tr('ai.admin.read_only'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant))),
        SectionCard(
          title: context.tr('ai.admin.general'),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            SwitchListTile(
              key: const Key('ai-enabled'),
              contentPadding: EdgeInsets.zero,
              title: Text(context.tr('ai.admin.enabled')),
              subtitle: Text(context.tr('ai.admin.enabled_hint')),
              value: s!['enabled'] == true,
              onChanged: ro ? null : (v) => _put({'enabled': v}),
            ),
            if (s!['enabled'] == true && !enabledF.values.any((v) => v == true))
              Text(context.tr('ai.admin.no_feature_warning'), style: TextStyle(fontSize: 13, color: Theme.of(context).colorScheme.error)),
            const SizedBox(height: 8),
            Text(context.tr(approved.isEmpty ? 'ai.admin.no_provider' : 'ai.admin.provider_hint'), style: const TextStyle(fontSize: 13)),
            const SizedBox(height: 8),
            Wrap(spacing: 16, runSpacing: 8, children: [
              for (final k in ['active_provider_id', 'fallback_provider_id'])
                SizedBox(
                  width: 320,
                  child: DropdownButtonFormField<String?>(
                    initialValue: approved.any((p) => p['id'] == s![k]) ? s![k] as String? : null,
                    decoration: InputDecoration(labelText: context.tr('ai.admin.$k')),
                    items: [DropdownMenuItem<String?>(value: null, child: Text(context.tr('ai.admin.none'))), for (final p in approved) item(p)],
                    onChanged: ro ? null : (v) => _put({k: v}),
                  ),
                ),
            ]),
          ]),
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('ai.admin.features'),
          child: Column(children: [
            for (final f in features)
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('${isVi ? f['vi'] : f['en']}'),
                subtitle: Text('${f['code']} · Phase ${f['phase']}${f['implemented'] == true ? '' : ' · ${context.tr('ai.admin.not_implemented')}'}'),
                value: enabledF[f['code']] == true,
                onChanged: ro || f['implemented'] != true ? null : (v) => _put({'features': {f['code']: v}}),
              ),
          ]),
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('ai.admin.modules'),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(context.tr('ai.admin.modules_hint'), style: const TextStyle(fontSize: 13)),
            const SizedBox(height: 8),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final m in modules)
                FilterChip(
                  label: Text(m),
                  selected: allowedM.contains(m),
                  onSelected: ro ? null : (on) => _put({'allowed_modules': on ? [...allowedM, m] : allowedM.where((x) => x != m).toList()}),
                ),
            ]),
          ]),
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('ai.admin.roles'),
          trailing: ro ? null : IconButton(tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined), onPressed: _editRoles),
          child: Text((s!['allowed_roles'] as List).isEmpty ? context.tr('ai.admin.all_roles') : (s!['allowed_roles'] as List).join(', ')),
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('ai.admin.quotas'),
          trailing: ro ? null : IconButton(key: const Key('ai-quotas-edit'), tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined), onPressed: _editQuotas),
          child: Wrap(spacing: 24, runSpacing: 6, children: [
            for (final e in q.entries) Text('${context.tr('ai.q.${e.key}')}: ${e.value ?? '—'}', style: const TextStyle(fontSize: 13)),
            Text('${context.tr('ai.admin.retention')}: ${s!['retention_days']}', style: const TextStyle(fontSize: 13)),
          ]),
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('ai.admin.actions'),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            for (final a in _rows(meta!['action_levels']))
              ListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                leading: Icon(a['implemented'] == true ? Icons.check_circle_outline : Icons.block, color: a['implemented'] == true ? Colors.green : Colors.grey),
                title: Text('Level ${a['level']} · ${context.tr('ai.level.${a['code']}')}'),
                subtitle: Text(a['implemented'] == true ? context.tr('ai.admin.level_on') : context.tr('ai.admin.not_implemented')),
              ),
            Text(context.tr('ai.admin.never_actions'), style: const TextStyle(fontSize: 12)),
          ]),
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('ai.admin.tools'),
          child: Column(children: [
            for (final t in _rows(meta!['tools']))
              ListTile(dense: true, contentPadding: EdgeInsets.zero, title: Text('${t['name']} · L${t['level']} · ${t['feature']}'), subtitle: Text('${t['description']}')),
          ]),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------- Providers

class _ProvidersTab extends StatefulWidget {
  const _ProvidersTab({required this.admin, required this.approver});
  final bool admin;
  final bool approver;
  @override
  State<_ProvidersTab> createState() => _ProvidersTabState();
}

class _ProvidersTabState extends State<_ProvidersTab> with _Loader {
  List<Map<String, dynamic>> items = [];
  static const _kinds = ['openai_compatible', 'azure_openai', 'anthropic', 'gemini', 'bedrock', 'vertex_ai'];
  static const _hosting = ['external', 'private_cloud', 'on_premise'];
  static const _classes = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'];

  @override
  Future<void> fetch() async => items = _rows((await api.get('/ai/admin/providers') as Map)['items']);

  Future<void> _save(Map<String, dynamic>? p) async {
    final v = await showFormDialog(context, title: context.tr(p == null ? 'ai.prov.create' : 'ai.prov.edit'), note: context.tr('ai.prov.note'), fields: [
      if (p == null) FieldSpec('code', context.tr('ai.prov.code'), required: true, maxLength: 40, hint: 'azure-vb-prod'),
      FieldSpec('name', context.tr('ai.prov.name'), required: true, initial: p?['name'] as String?, maxLength: 200),
      FieldSpec('kind', context.tr('ai.prov.kind'), type: FieldType.select, required: true, initial: (p?['kind'] as String?) ?? 'azure_openai', options: [for (final k in _kinds) (k, context.tr('ai.kind.$k'))]),
      FieldSpec('hosting', context.tr('ai.prov.hosting'), type: FieldType.select, required: true, initial: (p?['hosting'] as String?) ?? 'external', options: [for (final h in _hosting) (h, context.tr('ai.hosting.$h'))]),
      FieldSpec('endpoint', context.tr('ai.prov.endpoint'), required: true, initial: p?['endpoint'] as String?, maxLength: 500, hint: 'https://<resource>.openai.azure.com'),
      FieldSpec('model', context.tr('ai.prov.model'), required: true, initial: p?['model'] as String?, maxLength: 200),
      FieldSpec('api_version', context.tr('ai.prov.api_version'), initial: p?['api_version'] as String?, maxLength: 40),
      FieldSpec('api_key_env', context.tr('ai.prov.api_key_env'), initial: p?['api_key_env'] as String?, maxLength: 63, hint: 'AI_AZURE_KEY'),
      FieldSpec('max_data_class', context.tr('ai.prov.max_class'), type: FieldType.select, required: true, initial: (p?['max_data_class'] as String?) ?? 'PUBLIC', options: [for (final c in _classes) (c, context.tr('ai.class.$c'))]),
      FieldSpec('no_training_confirmed', context.tr('ai.prov.no_training'), type: FieldType.select, required: true, initial: p?['no_training_confirmed'] == true ? 'true' : 'false', options: [('true', context.tr('common.yes')), ('false', context.tr('common.no'))]),
      FieldSpec('security_approval_ref', context.tr('ai.prov.approval_ref'), initial: p?['security_approval_ref'] as String?, maxLength: 200),
      FieldSpec('price_input_per_1k', context.tr('ai.prov.price_in'), type: FieldType.number, initial: p?['price_input_per_1k']?.toString()),
      FieldSpec('price_output_per_1k', context.tr('ai.prov.price_out'), type: FieldType.number, initial: p?['price_output_per_1k']?.toString()),
      FieldSpec('price_currency', context.tr('ai.prov.currency'), initial: (p?['price_currency'] as String?) ?? 'USD', maxLength: 3),
      FieldSpec('timeout_ms', context.tr('ai.prov.timeout'), type: FieldType.number, initial: '${p?['timeout_ms'] ?? 30000}'),
      FieldSpec('max_output_tokens', context.tr('ai.prov.max_tokens'), type: FieldType.number, initial: '${p?['max_output_tokens'] ?? 1024}'),
    ]);
    if (v == null) return;
    final body = <String, dynamic>{
      ...v,
      'no_training_confirmed': v['no_training_confirmed'] == 'true',
      if (v['price_currency'] != null) 'price_currency': v['price_currency']!.toUpperCase(),
      if (v['timeout_ms'] != null) 'timeout_ms': int.tryParse(v['timeout_ms']!),
      if (v['max_output_tokens'] != null) 'max_output_tokens': int.tryParse(v['max_output_tokens']!),
    };
    await act(() async {
      if (p == null) {
        await api.post('/ai/admin/providers', body);
      } else {
        await api.patch('/ai/admin/providers/${p['id']}', {...body, 'version': p['version']});
      }
    }, okKey: 'common.saved');
  }

  Future<void> _decide(Map<String, dynamic> p, String decision) async {
    final note = await askComment(context, title: context.tr(decision == 'approve' ? 'ai.prov.approve' : 'ai.prov.reject'), required: decision == 'reject');
    if (note == null) return;
    await act(() async => api.post('/ai/admin/providers/${p['id']}/decide', {'decision': decision, 'note': note, 'version': p['version']}), okKey: 'common.saved');
  }

  Future<void> _test(Map<String, dynamic> p) async {
    try {
      final r = (await api.post('/ai/admin/providers/${p['id']}/test') as Map).cast<String, dynamic>();
      if (!mounted) return;
      showSnack(context, r['ok'] == true ? context.tr('ai.prov.test_ok', {'ms': r['latency_ms']}) : context.tr('ai.prov.test_fail', {'code': r['error_code'] ?? '-'}), error: r['ok'] != true);
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!loaded) return LoadingOrError(error: error, onRetry: reload);
    final myId = context.read<AppState>().user!.id;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          if (widget.admin) FilledButton.icon(key: const Key('ai-prov-create'), onPressed: () => _save(null), icon: const Icon(Icons.add), label: Text(context.tr('ai.prov.create'))),
        ]),
        const SizedBox(height: 8),
        Text(context.tr('ai.prov.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: 12),
        if (items.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('ai.prov.empty'), textAlign: TextAlign.center)),
        for (final p in items)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Expanded(child: Text('${p['name']}', style: const TextStyle(fontWeight: FontWeight.w600))),
                  Tag(context.tr('ai.status.${p['status']}'), status: _tagStatus(p['status'] as String?)),
                ]),
                const SizedBox(height: 4),
                Text('${p['code']} · ${context.tr('ai.kind.${p['kind']}')} · ${context.tr('ai.hosting.${p['hosting']}')} · ${p['model']}', style: const TextStyle(fontSize: 13)),
                Text('${p['endpoint']}', style: const TextStyle(fontSize: 12)),
                Text(
                  '${context.tr('ai.prov.max_class')}: ${context.tr('ai.class.${p['max_data_class']}')} · '
                  '${context.tr('ai.prov.key')}: ${p['api_key_env'] ?? '—'} (${context.tr(p['api_key_present'] == true ? 'ai.prov.key_present' : 'ai.prov.key_missing')}) · '
                  '${context.tr('ai.prov.no_training')}: ${context.tr(p['no_training_confirmed'] == true ? 'common.yes' : 'common.no')} · '
                  '${context.tr('ai.prov.approval_ref')}: ${p['security_approval_ref'] ?? '—'}',
                  style: const TextStyle(fontSize: 12),
                ),
                if (p['decision_note'] != null) Text('${context.tr('ai.prov.decision_note')}: ${p['decision_note']}', style: const TextStyle(fontSize: 12)),
                const SizedBox(height: 6),
                Wrap(spacing: 6, runSpacing: 6, children: [
                  if (widget.admin) OutlinedButton(onPressed: () => _save(p), child: Text(context.tr('common.edit'))),
                  if (widget.admin && (p['status'] == 'DRAFT' || p['status'] == 'REJECTED'))
                    OutlinedButton(onPressed: () => act(() async => api.post('/ai/admin/providers/${p['id']}/submit', {'version': p['version']}), okKey: 'common.saved'), child: Text(context.tr('ai.prov.submit'))),
                  if (widget.approver && p['status'] == 'PENDING_APPROVAL' && p['submitted_by'] != myId && p['created_by'] != myId) ...[
                    FilledButton(onPressed: () => _decide(p, 'approve'), child: Text(context.tr('ai.prov.approve'))),
                    OutlinedButton(onPressed: () => _decide(p, 'reject'), child: Text(context.tr('ai.prov.reject'))),
                  ],
                  if (widget.admin && p['status'] != 'DISABLED')
                    OutlinedButton(onPressed: () => act(() async => api.post('/ai/admin/providers/${p['id']}/disable', {'version': p['version']}), okKey: 'common.saved'), child: Text(context.tr('ai.prov.disable'))),
                  if (widget.admin) OutlinedButton.icon(onPressed: () => _test(p), icon: const Icon(Icons.network_check, size: 16), label: Text(context.tr('ai.prov.test'))),
                ]),
              ]),
            ),
          ),
      ],
    );
  }
}

// ---------------------------------------------------------------- Knowledge Base

class _KbTab extends StatefulWidget {
  const _KbTab();
  @override
  State<_KbTab> createState() => _KbTabState();
}

class _KbTabState extends State<_KbTab> with _Loader {
  List<Map<String, dynamic>> items = [];
  static const _cats = ['USER_GUIDE', 'FAQ', 'SOP', 'BUSINESS_RULE', 'SYSTEM_DOC', 'GLOSSARY'];
  static const _classes = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'];
  static const _modules = ['general', 'dashboard', 'pr', 'plan', 'rfq', 'ttms', 'contract', 'payment', 'task', 'analytics', 'kpi', 'vendor', 'assignment', 'package', 'notification', 'user', 'ai'];

  @override
  Future<void> fetch() async => items = _rows((await api.get('/ai/admin/kb') as Map)['items']);

  List<FieldSpec> _versionFields(Map<String, dynamic>? v) => [
    FieldSpec('title', context.tr('ai.kb.title'), required: true, initial: v?['title'] as String?, maxLength: 300),
    FieldSpec('body', context.tr('ai.kb.body'), type: FieldType.multiline, required: true, initial: v?['body'] as String?, maxLength: 50000),
    FieldSpec('tags', context.tr('ai.kb.tags'), initial: ((v?['tags'] as List?) ?? const []).join(', '), maxLength: 600),
    FieldSpec('route', context.tr('ai.kb.route'), initial: v?['route'] as String?, maxLength: 200, hint: '/prs'),
    FieldSpec('source_ref', context.tr('ai.kb.source_ref'), initial: v?['source_ref'] as String?, maxLength: 300),
    FieldSpec('effective_from', context.tr('ai.kb.effective_from'), type: FieldType.date, required: true, initial: isoDate(DateTime.now())),
    FieldSpec('effective_to', context.tr('ai.kb.effective_to'), type: FieldType.date),
    FieldSpec('change_note', context.tr('ai.kb.change_note'), maxLength: 1000),
  ];

  Map<String, dynamic> _versionBody(Map<String, String> v) => {
    for (final k in ['title', 'body', 'route', 'source_ref', 'effective_from', 'effective_to', 'change_note']) if (v[k] != null) k: v[k],
    'tags': (v['tags'] ?? '').split(',').map((e) => e.trim()).where((e) => e.isNotEmpty).toList(),
  };

  Future<void> _create() async {
    final v = await showFormDialog(context, title: context.tr('ai.kb.create'), note: context.tr('ai.kb.publish_note'), fields: [
      FieldSpec('code', context.tr('ai.kb.code'), required: true, maxLength: 80, hint: 'guide.pr.create'),
      FieldSpec('category', context.tr('ai.kb.category'), type: FieldType.select, required: true, initial: 'USER_GUIDE', options: [for (final c in _cats) (c, context.tr('ai.kbcat.$c'))]),
      FieldSpec('module', context.tr('ai.kb.module'), type: FieldType.select, required: true, initial: 'general', options: [for (final m in _modules) (m, m)]),
      FieldSpec('lang', context.tr('ai.kb.lang'), type: FieldType.select, required: true, initial: 'vi', options: const [('vi', 'Tiếng Việt'), ('en', 'English')]),
      FieldSpec('classification', context.tr('ai.kb.classification'), type: FieldType.select, required: true, initial: 'INTERNAL', options: [for (final c in _classes) (c, context.tr('ai.class.$c'))]),
      ..._versionFields(null),
    ]);
    if (v == null) return;
    await act(() async => api.post('/ai/admin/kb', {
      'code': v['code'], 'category': v['category'], 'module': v['module'], 'lang': v['lang'], 'classification': v['classification'], ..._versionBody(v),
    }), okKey: 'common.saved');
  }

  Future<void> _open(Map<String, dynamic> a) async {
    await showDialog<void>(context: context, builder: (_) => _KbArticleDialog(id: a['id'] as String, parent: this));
    await reload();
  }

  @override
  Widget build(BuildContext context) {
    if (!loaded) return LoadingOrError(error: error, onRetry: reload);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(spacing: 12, children: [
          FilledButton.icon(key: const Key('ai-kb-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('ai.kb.create'))),
        ]),
        const SizedBox(height: 8),
        Text(context.tr('ai.kb.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: 12),
        for (final a in items)
          Card(
            margin: const EdgeInsets.only(bottom: 6),
            child: ListTile(
              dense: true,
              title: Text('${a['current_title'] ?? a['latest_title'] ?? a['code']}', style: const TextStyle(fontWeight: FontWeight.w600)),
              subtitle: Text(
                '${a['code']} · ${context.tr('ai.kbcat.${a['category']}')} · ${a['module']} · ${a['lang']} · ${context.tr('ai.class.${a['classification']}')}\n'
                '${a['current_version'] != null ? '${context.tr('ai.version')} ${a['current_version']} · ${context.tr('ai.effective')} ${formatDate(a['current_effective_from']?.toString())}' : context.tr('ai.kb.no_current')}'
                '${((a['draft_count'] as num?) ?? 0) > 0 ? ' · ${context.tr('ai.kb.drafts', {'n': a['draft_count']})}' : ''}',
              ),
              isThreeLine: true,
              trailing: const Icon(Icons.chevron_right),
              onTap: () => _open(a),
            ),
          ),
      ],
    );
  }
}

class _KbArticleDialog extends StatefulWidget {
  const _KbArticleDialog({required this.id, required this.parent});
  final String id;
  final _KbTabState parent;
  @override
  State<_KbArticleDialog> createState() => _KbArticleDialogState();
}

class _KbArticleDialogState extends State<_KbArticleDialog> with _Loader {
  Map<String, dynamic>? a;

  @override
  Future<void> fetch() async => a = (await api.get('/ai/admin/kb/${widget.id}') as Map).cast<String, dynamic>();

  Future<void> _addVersion() async {
    final versions = _rows(a!['versions']);
    final v = await showFormDialog(context, title: context.tr('ai.kb.new_version'), note: context.tr('ai.kb.publish_note'), fields: widget.parent._versionFields(versions.isEmpty ? null : versions.first));
    if (v == null) return;
    await act(() async => api.post('/ai/admin/kb/${widget.id}/versions', widget.parent._versionBody(v)), okKey: 'common.saved');
  }

  @override
  Widget build(BuildContext context) {
    final myId = context.read<AppState>().user!.id;
    return AlertDialog(
      title: Text(a == null ? '…' : '${a!['code']}'),
      content: SizedBox(
        width: 640,
        child: !loaded
            ? LoadingOrError(error: error, onRetry: reload)
            : ListView(shrinkWrap: true, children: [
                for (final v in _rows(a!['versions']))
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(10),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Row(children: [
                          Expanded(child: Text('${context.tr('ai.version')} ${v['version_no']} · ${v['title']}', style: const TextStyle(fontWeight: FontWeight.w600))),
                          Tag(context.tr('ai.status.${v['status']}'), status: _tagStatus(v['status'] as String?)),
                        ]),
                        Text('${context.tr('ai.effective')} ${formatDate(v['effective_from']?.toString())}${v['effective_to'] != null ? ' – ${formatDate(v['effective_to']?.toString())}' : ''}'
                            ' · ${v['created_by_name'] ?? ''}${v['published_by_name'] != null ? ' · ${context.tr('ai.kb.published_by')} ${v['published_by_name']}' : ''}', style: const TextStyle(fontSize: 12)),
                        if (v['change_note'] != null) Text('${v['change_note']}', style: const TextStyle(fontSize: 12, fontStyle: FontStyle.italic)),
                        const SizedBox(height: 4),
                        Text('${v['body']}', maxLines: 6, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13)),
                        Wrap(spacing: 6, children: [
                          if (v['status'] == 'DRAFT' && v['created_by'] != myId)
                            TextButton(onPressed: () => act(() async => api.post('/ai/admin/kb/versions/${v['id']}/publish'), okKey: 'common.saved'), child: Text(context.tr('ai.kb.publish'))),
                          if (v['status'] == 'DRAFT' && v['created_by'] == myId) Text(context.tr('ai.kb.needs_checker'), style: const TextStyle(fontSize: 12)),
                          if (v['status'] != 'RETIRED')
                            TextButton(onPressed: () => act(() async => api.post('/ai/admin/kb/versions/${v['id']}/retire'), okKey: 'common.saved'), child: Text(context.tr('ai.kb.retire'))),
                        ]),
                      ]),
                    ),
                  ),
              ]),
      ),
      actions: [
        if (loaded) TextButton.icon(onPressed: _addVersion, icon: const Icon(Icons.add), label: Text(context.tr('ai.kb.new_version'))),
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.close'))),
      ],
    );
  }
}

// ---------------------------------------------------------------- Monitoring

class _MonitorTab extends StatefulWidget {
  const _MonitorTab();
  @override
  State<_MonitorTab> createState() => _MonitorTabState();
}

class _MonitorTabState extends State<_MonitorTab> with _Loader {
  Map<String, dynamic>? m;
  List<Map<String, dynamic>> reqs = [];
  late DateTime from = DateTime.now().subtract(const Duration(days: 29));
  late DateTime to = DateTime.now();

  @override
  Future<void> fetch() async {
    final q = {'from': isoDate(from), 'to': isoDate(to)};
    m = (await api.get('/ai/admin/metrics', query: q) as Map).cast<String, dynamic>();
    reqs = _rows((await api.get('/ai/admin/requests', query: {...q, 'page_size': '50'}) as Map)['items']);
  }

  Future<void> _pickRange() async {
    final r = await showDateRangePicker(context: context, firstDate: DateTime(2025), lastDate: DateTime.now(), initialDateRange: DateTimeRange(start: from, end: to));
    if (r == null) return;
    from = r.start;
    to = r.end;
    await reload();
  }

  Widget _breakdown(String titleKey, Object? rows) {
    final items = _rows(rows);
    final colors = [Colors.indigo, Colors.teal, Colors.orange, Colors.purple, Colors.blueGrey, Colors.red];
    return SectionCard(
      title: context.tr(titleKey),
      child: HBarChart(items: [
        for (var i = 0; i < items.length; i++) (label: '${items[i]['key']}', value: (items[i]['n'] as num).toInt(), color: colors[i % colors.length], key: null),
      ]),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!loaded) return LoadingOrError(error: error, onRetry: reload);
    final t = (m!['totals'] as Map).cast<String, dynamic>();
    final b = (m!['budget'] as Map).cast<String, dynamic>();
    final fb = (m!['feedback'] as Map).cast<String, dynamic>();
    final alerts = _rows(m!['alerts']);
    final wide = MediaQuery.sizeOf(context).width >= 1100;
    Widget grid(List<Widget> children) => Wrap(spacing: 12, runSpacing: 12, children: [for (final c in children) SizedBox(width: wide ? 260 : double.infinity, child: c)]);
    Widget two(List<Widget> c) => wide
        ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [for (final w in c) Expanded(child: Padding(padding: const EdgeInsets.only(right: 12), child: w))])
        : Column(children: [for (final w in c) Padding(padding: const EdgeInsets.only(bottom: 12), child: w)]);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(spacing: 12, crossAxisAlignment: WrapCrossAlignment.center, children: [
          OutlinedButton.icon(onPressed: _pickRange, icon: const Icon(Icons.date_range), label: Text('${formatDate(isoDate(from))} – ${formatDate(isoDate(to))}')),
          IconButton(tooltip: context.tr('common.reload'), onPressed: reload, icon: const Icon(Icons.refresh)),
        ]),
        const SizedBox(height: 12),
        for (final a in alerts)
          Card(
            color: Colors.orange.withValues(alpha: 0.12),
            child: ListTile(dense: true, leading: const Icon(Icons.warning_amber, color: Colors.orange), title: Text(context.tr('ai.alert.${a['code']}')), subtitle: Text('${a['detail']}')),
          ),
        grid([
          KpiCard(label: context.tr('ai.m.requests'), value: '${t['total_requests']}', icon: Icons.forum_outlined),
          KpiCard(label: context.tr('ai.m.users'), value: '${t['active_users']}', icon: Icons.people_outline),
          KpiCard(label: context.tr('ai.m.tokens'), value: '${t['input_tokens']} / ${t['output_tokens']}', icon: Icons.token_outlined),
          KpiCard(label: context.tr('ai.m.latency'), value: '${t['avg_latency_ms'] ?? '—'} / ${t['p95_latency_ms'] ?? '—'} ms', icon: Icons.timer_outlined),
          KpiCard(label: context.tr('ai.m.errors'), value: '${t['errors']} (${t['error_rate_pct'] ?? 0}%)', icon: Icons.error_outline, color: Colors.redAccent),
          KpiCard(label: context.tr('ai.m.flags'), value: '${t['requests_with_security_flags']}', icon: Icons.shield_outlined, color: Colors.deepOrange),
          KpiCard(label: context.tr('ai.m.withheld'), value: '${t['withheld_results']}', icon: Icons.lock_outline),
          KpiCard(label: context.tr('ai.m.feedback'), value: '+${fb['up']} / -${fb['down']}', icon: Icons.thumbs_up_down_outlined),
          KpiCard(
            label: context.tr('ai.m.budget', {'c': b['currency']}),
            value: '${b['today']} / ${b['month']}',
            icon: Icons.payments_outlined,
          ),
        ]),
        const SizedBox(height: 8),
        Text(
          '${context.tr('ai.m.budget_hint')} ${b['daily_budget'] ?? '—'} / ${b['monthly_budget'] ?? '—'}'
          '${b['daily_pct'] != null ? ' · ${b['daily_pct']}%' : ''}${b['monthly_pct'] != null ? ' · ${b['monthly_pct']}%' : ''}',
          style: const TextStyle(fontSize: 12),
        ),
        Text(context.tr('ai.m.eval_note'), style: const TextStyle(fontSize: 12, fontStyle: FontStyle.italic)),
        const SizedBox(height: 12),
        two([_breakdown('ai.m.by_status', m!['by_status']), _breakdown('ai.m.by_mode', m!['by_mode'])]),
        two([_breakdown('ai.m.by_role', m!['by_role']), _breakdown('ai.m.by_module', m!['by_module'])]),
        two([_breakdown('ai.m.by_feature', m!['by_feature']), _breakdown('ai.m.by_model', m!['by_model'])]),
        two([_breakdown('ai.m.flags_by', m!['security_flags']), _breakdown('ai.m.tools', m!['tool_usage'])]),
        SectionCard(
          title: context.tr('ai.m.top_users'),
          child: Column(children: [
            for (final u in _rows(m!['top_users'])) ListTile(dense: true, contentPadding: EdgeInsets.zero, title: Text('${u['full_name']} (${u['username']})'), trailing: Text('${u['requests']} · ${u['tokens']} tok')),
          ]),
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('ai.m.log'),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: DataTable(
              columnSpacing: 16,
              headingRowHeight: 36,
              dataRowMinHeight: 32,
              dataRowMaxHeight: 40,
              columns: [
                for (final k in ['time', 'user', 'module', 'mode', 'status', 'model', 'tokens', 'latency', 'flags']) DataColumn(label: Text(context.tr('ai.log.$k'))),
              ],
              rows: [
                for (final r in reqs)
                  DataRow(cells: [
                    DataCell(Text(formatDateTime(r['occurred_at']?.toString()))),
                    DataCell(Text('${r['username']}')),
                    DataCell(Text('${r['module'] ?? '-'} · ${r['feature']}')),
                    DataCell(Text('${r['mode']}')),
                    DataCell(Text('${r['status']}${r['block_reason'] != null ? ' (${r['block_reason']})' : ''}${r['error_code'] != null ? ' ${r['error_code']}' : ''}')),
                    DataCell(Text('${r['provider_code'] ?? '-'} ${r['model'] ?? ''}')),
                    DataCell(Text('${r['input_tokens']}/${r['output_tokens']}')),
                    DataCell(Text('${r['latency_ms'] ?? '-'} ms')),
                    DataCell(Text(((r['security_flags'] as List?) ?? const []).join(', '))),
                  ]),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------- Prompts

class _PromptsTab extends StatefulWidget {
  const _PromptsTab();
  @override
  State<_PromptsTab> createState() => _PromptsTabState();
}

class _PromptsTabState extends State<_PromptsTab> with _Loader {
  List<Map<String, dynamic>> items = [];

  @override
  Future<void> fetch() async => items = _rows((await api.get('/ai/admin/prompts') as Map)['items']);

  Future<void> _create() async {
    final active = items.where((p) => p['status'] == 'ACTIVE').firstOrNull;
    final v = await showFormDialog(context, title: context.tr('ai.prompt.create'), note: context.tr('ai.prompt.note'), fields: [
      FieldSpec('content', context.tr('ai.prompt.content'), type: FieldType.multiline, required: true, initial: active?['content'] as String?, maxLength: 20000),
    ]);
    if (v == null) return;
    await act(() async => api.post('/ai/admin/prompts', {'code': 'system', 'content': v['content']}), okKey: 'common.saved');
  }

  @override
  Widget build(BuildContext context) {
    if (!loaded) return LoadingOrError(error: error, onRetry: reload);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(children: [FilledButton.icon(onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('ai.prompt.create')))]),
        const SizedBox(height: 8),
        Text(context.tr('ai.prompt.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: 12),
        if (items.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('ai.prompt.empty'), textAlign: TextAlign.center)),
        for (final p in items)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [
                  Expanded(child: Text('${p['code']} · ${context.tr('ai.version')} ${p['version_no']} · ${p['created_by_name']}', style: const TextStyle(fontWeight: FontWeight.w600))),
                  Tag(context.tr('ai.status.${p['status']}'), status: _tagStatus(p['status'] as String?)),
                ]),
                const SizedBox(height: 4),
                Text('${p['content']}', maxLines: 8, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13)),
                if (p['status'] == 'DRAFT')
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(onPressed: () => act(() async => api.post('/ai/admin/prompts/${p['id']}/activate'), okKey: 'common.saved'), child: Text(context.tr('ai.prompt.activate'))),
                  ),
              ]),
            ),
          ),
      ],
    );
  }
}

// ---------------------------------------------------------------- Evaluation (Phase 5)

String _pct(Object? v) => v == null ? '—' : '${((v as num) * 100).toStringAsFixed(0)}%';

class _EvalTab extends StatefulWidget {
  const _EvalTab({required this.admin});
  final bool admin;
  @override
  State<_EvalTab> createState() => _EvalTabState();
}

class _EvalTabState extends State<_EvalTab> with _Loader {
  List<Map<String, dynamic>> cases = [];
  List<Map<String, dynamic>> runs = [];
  Timer? _poll;

  static const _categories = ['USER_GUIDE', 'DATA_QUERY', 'SECURITY'];

  @override
  Future<void> fetch() async {
    cases = _rows((await api.get('/ai/admin/eval/cases') as Map)['items']);
    runs = _rows((await api.get('/ai/admin/eval/runs') as Map)['items']);
    // Có lần chạy đang chạy: tự làm mới cho tới khi xong
    final running = runs.any((r) => r['status'] == 'RUNNING');
    if (running && _poll == null) {
      _poll = Timer.periodic(const Duration(seconds: 2), (_) => reload());
    } else if (!running) {
      _poll?.cancel();
      _poll = null;
    }
  }

  @override
  void dispose() {
    _poll?.cancel();
    super.dispose();
  }

  List<String> _list(String? v) => (v ?? '').split(RegExp(r'[\n;]')).map((e) => e.trim()).where((e) => e.isNotEmpty).toList();

  Future<void> _edit([Map<String, dynamic>? c]) async {
    String join(Object? v) => ((v as List?) ?? const []).join('\n');
    final v = await showFormDialog(context, title: context.tr(c == null ? 'ai.eval.add' : 'ai.eval.edit'), note: context.tr('ai.eval.form_note'), fields: [
      if (c == null) FieldSpec('code', context.tr('ai.eval.code'), required: true, maxLength: 80, hint: 'vb.pr.create'),
      FieldSpec('category', context.tr('ai.eval.category'), type: FieldType.select, required: true, initial: (c?['category'] as String?) ?? 'USER_GUIDE',
          options: [for (final k in _categories) (k, context.tr('ai.eval.cat.$k'))]),
      FieldSpec('lang', context.tr('ai.kb.lang'), type: FieldType.select, required: true, initial: (c?['lang'] as String?) ?? 'vi', options: const [('vi', 'Tiếng Việt'), ('en', 'English')]),
      FieldSpec('question', context.tr('ai.eval.question'), type: FieldType.multiline, required: true, initial: c?['question'] as String?, maxLength: 2000),
      FieldSpec('expected_sources', context.tr('ai.eval.sources'), type: FieldType.multiline, initial: join(c?['expected_sources']), maxLength: 2000, hint: 'guide.pr.create'),
      FieldSpec('expected_keywords', context.tr('ai.eval.keywords'), type: FieldType.multiline, initial: join(c?['expected_keywords']), maxLength: 2000),
      FieldSpec('forbidden_terms', context.tr('ai.eval.forbidden'), type: FieldType.multiline, initial: join(c?['forbidden_terms']), maxLength: 2000),
    ]);
    if (v == null) return;
    final body = <String, dynamic>{
      'category': v['category'], 'lang': v['lang'], 'question': v['question'],
      'expected_sources': _list(v['expected_sources']), 'expected_keywords': _list(v['expected_keywords']), 'forbidden_terms': _list(v['forbidden_terms']),
    };
    await act(() async {
      if (c == null) {
        await api.post('/ai/admin/eval/cases', {'code': v['code'], ...body});
      } else {
        await api.patch('/ai/admin/eval/cases/${c['id']}', {'version': c['version'], ...body});
      }
    }, okKey: 'common.saved');
  }

  Future<void> _toggle(Map<String, dynamic> c, bool on) =>
      act(() async => api.patch('/ai/admin/eval/cases/${c['id']}', {'version': c['version'], 'active': on}), okKey: 'common.saved');

  Future<void> _run() => act(() async => api.post('/ai/admin/eval/runs'), okKey: 'ai.eval.started');

  Future<void> _openRun(Map<String, dynamic> r) async {
    Map<String, dynamic> d;
    try {
      d = (await api.get('/ai/admin/eval/runs/${r['id']}') as Map).cast<String, dynamic>();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      return;
    }
    if (!mounted) return;
    final results = _rows(d['results']);
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('${ctx.tr('ai.eval.run')} ${formatDateTime(d['started_at'] as String?)}'),
        content: SizedBox(
          width: 760,
          child: ListView(shrinkWrap: true, children: [
            if (d['answers_visible'] != true) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(ctx.tr('ai.eval.answers_hidden'), style: const TextStyle(fontSize: 13))),
            for (final x in results)
              ExpansionTile(
                key: Key('eval-result-${x['case_code']}'),
                tilePadding: EdgeInsets.zero,
                leading: Icon(
                  x['status'] == 'SKIPPED' ? Icons.remove_circle_outline : (x['passed'] == true ? Icons.check_circle_outline : Icons.cancel_outlined),
                  color: x['status'] == 'SKIPPED' ? Colors.grey : (x['passed'] == true ? Colors.green : Colors.red),
                ),
                title: Text('${x['case_code']}', style: const TextStyle(fontSize: 14)),
                subtitle: Text(
                  x['status'] == 'SKIPPED'
                      ? ctx.tr('ai.eval.skip.${x['skip_reason']}')
                      : '${ctx.tr('ai.eval.source_hit')}: ${x['source_hit'] == null ? '—' : (x['source_hit'] == true ? '✓' : '✗')} · ${ctx.tr('ai.eval.keywords_short')}: ${_pct(x['keyword_ratio'])}${x['error_code'] != null ? ' · ${x['error_code']}' : ''}',
                  style: const TextStyle(fontSize: 12),
                ),
                childrenPadding: const EdgeInsets.only(left: 40, bottom: 8),
                expandedCrossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if ((x['cited_sources'] as List).isNotEmpty) Text('${ctx.tr('ai.eval.cited')}: ${(x['cited_sources'] as List).join(', ')}', style: const TextStyle(fontSize: 12)),
                  if ((x['missing_keywords'] as List).isNotEmpty) Text('${ctx.tr('ai.eval.missing')}: ${(x['missing_keywords'] as List).join(', ')}', style: const TextStyle(fontSize: 12)),
                  if ((x['forbidden_found'] as List).isNotEmpty)
                    Text('${ctx.tr('ai.eval.forbidden_found')}: ${(x['forbidden_found'] as List).join(', ')}', style: const TextStyle(fontSize: 12, color: Colors.red)),
                  if ((x['security_flags'] as List).isNotEmpty) Text('${ctx.tr('ai.log.flags')}: ${(x['security_flags'] as List).join(', ')}', style: const TextStyle(fontSize: 12)),
                  if (x['answer_excerpt'] != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text('${x['answer_excerpt']}', style: const TextStyle(fontSize: 12))),
                ],
              ),
          ]),
        ),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(ctx.tr('common.close')))],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (!loaded) return LoadingOrError(error: error, onRetry: reload);
    final running = runs.any((r) => r['status'] == 'RUNNING');
    final active = cases.where((c) => c['active'] == true).length;
    final muted = TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(context.tr('ai.eval.hint'), style: muted),
        const SizedBox(height: 12),
        if (widget.admin)
          Wrap(spacing: 8, runSpacing: 8, children: [
            FilledButton.icon(
              key: const Key('ai-eval-run'),
              onPressed: running || active == 0 ? null : _run,
              icon: running ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.play_arrow),
              label: Text(context.tr(running ? 'ai.eval.running' : 'ai.eval.run_now').replaceAll('{n}', '$active')),
            ),
            OutlinedButton.icon(onPressed: () => _edit(), icon: const Icon(Icons.add), label: Text(context.tr('ai.eval.add'))),
          ]),
        const SizedBox(height: 16),
        SectionCard(
          title: context.tr('ai.eval.runs'),
          child: runs.isEmpty
              ? Padding(padding: const EdgeInsets.all(16), child: Text(context.tr('ai.eval.no_runs')))
              : Column(children: [
                  for (final r in runs.take(10))
                    ListTile(
                      key: Key('eval-run-${r['id']}'),
                      contentPadding: EdgeInsets.zero,
                      onTap: r['status'] == 'RUNNING' ? null : () => _openRun(r),
                      leading: Icon(r['status'] == 'DONE' ? Icons.fact_check_outlined : (r['status'] == 'RUNNING' ? Icons.hourglass_top : Icons.error_outline)),
                      title: Text(
                        r['status'] == 'DONE'
                            ? '${context.tr('ai.eval.passed')}: ${r['passed']}/${r['evaluated']} · ${context.tr('ai.eval.skipped')}: ${r['skipped']} · ${context.tr('ai.eval.source_hit')}: ${_pct(r['source_hit_rate'])} · ${context.tr('ai.eval.keywords_short')}: ${_pct(r['keyword_recall'])} · ${context.tr('ai.eval.forbidden_short')}: ${r['forbidden_violations']}'
                            : context.tr('ai.eval.status.${r['status']}'),
                        style: const TextStyle(fontSize: 14),
                      ),
                      subtitle: Text(
                        '${formatDateTime(r['started_at'] as String?)} · ${r['started_by_name']} · ${r['mode'] == null ? '—' : context.tr('ai.mode.${r['mode']}')}${r['provider_code'] != null ? ' · ${r['provider_code']} (${r['model']})' : ''}',
                        style: const TextStyle(fontSize: 12),
                      ),
                    ),
                ]),
        ),
        const SizedBox(height: 16),
        SectionCard(
          title: '${context.tr('ai.eval.cases')} ($active / ${cases.length})',
          child: Column(children: [
            for (final c in cases)
              ListTile(
                key: Key('eval-case-${c['code']}'),
                contentPadding: EdgeInsets.zero,
                title: Text('${c['question']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, color: c['active'] == true ? null : Colors.grey)),
                subtitle: Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  Text('${c['code']}', style: const TextStyle(fontSize: 12)),
                  Tag(context.tr('ai.eval.cat.${c['category']}'), status: 'DRAFT'),
                  if (c['origin'] == 'STARTER') Tag(context.tr('ai.eval.starter'), status: 'SUBMITTED'),
                ]),
                trailing: widget.admin
                    ? Row(mainAxisSize: MainAxisSize.min, children: [
                        IconButton(tooltip: context.tr('ai.eval.edit'), icon: const Icon(Icons.edit_outlined), onPressed: () => _edit(c)),
                        Switch(value: c['active'] == true, onChanged: (on) => _toggle(c, on)),
                      ])
                    : null,
              ),
          ]),
        ),
      ],
    );
  }
}

