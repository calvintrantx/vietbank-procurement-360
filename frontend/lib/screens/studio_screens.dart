import 'dart:convert';

import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/field_set_editor.dart';
import '../widgets/form_preview.dart';
import '../widgets/forms.dart';

/// Administration Studio (Phase B): danh sách cấu hình, vòng đời phiên bản Maker › Checker › Approver,
/// giám sát Automation và Formula tester. Mọi kiểm tra quyền / SoD do backend quyết định; giao diện chỉ ẩn nút theo quyền.
const studioKinds = ['CUSTOM_FIELD_SET', 'AUTOMATION_RULE', 'WORKFLOW', 'FINANCE_POLICY', 'DOCUMENT_TEMPLATE', 'VENDOR_SCORECARD'];

const _templates = <String, String>{
  'CUSTOM_FIELD_SET': '{\n  "entity": "pr",\n  "fields": [\n    { "key": "cost_center", "label_vi": "Trung tâm chi phí", "label_en": "Cost center", "type": "TEXT" }\n  ]\n}',
  'AUTOMATION_RULE': '{\n  "trigger": { "event": "PR_RECEIVED" },\n  "actions": [\n    { "type": "NOTIFY", "recipients": [{ "type": "role", "value": "MANAGER" }], "title": "PR {{code}} vừa được tiếp nhận" }\n  ]\n}',
  'FINANCE_POLICY': '{\n  "policy": "COST_AVOIDANCE",\n  "cost_avoidance_basis": "AVERAGE_INITIAL",\n  "benchmark_fallback": "AVERAGE_INITIAL",\n  "finance_confirmed": false,\n  "note": "Chờ Khối Tài chính xác nhận"\n}',
  'DOCUMENT_TEMPLATE': '{\n  "scope": "RFX_INVITATION",\n  "title": "THƯ MỜI BÁO GIÁ {{rfx.code}}",\n  "sections": [\n    { "body": "Kính gửi: {{vendor.name}}" },\n    { "heading": "Thời hạn", "body": "Hạn nộp báo giá: {{rfx.due_date}}" }\n  ],\n  "include_items_table": true,\n  "footer": "{{issuer.name}} · {{today}}"\n}',
  'VENDOR_SCORECARD': '{\n  "criteria": [\n    { "code": "quality", "name_vi": "Chất lượng", "name_en": "Quality", "weight": 40 },\n    { "code": "delivery", "name_vi": "Giao hàng đúng hạn", "name_en": "On-time delivery", "weight": 30 },\n    { "code": "service", "name_vi": "Dịch vụ / bảo hành", "name_en": "Service", "weight": 30 }\n  ],\n  "period_types": ["Q", "H", "FY"],\n  "evaluator_roles": ["MANAGER", "PROC_ADMIN"]\n}',
  'WORKFLOW': '{\n  "entity": "pr",\n  "nodes": [\n    { "id": "start", "type": "START" },\n    { "id": "end", "type": "END" }\n  ],\n  "edges": [ { "from": "start", "to": "end" } ]\n}',
};

String studioStatusColor(String s) => switch (s) {
  'PUBLISHED' => 'ACTIVE',
  'IN_REVIEW' || 'REVIEWED' => 'SUBMITTED',
  'REJECTED' => 'REJECTED',
  'WITHDRAWN' => 'CANCELLED',
  _ => 'DRAFT',
};

const _pretty = JsonEncoder.withIndent('  ');

/// Khung chung: 3 tab (Cấu hình, Giám sát Automation, Thử công thức).
class StudioScreen extends StatelessWidget {
  const StudioScreen({super.key, this.kind});

  /// Lọc sẵn theo loại cấu hình (vd. menu Template RFx / TTMS: `/studio?kind=DOCUMENT_TEMPLATE`).
  final String? kind;

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 3,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(context.tr('nav.studio'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text(context.tr('studio.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
            ]),
          ),
          TabBar(isScrollable: true, tabAlignment: TabAlignment.start, tabs: [
            Tab(key: const Key('studio-tab-items'), text: context.tr('studio.tab.items')),
            Tab(key: const Key('studio-tab-runs'), text: context.tr('studio.tab.runs')),
            Tab(key: const Key('studio-tab-formula'), text: context.tr('studio.tab.formula')),
          ]),
          Expanded(child: TabBarView(children: [StudioItemsTab(kind: studioKinds.contains(kind) ? kind : null), const AutomationRunsTab(), const FormulaTesterTab()])),
        ],
      ),
    );
  }
}

// ============================================================ Danh sách cấu hình

class StudioItemsTab extends StatefulWidget {
  const StudioItemsTab({super.key, this.kind});
  final String? kind;

  @override
  State<StudioItemsTab> createState() => _StudioItemsTabState();
}

class _StudioItemsTabState extends State<StudioItemsTab> {
  List<Map<String, dynamic>>? _items;
  Object? _error;
  late String? _kind = widget.kind;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await _api.get('/config/items', query: {if (_kind != null) 'kind': _kind}) as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _create() async {
    final kind = await showDialog<String>(
      context: context,
      builder: (ctx) => SimpleDialog(title: Text(context.tr('studio.kind')), children: [
        for (final k in studioKinds) SimpleDialogOption(key: Key('studio-kind-$k'), onPressed: () => Navigator.of(ctx).pop(k), child: Text(context.tr('studio.kind.$k'))),
      ]),
    );
    if (kind == null || !mounted) return;
    final v = await showDialog<Map<String, dynamic>>(context: context, builder: (_) => _CreateItemDialog(kind: kind));
    if (v == null || !mounted) return;
    try {
      final r = await _api.post('/config/items', {...v, 'kind': kind}) as Map;
      if (!mounted) return;
      showSnack(context, context.tr('studio.done'));
      context.push('/studio/items/${(r['item'] as Map)['id']}');
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user!;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          for (final k in [null, ...studioKinds])
            ChoiceChip(
              key: Key('studio-filter-${k ?? 'all'}'),
              label: Text(k == null ? context.tr('studio.all') : context.tr('studio.kind.$k')),
              selected: _kind == k,
              onSelected: (_) {
                setState(() => _kind = k);
                _load();
              },
            ),
          if (user.can('config.design'))
            FilledButton.icon(key: const Key('studio-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('studio.create'))),
        ]),
        const SizedBox(height: 12),
        if (_items == null)
          LoadingOrError(error: _error, onRetry: _load)
        else if (_items!.isEmpty)
          Padding(padding: const EdgeInsets.all(24), child: Center(child: Text(context.tr('studio.empty'))))
        else
          for (final it in _items!) _ItemCard(item: it, onOpen: () async {
            await context.push('/studio/items/${it['id']}');
            if (mounted) _load();
          }),
      ],
    );
  }
}

class _ItemCard extends StatelessWidget {
  const _ItemCard({required this.item, required this.onOpen});
  final Map<String, dynamic> item;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final active = item['active'] as Map?;
    final open = item['open_version'] as Map?;
    final scheduled = (item['scheduled'] as num?) ?? 0;
    final parts = [
      '${item['code']}',
      context.tr('studio.kind.${item['kind']}'),
      if (item['entity'] != null) '${item['entity']}',
      active != null ? context.tr('studio.active', {'n': active['version_no']}) : context.tr('studio.no_active'),
      if (scheduled > 0) context.tr('studio.scheduled', {'n': scheduled}),
    ];
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: ListTile(
        key: Key('studio-item-${item['code']}'),
        onTap: onOpen,
        title: Text('${item['name']}', style: TextStyle(fontWeight: FontWeight.w600, decoration: item['is_active'] == true ? null : TextDecoration.lineThrough)),
        subtitle: Text(parts.join(' · ')),
        trailing: Wrap(spacing: 6, children: [
          if (item['is_active'] != true) Tag(context.tr('studio.disabled'), status: 'CANCELLED'),
          if (open != null) Tag(context.tr('studio.open', {'n': open['version_no'], 's': context.tr('studio.status.${open['status']}')}), status: studioStatusColor('${open['status']}')),
        ]),
      ),
    );
  }
}

/// Hộp thoại tạo hạng mục: mã, tên, mô tả, nội dung JSON (có mẫu theo loại).
class _CreateItemDialog extends StatefulWidget {
  const _CreateItemDialog({required this.kind});
  final String kind;

  @override
  State<_CreateItemDialog> createState() => _CreateItemDialogState();
}

class _CreateItemDialogState extends State<_CreateItemDialog> {
  final _form = GlobalKey<FormState>();
  final _code = TextEditingController();
  final _name = TextEditingController();
  final _desc = TextEditingController();
  late final _payload = TextEditingController(text: _templates[widget.kind]);

  @override
  void dispose() {
    for (final c in [_code, _name, _desc, _payload]) {
      c.dispose();
    }
    super.dispose();
  }

  static final _codeRe = RegExp(r'^[A-Z][A-Z0-9_]{1,59}$');

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text('${context.tr('studio.create')} · ${context.tr('studio.kind.${widget.kind}')}'),
      content: SizedBox(
        width: 560,
        child: Form(
          key: _form,
          child: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              TextFormField(key: const Key('studio-code'), controller: _code, decoration: InputDecoration(labelText: '${context.tr('studio.code')} *'), validator: (v) => _codeRe.hasMatch((v ?? '').trim()) ? null : context.tr('common.invalid')),
              TextFormField(key: const Key('studio-name'), controller: _name, maxLength: 200, decoration: InputDecoration(labelText: '${context.tr('studio.name')} *', counterText: ''), validator: (v) => (v ?? '').trim().length < 2 ? context.tr('common.required') : null),
              TextFormField(controller: _desc, maxLength: 2000, decoration: InputDecoration(labelText: context.tr('studio.description'), counterText: '')),
              const SizedBox(height: 8),
              JsonField(controller: _payload, label: context.tr('studio.payload'), fieldKey: const Key('studio-payload')),
            ]),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.cancel'))),
        FilledButton(
          key: const Key('studio-create-submit'),
          onPressed: () {
            if (!_form.currentState!.validate()) return;
            Navigator.of(context).pop({
              'code': _code.text.trim(),
              'name': _name.text.trim(),
              if (_desc.text.trim().isNotEmpty) 'description': _desc.text.trim(),
              'payload': jsonDecode(_payload.text),
            });
          },
          child: Text(context.tr('common.save')),
        ),
      ],
    );
  }
}

/// Ô nhập JSON nhiều dòng, phông đơn cách, báo lỗi khi không parse được.
class JsonField extends StatelessWidget {
  const JsonField({super.key, required this.controller, required this.label, this.fieldKey, this.minLines = 10});
  final TextEditingController controller;
  final String label;
  final Key? fieldKey;
  final int minLines;

  @override
  Widget build(BuildContext context) {
    return TextFormField(
      key: fieldKey,
      controller: controller,
      minLines: minLines,
      maxLines: 24,
      style: const TextStyle(fontFamily: 'monospace', fontSize: 13),
      decoration: InputDecoration(labelText: label, alignLabelWithHint: true, border: const OutlineInputBorder()),
      validator: (v) {
        try {
          jsonDecode(v ?? '');
          return null;
        } catch (_) {
          return context.tr('studio.json_invalid');
        }
      },
    );
  }
}

/// Hộp thoại sửa JSON chung (sửa bản nháp, dữ liệu mẫu chạy thử).
Future<Object?> editJson(BuildContext context, {required String title, required String initial, String? note}) async {
  final ctl = TextEditingController(text: initial);
  final form = GlobalKey<FormState>();
  final ok = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: SizedBox(
        width: 600,
        child: Form(
          key: form,
          child: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (note != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(note, style: Theme.of(ctx).textTheme.bodySmall)),
              JsonField(controller: ctl, label: 'JSON', fieldKey: const Key('studio-json-editor')),
            ]),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: Text(ctx.tr('common.cancel'))),
        FilledButton(key: const Key('studio-json-save'), onPressed: () { if (form.currentState!.validate()) Navigator.of(ctx).pop(true); }, child: Text(ctx.tr('common.save'))),
      ],
    ),
  );
  final text = ctl.text;
  ctl.dispose();
  return ok == true ? jsonDecode(text) : null;
}

// ============================================================ Chi tiết hạng mục

class StudioItemScreen extends StatefulWidget {
  const StudioItemScreen({super.key, required this.id});
  final String id;

  @override
  State<StudioItemScreen> createState() => _StudioItemScreenState();
}

class _StudioItemScreenState extends State<StudioItemScreen> {
  Map<String, dynamic>? _data;
  Object? _error;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await _api.get('/config/items/${widget.id}') as Map;
      if (mounted) setState(() => _data = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<dynamic> Function() call) async {
    try {
      await call();
      if (!mounted) return;
      showSnack(context, context.tr('studio.done'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _newDraft() async {
    final note = await askComment(context, title: context.tr('studio.new_draft'), label: context.tr('studio.change_note'));
    if (note == null || !mounted) return;
    await _run(() => _api.post('/config/items/${widget.id}/drafts', {if (note.isNotEmpty) 'change_note': note}));
  }

  Future<void> _toggle(bool active) async {
    final reason = await askComment(context, title: active ? context.tr('studio.enable') : context.tr('studio.disable'), required: true, label: context.tr('studio.reason'));
    if (reason == null || reason.trim().length < 3 || !mounted) return;
    await _run(() => _api.patch('/config/items/${widget.id}', {'is_active': active, 'reason': reason.trim()}));
  }

  @override
  Widget build(BuildContext context) {
    if (_data == null) return LoadingOrError(error: _error, onRetry: _load);
    final user = context.watch<AppState>().user!;
    final item = (_data!['item'] as Map).cast<String, dynamic>();
    final versions = (_data!['versions'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
    final activeId = _data!['active_version_id'];
    final hasOpen = versions.any((v) => ['DRAFT', 'IN_REVIEW', 'REVIEWED'].contains(v['status']));
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          IconButton(tooltip: context.tr('common.back'), icon: const Icon(Icons.arrow_back), onPressed: () => context.canPop() ? context.pop() : context.go('/studio')),
          Text('${item['name']}', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
          Tag(context.tr('studio.kind.${item['kind']}'), status: 'DRAFT'),
          if (item['is_active'] != true) Tag(context.tr('studio.disabled'), status: 'CANCELLED'),
        ]),
        const SizedBox(height: 4),
        Text('${item['code']}${item['entity'] != null ? ' · ${item['entity']}' : ''}${item['description'] != null ? '\n${item['description']}' : ''}'),
        const SizedBox(height: 12),
        Wrap(spacing: 8, runSpacing: 8, children: [
          if (user.can('config.design') && !hasOpen)
            FilledButton.icon(key: const Key('studio-new-draft'), onPressed: _newDraft, icon: const Icon(Icons.edit_note), label: Text(context.tr('studio.new_draft'))),
          if (user.can('config.approve'))
            OutlinedButton.icon(
              key: const Key('studio-toggle'),
              onPressed: () => _toggle(item['is_active'] != true),
              icon: Icon(item['is_active'] == true ? Icons.pause_circle_outline : Icons.play_circle_outline),
              label: Text(item['is_active'] == true ? context.tr('studio.disable') : context.tr('studio.enable')),
            ),
        ]),
        const SizedBox(height: 4),
        Text(context.tr('studio.sod_note'), style: Theme.of(context).textTheme.bodySmall),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('studio.versions'),
          child: Column(children: [
            for (final v in versions)
              ListTile(
                key: Key('studio-version-${v['version_no']}'),
                contentPadding: EdgeInsets.zero,
                onTap: () async {
                  await context.push('/studio/versions/${v['id']}');
                  if (mounted) _load();
                },
                title: Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  Text('v${v['version_no']}', style: const TextStyle(fontWeight: FontWeight.w700)),
                  Tag(context.tr('studio.status.${v['status']}'), status: studioStatusColor('${v['status']}')),
                  if (v['id'] == activeId) Tag(context.tr('studio.current'), status: 'ACTIVE'),
                  if (v['valid'] == false) Tag(context.tr('studio.invalid_tag'), status: 'REJECTED'),
                ]),
                subtitle: Text([
                  context.tr('studio.maker', {'n': v['created_by_name'] ?? '—'}),
                  if (v['reviewed_by_name'] != null) context.tr('studio.reviewer', {'n': v['reviewed_by_name']}),
                  if (v['approved_by_name'] != null) context.tr('studio.approver', {'n': v['approved_by_name']}),
                  if (v['effective_from'] != null) context.tr('studio.effective', {'d': formatDateTime(v['effective_from'] as String?)}),
                  if (v['change_note'] != null) '${v['change_note']}',
                  if (v['reject_reason'] != null) context.tr('studio.reject_reason', {'r': v['reject_reason']}),
                ].join(' · ')),
                trailing: const Icon(Icons.chevron_right),
              ),
          ]),
        ),
      ],
    );
  }
}

// ============================================================ Chi tiết phiên bản và hành động

class StudioVersionScreen extends StatefulWidget {
  const StudioVersionScreen({super.key, required this.id});
  final String id;

  @override
  State<StudioVersionScreen> createState() => _StudioVersionScreenState();
}

class _StudioVersionScreenState extends State<StudioVersionScreen> {
  Map<String, dynamic>? _v;
  Object? _error;
  Map<String, dynamic>? _validation;
  Object? _testResult;
  Map<String, dynamic>? _diff;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await _api.get('/config/versions/${widget.id}') as Map;
      if (mounted) setState(() => _v = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _act(Future<dynamic> Function() call, {bool reload = true}) async {
    try {
      await call();
      if (!mounted) return;
      showSnack(context, context.tr('studio.done'));
      if (reload) await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  String get _base => '/config/versions/${widget.id}';

  Future<void> _edit() async {
    if (_v!['kind'] == 'CUSTOM_FIELD_SET' && _v!['payload'] is Map) {
      final p = await editFieldSet(context, (_v!['payload'] as Map).cast<String, dynamic>());
      if (p == null || !mounted) return;
      return _savePayload(p);
    }
    return _editJson();
  }

  Future<void> _savePayload(Object p) => _act(() async {
    final r = await _api.put(_base, {'payload': p}) as Map;
    _validation = (r['validation'] as Map?)?.cast<String, dynamic>();
  });

  Future<void> _editJson() async {
    final p = await editJson(context, title: context.tr('studio.edit'), initial: _pretty.convert(_v!['payload']));
    if (p == null || !mounted) return;
    await _act(() async {
      final r = await _api.put(_base, {'payload': p}) as Map;
      _validation = (r['validation'] as Map?)?.cast<String, dynamic>();
    });
  }

  Future<void> _validate() async {
    try {
      final r = await _api.post('$_base/validate') as Map;
      if (mounted) setState(() => _validation = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _test() async {
    final sample = await editJson(context, title: context.tr('studio.test_sample'), initial: '{\n  \n}');
    if (sample is! Map || !mounted) return;
    try {
      final r = await _api.post('$_base/test', {'sample': sample}) as Map;
      if (mounted) setState(() => _testResult = r['result']);
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _loadDiff() async {
    try {
      final r = await _api.get('$_base/diff') as Map;
      if (mounted) setState(() => _diff = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _review(bool pass) async {
    final c = await askComment(context, title: pass ? context.tr('studio.review_pass') : context.tr('studio.reject'), required: !pass, label: pass ? context.tr('studio.comment') : context.tr('studio.reason'));
    if (c == null || !mounted) return;
    await _act(() => _api.post('$_base/review', {'decision': pass ? 'pass' : 'reject', if (c.isNotEmpty) 'comment': c}));
  }

  Future<void> _approve(bool approve) async {
    if (!approve) {
      final c = await askComment(context, title: context.tr('studio.reject'), required: true, label: context.tr('studio.reason'));
      if (c == null || !mounted) return;
      await _act(() => _api.post('$_base/approve', {'decision': 'reject', 'comment': c}));
      return;
    }
    final v = await showFormDialog(context, title: context.tr('studio.approve'), fields: [
      FieldSpec('effective_from', context.tr('studio.effective_from'), type: FieldType.date),
      FieldSpec('comment', context.tr('studio.comment'), type: FieldType.multiline, maxLength: 1000),
    ]);
    if (v == null || !mounted) return;
    final d = v['effective_from'] != null ? DateTime.tryParse(v['effective_from']!) : null;
    final today = DateTime.now();
    final future = d != null && DateTime(d.year, d.month, d.day).isAfter(DateTime(today.year, today.month, today.day));
    await _act(() => _api.post('$_base/approve', {
      'decision': 'approve',
      if (future) 'effective_from': DateTime(d.year, d.month, d.day).toUtc().toIso8601String(),
      if (v['comment'] != null) 'comment': v['comment'],
    }));
  }

  Future<void> _rollback() async {
    final r = await askComment(context, title: context.tr('studio.rollback'), required: true, label: context.tr('studio.reason'));
    if (r == null || r.trim().length < 5 || !mounted) return;
    await _act(() => _api.post('$_base/rollback', {'reason': r.trim()}));
  }

  @override
  Widget build(BuildContext context) {
    if (_v == null) return LoadingOrError(error: _error, onRetry: _load);
    final user = context.watch<AppState>().user!;
    final v = _v!;
    final status = '${v['status']}';
    final validation = _validation ?? (v['validation'] as Map?)?.cast<String, dynamic>();
    final buttons = <Widget>[
      if (status == 'DRAFT' && user.can('config.design')) FilledButton.icon(key: const Key('studio-edit'), onPressed: _edit, icon: const Icon(Icons.edit_outlined), label: Text(context.tr('studio.edit'))),
      if (status == 'DRAFT' && user.can('config.design') && v['kind'] == 'CUSTOM_FIELD_SET') OutlinedButton.icon(key: const Key('studio-edit-json'), onPressed: _editJson, icon: const Icon(Icons.data_object), label: Text(context.tr('studio.edit_json'))),
      if (v['kind'] == 'CUSTOM_FIELD_SET' && v['payload'] is Map) OutlinedButton.icon(key: const Key('studio-preview-role'), onPressed: () => previewFieldSet(context, (v['payload'] as Map).cast<String, dynamic>()), icon: const Icon(Icons.visibility_outlined), label: Text(context.tr('studio.preview_role'))),
      OutlinedButton.icon(key: const Key('studio-validate'), onPressed: _validate, icon: const Icon(Icons.fact_check_outlined), label: Text(context.tr('studio.validate'))),
      OutlinedButton.icon(key: const Key('studio-test'), onPressed: _test, icon: const Icon(Icons.science_outlined), label: Text(context.tr('studio.test'))),
      OutlinedButton.icon(key: const Key('studio-diff'), onPressed: _loadDiff, icon: const Icon(Icons.compare_arrows), label: Text(context.tr('studio.diff'))),
      if (status == 'DRAFT' && user.can('config.design')) FilledButton.icon(key: const Key('studio-submit'), onPressed: () => _act(() => _api.post('$_base/submit')), icon: const Icon(Icons.send_outlined), label: Text(context.tr('studio.submit'))),
      if ((status == 'DRAFT' || status == 'IN_REVIEW') && user.can('config.design')) TextButton(key: const Key('studio-withdraw'), onPressed: () => _act(() => _api.post('$_base/withdraw')), child: Text(context.tr('studio.withdraw'))),
      if (status == 'IN_REVIEW' && user.can('config.review')) ...[
        FilledButton.icon(key: const Key('studio-review-pass'), onPressed: () => _review(true), icon: const Icon(Icons.check), label: Text(context.tr('studio.review_pass'))),
        OutlinedButton(key: const Key('studio-review-reject'), onPressed: () => _review(false), child: Text(context.tr('studio.reject'))),
      ],
      if (status == 'REVIEWED' && user.can('config.approve')) ...[
        FilledButton.icon(key: const Key('studio-approve'), onPressed: () => _approve(true), icon: const Icon(Icons.verified_outlined), label: Text(context.tr('studio.approve'))),
        OutlinedButton(key: const Key('studio-approve-reject'), onPressed: () => _approve(false), child: Text(context.tr('studio.reject'))),
      ],
      if (status == 'PUBLISHED' && user.can('config.approve')) OutlinedButton.icon(key: const Key('studio-rollback'), onPressed: _rollback, icon: const Icon(Icons.history), label: Text(context.tr('studio.rollback'))),
    ];
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          IconButton(tooltip: context.tr('common.back'), icon: const Icon(Icons.arrow_back), onPressed: () => context.canPop() ? context.pop() : context.go('/studio')),
          Text(context.tr('studio.version_title', {'code': v['code'] ?? '', 'n': v['version_no']}), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
          Tag(context.tr('studio.status.$status'), status: studioStatusColor(status)),
        ]),
        if (v['change_note'] != null) Padding(padding: const EdgeInsets.only(top: 4), child: Text('${v['change_note']}')),
        const SizedBox(height: 12),
        Wrap(spacing: 8, runSpacing: 8, children: buttons),
        if (status == 'PUBLISHED') Padding(padding: const EdgeInsets.only(top: 4), child: Text(context.tr('studio.rollback_note'), style: Theme.of(context).textTheme.bodySmall)),
        const SizedBox(height: 12),
        if (validation != null) _ValidationCard(validation: validation),
        if (_testResult != null) SectionCard(title: context.tr('studio.test_result'), child: _Code(_pretty.convert(_testResult))),
        if (_diff != null)
          SectionCard(
            title: context.tr('studio.diff'),
            child: LayoutBuilder(builder: (context, c) {
              final cur = _Code(_diff!['current'] == null ? context.tr('studio.none') : _pretty.convert(_diff!['current']));
              final prop = _Code(_pretty.convert(_diff!['proposed']));
              final curCol = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text('${context.tr('studio.current')}${_diff!['compared_to'] != null ? ' (v${_diff!['compared_to']})' : ''}'), cur]);
              final propCol = Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text('${context.tr('studio.proposed')} (v${_diff!['version']})'), prop]);
              return c.maxWidth > 800
                  ? Row(crossAxisAlignment: CrossAxisAlignment.start, children: [Expanded(child: curCol), const SizedBox(width: 12), Expanded(child: propCol)])
                  : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [curCol, const SizedBox(height: 12), propCol]);
            }),
          ),
        SectionCard(title: context.tr('studio.payload'), child: _Code(_pretty.convert(v['payload']))),
      ],
    );
  }
}

class _ValidationCard extends StatelessWidget {
  const _ValidationCard({required this.validation});
  final Map<String, dynamic> validation;

  @override
  Widget build(BuildContext context) {
    final ok = validation['valid'] == true;
    final issues = ((validation['issues'] as List?) ?? []).map((e) => (e as Map).cast<String, dynamic>()).toList();
    return SectionCard(
      title: ok ? context.tr('studio.valid_ok') : context.tr('studio.valid_fail'),
      trailing: Icon(ok ? Icons.check_circle : Icons.error_outline, color: ok ? Colors.green : Colors.redAccent),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        for (final i in issues)
          Padding(
            padding: const EdgeInsets.only(bottom: 4),
            child: Text('${context.tr('studio.issue.${i['level']}')} · ${i['path']}: ${i['message']}', style: TextStyle(color: i['level'] == 'error' ? Colors.redAccent : null)),
          ),
      ]),
    );
  }
}

class _Code extends StatelessWidget {
  const _Code(this.text);
  final String text;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: Theme.of(context).colorScheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(8)),
      child: SelectableText(text, style: const TextStyle(fontFamily: 'monospace', fontSize: 12.5)),
    );
  }
}

// ============================================================ Giám sát Automation

class AutomationRunsTab extends StatefulWidget {
  const AutomationRunsTab({super.key});

  @override
  State<AutomationRunsTab> createState() => _AutomationRunsTabState();
}

class _AutomationRunsTabState extends State<AutomationRunsTab> {
  Map<String, dynamic>? _data;
  Object? _error;
  String? _status;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await _api.get('/config/automation/runs', query: {if (_status != null) 'status': _status}) as Map;
      if (mounted) setState(() => _data = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _retry(String id) async {
    try {
      await _api.post('/config/automation/runs/$id/retry');
      if (mounted) showSnack(context, context.tr('studio.done'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _process() async {
    try {
      final r = await _api.post('/config/automation/process') as Map;
      if (mounted) showSnack(context, context.tr('studio.runs.processed', {'e': r['events'] ?? 0, 's': r['succeeded'] ?? 0, 'f': r['failed'] ?? 0}));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_data == null) return LoadingOrError(error: _error, onRetry: _load);
    final user = context.watch<AppState>().user!;
    final stats = (_data!['stats'] as Map?) ?? {};
    final items = (_data!['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            for (final s in [null, 'PENDING', 'RETRY', 'SUCCEEDED', 'SKIPPED', 'FAILED'])
              ChoiceChip(
                key: Key('runs-filter-${s ?? 'all'}'),
                label: Text(s == null ? context.tr('studio.all') : '${context.tr('studio.run.$s')} (${stats[s] ?? 0})'),
                selected: _status == s,
                onSelected: (_) {
                  setState(() => _status = s);
                  _load();
                },
              ),
            Text(context.tr('studio.runs.pending', {'n': _data!['pending_events'] ?? 0})),
            if (user.can('config.approve')) OutlinedButton.icon(key: const Key('runs-process'), onPressed: _process, icon: const Icon(Icons.play_arrow), label: Text(context.tr('studio.runs.process'))),
          ]),
          const SizedBox(height: 12),
          if (items.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Center(child: Text(context.tr('studio.runs.empty')))),
          for (final r in items)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('run-${r['id']}'),
                title: Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                  Text('${r['rule_name']} (v${r['rule_version']})', style: const TextStyle(fontWeight: FontWeight.w600)),
                  Tag(context.tr('studio.run.${r['status']}'), status: switch ('${r['status']}') { 'SUCCEEDED' => 'ACTIVE', 'FAILED' => 'REJECTED', 'RETRY' => 'RETURNED', 'SKIPPED' => 'CANCELLED', _ => 'SUBMITTED' }),
                ]),
                subtitle: Text([
                  '${r['event']}',
                  context.tr('studio.runs.attempts', {'a': r['attempts'] ?? 0, 'm': r['max_attempts'] ?? 0}),
                  formatDateTime(r['created_at'] as String?),
                  if (r['last_error'] != null) '${r['last_error']}',
                ].join(' · ')),
                trailing: r['status'] == 'FAILED' && user.can('config.approve')
                    ? TextButton(key: Key('run-retry-${r['id']}'), onPressed: () => _retry('${r['id']}'), child: Text(context.tr('studio.runs.retry')))
                    : null,
              ),
            ),
        ],
      ),
    );
  }
}

// ============================================================ Formula tester

class FormulaTesterTab extends StatefulWidget {
  const FormulaTesterTab({super.key});

  @override
  State<FormulaTesterTab> createState() => _FormulaTesterTabState();
}

class _FormulaTesterTabState extends State<FormulaTesterTab> {
  final _expr = TextEditingController(text: 'ROUND(qty * unit_price * 1.1, 0)');
  final _ctx = TextEditingController(text: '{"qty": 3, "unit_price": 125000}');
  Map<String, dynamic>? _result;
  List<String> _functions = const [];

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _loadCatalog();
  }

  @override
  void dispose() {
    _expr.dispose();
    _ctx.dispose();
    super.dispose();
  }

  Future<void> _loadCatalog() async {
    try {
      final r = await _api.get('/config/catalog') as Map;
      if (mounted) setState(() => _functions = ((r['functions'] as List?) ?? []).map((e) => '$e').toList());
    } catch (_) {
      // Danh sách hàm chỉ để tham khảo; lỗi tải không chặn việc tính thử.
    }
  }

  Future<void> _run() async {
    Object? ctx;
    try {
      ctx = _ctx.text.trim().isEmpty ? <String, dynamic>{} : jsonDecode(_ctx.text);
    } catch (_) {
      showSnack(context, context.tr('studio.json_invalid'), error: true);
      return;
    }
    if (ctx is! Map) {
      showSnack(context, context.tr('studio.json_invalid'), error: true);
      return;
    }
    try {
      final r = await _api.post('/config/expressions/evaluate', {'expression': _expr.text, 'context': ctx}) as Map;
      if (mounted) setState(() => _result = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final r = _result;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(context.tr('studio.formula.safe'), style: Theme.of(context).textTheme.bodySmall),
        const SizedBox(height: 12),
        TextField(key: const Key('formula-expr'), controller: _expr, maxLength: 2000, style: const TextStyle(fontFamily: 'monospace'), decoration: InputDecoration(labelText: context.tr('studio.formula.expr'), border: const OutlineInputBorder())),
        const SizedBox(height: 8),
        TextField(key: const Key('formula-ctx'), controller: _ctx, minLines: 2, maxLines: 6, style: const TextStyle(fontFamily: 'monospace'), decoration: InputDecoration(labelText: context.tr('studio.formula.ctx'), border: const OutlineInputBorder())),
        const SizedBox(height: 8),
        Align(alignment: Alignment.centerLeft, child: FilledButton.icon(key: const Key('formula-run'), onPressed: _run, icon: const Icon(Icons.calculate_outlined), label: Text(context.tr('studio.formula.run')))),
        if (r != null) ...[
          const SizedBox(height: 12),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                if (r['ok'] == true)
                  Text(context.tr('studio.formula.value', {'v': jsonEncode(r['value'])}), key: const Key('formula-value'), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16))
                else
                  for (final e in (r['errors'] as List? ?? [])) Text('$e', style: const TextStyle(color: Colors.redAccent)),
                if ((r['refs'] as List?)?.isNotEmpty ?? false) Text(context.tr('studio.formula.refs', {'r': (r['refs'] as List).join(', ')})),
              ]),
            ),
          ),
        ],
        if (_functions.isNotEmpty) ...[
          const SizedBox(height: 16),
          Text(context.tr('studio.formula.functions'), style: Theme.of(context).textTheme.titleSmall),
          const SizedBox(height: 6),
          Wrap(spacing: 6, runSpacing: 6, children: [for (final f in _functions) Chip(label: Text(f, style: const TextStyle(fontFamily: 'monospace', fontSize: 12)))]),
        ],
      ],
    );
  }
}
