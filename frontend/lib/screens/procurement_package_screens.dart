import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

/// Gói mua sắm (Menu 06, Phase MN-5a, REQ-MN-029…034).
/// Gói chỉ tham chiếu gói kế hoạch và PR; mọi số liệu PR, TTMS/PO, hợp đồng, thanh toán đọc từ hồ sơ gốc.
const pkgNatures = ['PROJECT', 'CENTRALIZED', 'CONSOLIDATED', 'STANDARD'];
const pkgStatuses = ['PLANNING', 'IN_PROGRESS', 'ON_HOLD', 'AWAITING_CONTRACT', 'AWAITING_PAYMENT', 'COMPLETED', 'CANCELLED'];
const pkgRisks = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const _groups = ['none', 'department', 'category', 'nature', 'status', 'pic'];

Color _riskColor(String r) => switch (r) {
  'CRITICAL' => Colors.red.shade700,
  'HIGH' => Colors.orange.shade800,
  'MEDIUM' => Colors.amber.shade800,
  _ => Colors.green.shade700,
};

String _pkgTagStatus(String s) => switch (s) {
  'IN_PROGRESS' => 'SUBMITTED',
  'AWAITING_CONTRACT' || 'AWAITING_PAYMENT' => 'ON_HOLD',
  _ => s,
};

class ProcurementPackagesScreen extends StatefulWidget {
  const ProcurementPackagesScreen({super.key, this.initialQuery = const {}});
  final Map<String, String> initialQuery;

  @override
  State<ProcurementPackagesScreen> createState() => _ProcurementPackagesScreenState();
}

class _ProcurementPackagesScreenState extends State<ProcurementPackagesScreen> {
  final _search = TextEditingController();
  String? _nature;
  String? _status;
  String _group = 'none';
  bool _kanban = false;
  List<Map<String, dynamic>>? _items;
  List<(String, String)> _users = [];
  Object? _error;

  ApiClient get _api => context.read<AppState>().api;
  Map<String, String> get _q => widget.initialQuery;

  @override
  void initState() {
    super.initState();
    _nature = _q['nature'];
    _status = _q['status'];
    if (_groups.contains(_q['group'])) _group = _q['group']!;
    _load();
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final state = context.read<AppState>();
      final r = await Future.wait([
        _api.get('/procurement-packages', query: {
          'q': _search.text.trim(),
          'nature': _nature,
          'status': _status,
          'stage': _q['stage'],
          'delayed': _q['delayed'],
          'page_size': 200,
        }),
        if (_users.isEmpty && state.user!.can('user.read') && state.user!.can('package.manage')) _api.get('/users'),
      ]);
      if (!mounted) return;
      setState(() {
        _items = ((r[0] as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        if (r.length > 1) {
          _users = [for (final u in ((r[1] as Map)['items'] as List).cast<Map>()) (u['id'] as String, '${u['full_name']} (${u['username']})')];
        }
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  String get _title {
    if (_q['delayed'] == 'true') return context.tr('pg.title.DELAYED');
    if (_q['stage'] != null) return context.tr('pg.title.${_q['stage']}');
    if (_q['status'] == 'COMPLETED') return context.tr('pg.title.COMPLETED');
    if (_q['nature'] != null && _q['nature'] != 'STANDARD') return context.tr('pg.title.${_q['nature']}');
    return context.tr('pg.title');
  }

  Future<void> _create() async {
    final v = await showFormDialog(context, title: context.tr('pg.create'), fields: packageFields(context, null, _users));
    if (v == null || !mounted) return;
    try {
      final r = await _api.post('/procurement-packages', packageBody(v)) as Map;
      if (!mounted) return;
      showSnack(context, context.tr('common.saved'));
      context.go('/procurement-packages/${r['id']}');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  String _groupKey(Map<String, dynamic> g) => switch (_group) {
    'department' => g['requesting_department_code'] != null ? '${g['requesting_department_code']} · ${g['requesting_department_name']}' : '',
    'category' => g['category_code'] != null ? '${g['category_code']} · ${g['category_name']}' : '',
    'nature' => context.tr('pg.nature.${g['nature']}'),
    'status' => context.tr('pg.st.${g['status']}'),
    'pic' => (g['pic_name'] as String?) ?? '',
    _ => '',
  };

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final state = context.watch<AppState>();
    final groups = <String, List<Map<String, dynamic>>>{};
    for (final g in _items!) {
      groups.putIfAbsent(_groupKey(g), () => []).add(g);
    }
    final keys = groups.keys.toList()..sort();
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Wrap(
            spacing: 12,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(_title, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              SizedBox(
                width: 260,
                child: TextField(
                  key: const Key('pg-search'),
                  controller: _search,
                  decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: context.tr('pg.search'), isDense: true),
                  onSubmitted: (_) => _load(),
                ),
              ),
              DropdownButton<String?>(
                value: _nature,
                hint: Text(context.tr('pg.nature')),
                items: [
                  DropdownMenuItem<String?>(value: null, child: Text('${context.tr('pg.nature')}: ${context.tr('common.all')}')),
                  for (final n in pkgNatures) DropdownMenuItem<String?>(value: n, child: Text(context.tr('pg.nature.$n'))),
                ],
                onChanged: (v) {
                  setState(() => _nature = v);
                  _load();
                },
              ),
              DropdownButton<String?>(
                value: _status,
                hint: Text(context.tr('pg.status')),
                items: [
                  DropdownMenuItem<String?>(value: null, child: Text('${context.tr('pg.status')}: ${context.tr('common.all')}')),
                  for (final s in pkgStatuses) DropdownMenuItem<String?>(value: s, child: Text(context.tr('pg.st.$s'))),
                ],
                onChanged: (v) {
                  setState(() => _status = v);
                  _load();
                },
              ),
              DropdownButton<String>(
                key: const Key('pg-group'),
                value: _group,
                items: [for (final g in _groups) DropdownMenuItem(value: g, child: Text('${context.tr('pg.group')}: ${context.tr('pg.group.$g')}'))],
                onChanged: (v) => setState(() => _group = v ?? 'none'),
              ),
              SegmentedButton<bool>(
                segments: [
                  ButtonSegment(value: false, icon: const Icon(Icons.table_rows_outlined), label: Text(context.tr('pg.view.table'))),
                  ButtonSegment(value: true, icon: const Icon(Icons.view_kanban_outlined), label: Text(context.tr('pg.view.kanban'))),
                ],
                selected: {_kanban},
                onSelectionChanged: (s) => setState(() => _kanban = s.first),
              ),
              if (state.user!.can('package.manage'))
                FilledButton.icon(key: const Key('pg-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('pg.create'))),
            ],
          ),
          const SizedBox(height: 4),
          Text(context.tr('pg.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 12),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('pg.empty'))),
          if (_items!.isNotEmpty && _kanban) _KanbanBoard(items: _items!),
          if (_items!.isNotEmpty && !_kanban)
            for (final k in keys) ...[
              if (_group != 'none')
                Padding(
                  padding: const EdgeInsets.fromLTRB(4, 12, 4, 6),
                  child: Text('${k.isEmpty ? context.tr('pg.none') : k} · ${context.tr('pg.group.count', {'n': groups[k]!.length})}',
                      style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700)),
                ),
              for (final g in groups[k]!) PackageCard(g: g),
            ],
        ],
      ),
    );
  }
}

/// Thẻ tóm tắt một gói (dùng ở danh sách và Kanban).
class PackageCard extends StatelessWidget {
  const PackageCard({super.key, required this.g, this.compact = false});
  final Map<String, dynamic> g;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final lang = context.read<AppState>().locale.languageCode;
    final fin = g['financials'] as Map?;
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: ListTile(
        key: Key('pg-${g['code']}'),
        onTap: () => context.go('/procurement-packages/${g['id']}'),
        title: Text('${g['code']} · ${g['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text([
          '${g['requesting_department_code']} · ${context.tr('pg.nature.${g['nature']}')}',
          if (g['pic_name'] != null) 'PIC: ${g['pic_name']}',
          if (!compact && g['planned_completion_date'] != null) '${context.tr('pg.planned_completion')}: ${formatDate(g['planned_completion_date'] as String?)}',
          '${g['progress_pct']}%',
          if (!compact) context.tr('pg.counts', {'plans': g['plan_count'] ?? 0, 'prs': g['pr_count'] ?? 0}),
          if (fin != null) '${context.tr('pg.fin.committed')}: ${compactVnd('${fin['committed_vnd']}', lang)} / ${compactVnd('${fin['approved_budget_vnd']}', lang)}',
        ].join(' · ')),
        trailing: Wrap(
          spacing: 6,
          runSpacing: 4,
          children: [
            if (g['is_delayed'] == true) Tag(context.tr('pg.delayed'), status: 'REJECTED'),
            if (!compact) Tag(context.tr('pg.st.${g['status']}'), status: _pkgTagStatus('${g['status']}')),
            Icon(Icons.flag, size: 18, color: _riskColor('${g['risk_level']}'), semanticLabel: context.tr('pg.risk.${g['risk_level']}')),
          ],
        ),
      ),
    );
  }
}

class _KanbanBoard extends StatelessWidget {
  const _KanbanBoard({required this.items});
  final List<Map<String, dynamic>> items;

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final s in pkgStatuses.where((s) => s != 'CANCELLED' || items.any((g) => g['status'] == s)))
            Container(
              key: Key('pg-col-$s'),
              width: 300,
              margin: const EdgeInsets.only(right: 12),
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.5), borderRadius: BorderRadius.circular(8)),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Padding(
                    padding: const EdgeInsets.all(4),
                    child: Text('${context.tr('pg.st.$s')} (${items.where((g) => g['status'] == s).length})', style: const TextStyle(fontWeight: FontWeight.w700)),
                  ),
                  for (final g in items.where((g) => g['status'] == s)) PackageCard(g: g, compact: true),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// Trường của hộp thoại tạo / sửa gói.
List<FieldSpec> packageFields(BuildContext context, Map<String, dynamic>? g, List<(String, String)> users) {
  final state = context.read<AppState>();
  final lang = state.locale.languageCode;
  final m = state.master ?? const {};
  final showMoney = g == null ? state.user!.can('pr.view_financial') : g['can_view_financial'] == true;
  List<(String, String)> opt(String key) => masterOptions((m[key] as List?) ?? const [], lang);
  return [
    FieldSpec('name', context.tr('pg.name'), required: true, initial: g?['name'] as String?),
    FieldSpec('nature', context.tr('pg.nature'), type: FieldType.select, required: true, initial: (g?['nature'] as String?) ?? 'STANDARD',
        options: [for (final n in pkgNatures) (n, context.tr('pg.nature.$n'))]),
    FieldSpec('package_type', context.tr('pg.package_type'), type: FieldType.select, initial: g?['package_type'] as String?,
        options: masterOptions((m['package_types'] as List?) ?? const [], lang, valueKey: 'code')),
    FieldSpec('fiscal_year', context.tr('pg.fiscal_year'), type: FieldType.number, initial: (g?['fiscal_year'] ?? DateTime.now().year).toString()),
    FieldSpec('requesting_department_id', context.tr('pg.requesting_unit'), type: FieldType.select,
        initial: g?['requesting_department_id'] as String?, options: opt('departments')),
    FieldSpec('project_id', context.tr('pg.project'), type: FieldType.select, initial: g?['project_id'] as String?, options: opt('projects')),
    FieldSpec('project_board', context.tr('pg.project_board'), maxLength: 200, initial: g?['project_board'] as String?),
    FieldSpec('category_id', context.tr('pg.category'), type: FieldType.select, initial: g?['category_id'] as String?, options: opt('categories')),
    FieldSpec('expense_type', context.tr('pg.expense_type'), type: FieldType.select, initial: g?['expense_type'] as String?,
        options: const [('CAPEX', 'CAPEX'), ('OPEX', 'OPEX')]),
    FieldSpec('in_plan', context.tr('pg.in_plan'), type: FieldType.select, initial: '${g?['in_plan'] ?? true}',
        options: [('true', context.tr('pg.in_plan.true')), ('false', context.tr('pg.in_plan.false'))]),
    if (users.isNotEmpty) ...[
      FieldSpec('procurement_manager_id', context.tr('pg.manager'), type: FieldType.select, initial: g?['procurement_manager_id'] as String?, options: users),
      FieldSpec('pic_id', context.tr('pg.pic'), type: FieldType.select, initial: g?['pic_id'] as String?, options: users),
    ],
    if (showMoney) FieldSpec('contingency_vnd', context.tr('pg.contingency'), type: FieldType.number, initial: g?['contingency_vnd']?.toString()),
    FieldSpec('planned_start_date', context.tr('pg.planned_start'), type: FieldType.date, initial: g?['planned_start_date'] as String?),
    FieldSpec('planned_completion_date', context.tr('pg.planned_completion'), type: FieldType.date, initial: g?['planned_completion_date'] as String?),
    FieldSpec('required_golive_date', context.tr('pg.golive'), type: FieldType.date, initial: g?['required_golive_date'] as String?),
    if (g != null) ...[
      FieldSpec('actual_start_date', context.tr('pg.actual_start'), type: FieldType.date, initial: g['actual_start_date'] as String?),
      FieldSpec('actual_completion_date', context.tr('pg.actual_completion'), type: FieldType.date, initial: g['actual_completion_date'] as String?),
      FieldSpec('progress_pct', context.tr('pg.progress'), type: FieldType.number, initial: '${g['progress_pct'] ?? 0}'),
      FieldSpec('status', context.tr('pg.status'), type: FieldType.select, required: true, initial: g['status'] as String?,
          options: [for (final s in pkgStatuses) (s, context.tr('pg.st.$s'))]),
    ],
    FieldSpec('sla_days', context.tr('pg.sla_days'), type: FieldType.number, initial: g?['sla_days']?.toString()),
    FieldSpec('risk_level', context.tr('pg.risk'), type: FieldType.select, initial: (g?['risk_level'] as String?) ?? 'LOW',
        options: [for (final r in pkgRisks) (r, context.tr('pg.risk.$r'))]),
    FieldSpec('scope', context.tr('pg.scope'), type: FieldType.multiline, maxLength: 5000, initial: g?['scope'] as String?),
    FieldSpec('remarks', context.tr('pg.remarks'), type: FieldType.multiline, maxLength: 5000, initial: g?['remarks'] as String?),
  ];
}

/// Chuyển giá trị hộp thoại sang thân request (số, boolean). Trường trống của gói mới thì bỏ qua.
Map<String, dynamic> packageBody(Map<String, String> v) {
  final out = <String, dynamic>{};
  for (final e in v.entries) {
    final val = e.value.trim();
    switch (e.key) {
      case 'fiscal_year' || 'progress_pct' || 'sla_days':
        out[e.key] = val.isEmpty ? null : int.tryParse(val);
      case 'in_plan':
        out[e.key] = val == 'true';
      case 'contingency_vnd':
        out[e.key] = val.isEmpty ? '0' : val;
      default:
        out[e.key] = val.isEmpty ? null : val;
    }
  }
  if (out['fiscal_year'] == null) out.remove('fiscal_year');
  if (out['progress_pct'] == null) out.remove('progress_pct');
  return out;
}

class PackageDetailScreen extends StatefulWidget {
  const PackageDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<PackageDetailScreen> createState() => _PackageDetailScreenState();
}

class _PackageDetailScreenState extends State<PackageDetailScreen> {
  Map<String, dynamic>? _g;
  List<(String, String)> _users = [];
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
      final state = context.read<AppState>();
      final r = await _api.get('/procurement-packages/${widget.id}') as Map;
      if (r['can_manage'] == true && _users.isEmpty && state.user!.can('user.read')) {
        final u = await _api.get('/users') as Map;
        _users = [for (final x in (u['items'] as List).cast<Map>()) (x['id'] as String, '${x['full_name']} (${x['username']})')];
      }
      if (mounted) setState(() => _g = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _call(Future<dynamic> Function() f) async {
    try {
      final r = await f();
      if (!mounted) return;
      showSnack(context, context.tr('common.saved'));
      if (r is Map && r['id'] == widget.id) {
        setState(() => _g = r.cast<String, dynamic>());
      } else {
        await _load();
      }
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _edit() async {
    final g = _g!;
    final v = await showFormDialog(context, title: context.tr('pg.edit'), fields: packageFields(context, g, _users));
    if (v == null || !mounted) return;
    await _call(() => _api.patch('/procurement-packages/${widget.id}', {...packageBody(v), 'version': g['version']}));
  }

  Future<void> _link(String kind) async {
    final picked = await showDialog<String>(
      context: context,
      builder: (_) => _PickDialog(
        title: context.tr(kind == 'plans' ? 'pg.link_plan' : 'pg.link_pr'),
        fetch: (q) async {
          final r = await _api.get(kind == 'plans' ? '/plans' : '/prs', query: {'q': q, 'page_size': 30}) as Map;
          return [
            for (final x in (r['items'] as List).cast<Map>())
              (x['id'] as String, '${x['code']} · ${x['name'] ?? x['title']}${x['parent_id'] != null ? ' (PR con)' : ''}'),
          ];
        },
      ),
    );
    if (picked == null || !mounted) return;
    await _call(() => _api.put('/procurement-packages/${widget.id}/$kind/$picked', {}));
  }

  Future<void> _unlink(String kind, String id, String code) async {
    if (!await confirmDialog(context, context.tr('pg.unlink_confirm', {'code': code})) || !mounted) return;
    await _call(() => _api.delete('/procurement-packages/${widget.id}/$kind/$id'));
  }

  @override
  Widget build(BuildContext context) {
    final g = _g;
    if (g == null) return LoadingOrError(error: _error, onRetry: _load);
    final manage = g['can_manage'] == true;
    final tabs = <(String, Widget)>[
      (context.tr('pg.tab.overview'), _overview(g)),
      (context.tr('pg.tab.budget'), _plans(g, manage)),
      (context.tr('pg.tab.prs'), _prs(g, manage)),
      (context.tr('pg.tab.goods'), _goods(g)),
      (context.tr('pg.tab.rfx'), _rfx(g)),
      (context.tr('pg.tab.ttms'), _ttms(g)),
      (context.tr('pg.tab.vendors'), _vendors(g)),
      (context.tr('pg.tab.contracts'), _contracts(g)),
      (context.tr('pg.tab.history'), _history(g)),
    ];
    return DefaultTabController(
      length: tabs.length,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Wrap(
              spacing: 12,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                IconButton(onPressed: () => context.go('/procurement-packages'), icon: const Icon(Icons.arrow_back), tooltip: context.tr('pg.title')),
                Text('${g['code']} · ${g['name']}', style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
                Tag(context.tr('pg.st.${g['status']}'), status: _pkgTagStatus('${g['status']}')),
                if (g['is_delayed'] == true) Tag(context.tr('pg.delayed'), status: 'REJECTED'),
                if (manage) ...[
                  OutlinedButton.icon(key: const Key('pg-edit'), onPressed: _edit, icon: const Icon(Icons.edit_outlined), label: Text(context.tr('pg.edit'))),
                  OutlinedButton.icon(key: const Key('pg-link-plan'), onPressed: () => _link('plans'), icon: const Icon(Icons.link), label: Text(context.tr('pg.link_plan'))),
                  OutlinedButton.icon(key: const Key('pg-link-pr'), onPressed: () => _link('prs'), icon: const Icon(Icons.link), label: Text(context.tr('pg.link_pr'))),
                ],
              ],
            ),
          ),
          TabBar(isScrollable: true, tabAlignment: TabAlignment.start, tabs: [for (final t in tabs) Tab(text: t.$1)]),
          Expanded(child: TabBarView(children: [for (final t in tabs) t.$2])),
        ],
      ),
    );
  }

  String _money(Object? v) => v == null ? '—' : formatMoney('$v', 'VND', context.read<AppState>().locale.languageCode);

  Widget _kv(String k, Object? v) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 3),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(width: 220, child: Text(k, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant))),
        Expanded(child: Text(v == null || '$v'.isEmpty ? '—' : '$v')),
      ],
    ),
  );

  Widget _tab(List<Widget> children) => ListView(padding: const EdgeInsets.all(16), children: children);

  Widget _hidden(Map<String, dynamic>? box) {
    final n = (box?['hidden'] as num?) ?? 0;
    return n > 0 ? Padding(padding: const EdgeInsets.only(top: 8), child: Text(context.tr('pg.hidden', {'n': n}), style: const TextStyle(fontStyle: FontStyle.italic))) : const SizedBox.shrink();
  }

  Widget _overview(Map<String, dynamic> g) {
    final fin = g['financials'] as Map?;
    String names(List? xs, String k) => (xs ?? const []).map((e) => (e as Map)[k]).join(', ');
    return _tab([
      SectionCard(
        title: context.tr('pg.fin.title'),
        child: fin == null
            ? Text(context.tr('pg.fin.hidden'), key: const Key('pg-fin-hidden'))
            : Column(
                key: const Key('pg-fin'),
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _kv(context.tr('pg.fin.approved'), _money(fin['approved_budget_vnd'])),
                  _kv(context.tr('pg.fin.contingency'), _money(fin['contingency_vnd'])),
                  _kv(context.tr('pg.fin.allocated'), _money(fin['allocated_vnd'])),
                  _kv(context.tr('pg.fin.unallocated'), _money(fin['unallocated_vnd'])),
                  if ('${fin['unallocated_vnd']}'.startsWith('-'))
                    Text(context.tr('pg.fin.over_allocated'), key: const Key('pg-over'), style: TextStyle(color: Theme.of(context).colorScheme.error)),
                  _kv(context.tr('pg.fin.in_approval'), _money(fin['in_approval_vnd'])),
                  _kv(context.tr('pg.fin.committed'), _money(fin['committed_vnd'])),
                  _kv(context.tr('pg.fin.ordered'), _money(fin['ordered_vnd'])),
                  _kv(context.tr('pg.fin.paid'), _money(fin['paid_vnd'])),
                  _kv(context.tr('pg.fin.remaining'), _money(fin['remaining_vnd'])),
                  if (fin['remaining_vnd'] == null) Text(context.tr('pg.fin.no_plan'), style: const TextStyle(fontStyle: FontStyle.italic)),
                  const SizedBox(height: 6),
                  Text(context.tr('pg.fin.note', {'prs': fin['pr_count'], 'counted': fin['pr_counted']})),
                ],
              ),
      ),
      const SizedBox(height: 12),
      SectionCard(
        title: context.tr('pg.tab.overview'),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          _kv(context.tr('pg.nature'), context.tr('pg.nature.${g['nature']}')),
          _kv(context.tr('pg.package_type'), g['package_type_name']),
          _kv(context.tr('pg.fiscal_year'), g['fiscal_year']),
          _kv(context.tr('pg.project'), g['project_code'] != null ? '${g['project_code']} · ${g['project_name']}' : null),
          _kv(context.tr('pg.project_board'), g['project_board']),
          _kv(context.tr('pg.project_owner'), g['project_owner_name']),
          _kv(context.tr('pg.requesting_unit'), '${g['requesting_department_code']} · ${g['requesting_department_name']}'),
          _kv(context.tr('pg.budget_owner'), g['budget_owner_department_code']),
          _kv(context.tr('pg.participating_units'), names(g['participating_departments'] as List?, 'code')),
          _kv(context.tr('pg.beneficiary_units'), names(g['beneficiary_departments'] as List?, 'code')),
          _kv(context.tr('pg.category'), g['category_code'] != null ? '${g['category_code']} · ${g['category_name']}' : null),
          _kv(context.tr('pg.expense_type'), g['expense_type']),
          _kv(context.tr('pg.in_plan'), context.tr('pg.in_plan.${g['in_plan']}')),
          _kv(context.tr('pg.manager'), g['procurement_manager_name']),
          _kv(context.tr('pg.pic'), g['pic_name']),
          _kv(context.tr('pg.purchasers'), names(g['purchasers'] as List?, 'full_name')),
          _kv(context.tr('pg.planned_start'), formatDate(g['planned_start_date'] as String?)),
          _kv(context.tr('pg.actual_start'), formatDate(g['actual_start_date'] as String?)),
          _kv(context.tr('pg.planned_completion'), formatDate(g['planned_completion_date'] as String?)),
          _kv(context.tr('pg.actual_completion'), formatDate(g['actual_completion_date'] as String?)),
          _kv(context.tr('pg.golive'), formatDate(g['required_golive_date'] as String?)),
          _kv(context.tr('pg.progress'), '${g['progress_pct']}%'),
          _kv(context.tr('pg.sla_days'), g['sla_days']),
          _kv(context.tr('pg.risk'), context.tr('pg.risk.${g['risk_level']}')),
          _kv(context.tr('pg.scope'), g['scope']),
          _kv(context.tr('pg.remarks'), g['remarks']),
        ]),
      ),
      const SizedBox(height: 12),
      Text(context.tr('pg.limits'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
    ]);
  }

  Widget _plans(Map<String, dynamic> g, bool manage) {
    final box = (g['plans'] as Map).cast<String, dynamic>();
    final items = (box['items'] as List).cast<Map>();
    return _tab([
      for (final p in items)
        Card(
          child: ListTile(
            key: Key('pg-plan-${p['code']}'),
            title: Text('${p['code']} · ${p['name']}'),
            subtitle: Text([
              '${p['department_code']} · ${p['fiscal_year']}',
              if (p['budget_code'] != null) p['budget_code'],
              context.label('${p['status']}'),
              if (p['approved_amount_vnd'] != null) _money(p['approved_amount_vnd']),
            ].join(' · ')),
            trailing: manage
                ? IconButton(icon: const Icon(Icons.link_off), tooltip: context.tr('pg.unlink'), onPressed: () => _unlink('plans', p['id'] as String, '${p['code']}'))
                : null,
          ),
        ),
      if (items.isEmpty) Text(context.tr('pg.pick_empty')),
      _hidden(box),
    ]);
  }

  Widget _prs(Map<String, dynamic> g, bool manage) {
    final box = (g['prs'] as Map).cast<String, dynamic>();
    final items = (box['items'] as List).cast<Map>();
    return _tab([
      for (final p in items)
        Card(
          margin: EdgeInsets.only(bottom: 8, left: p['parent_id'] != null ? 32 : 0),
          child: ListTile(
            key: Key('pg-pr-${p['code']}'),
            onTap: () => context.go('/prs/${p['id']}'),
            leading: Icon(p['parent_id'] != null ? Icons.subdirectory_arrow_right : Icons.description_outlined),
            title: Text('${p['code']} · ${p['title']}'),
            subtitle: Text([
              if (p['ttns_no'] != null) '${context.tr('pg.pr.ttns')}: ${p['ttns_no']}',
              if (p['pr_no'] != null) '${context.tr('pg.pr.no')}: ${p['pr_no']}',
              '${p['department_code']}',
              if (p['pic_name'] != null) 'PIC: ${p['pic_name']}',
              if (p['ttns_approved_date'] != null) '${context.tr('pg.pr.approved')}: ${formatDate(p['ttns_approved_date'] as String?)}',
              if (p['received_date'] != null) '${context.tr('pg.pr.received')}: ${formatDate(p['received_date'] as String?)}',
              if (p['assigned_at'] != null) '${context.tr('pg.pr.assigned')}: ${formatDate(p['assigned_at'] as String?)}',
              if (p['budget_amount_vnd'] != null) '${context.tr('pg.pr.budget')}: ${_money(p['budget_amount_vnd'])}',
              p['linked'] == true ? context.tr('pg.pr.linked') : context.tr('pg.pr.via'),
              if (p['counted'] != true) context.tr('pg.pr.not_counted'),
            ].join(' · ')),
            trailing: Wrap(spacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
              StatusChip('${p['status']}', dense: true),
              if (manage && p['linked'] == true)
                IconButton(icon: const Icon(Icons.link_off), tooltip: context.tr('pg.unlink'), onPressed: () => _unlink('prs', p['id'] as String, '${p['code']}')),
            ]),
          ),
        ),
      if (items.isEmpty) Text(context.tr('pg.pick_empty')),
      _hidden(box),
    ]);
  }

  Widget _goods(Map<String, dynamic> g) {
    final lines = (g['lines'] as List).cast<Map>();
    return _tab([
      for (final l in lines)
        ListTile(
          dense: true,
          title: Text('${l['pr_code']} · ${l['line_no']}. ${l['item_name']}'),
          subtitle: Text([
            '${l['quantity']} ${l['uom'] ?? ''}',
            if (l['brand'] != null) l['brand'],
            if (l['model'] != null) l['model'],
            if (l['sku'] != null) 'SKU ${l['sku']}',
            if (l['est_unit_price'] != null) _money(l['est_unit_price']),
            if (l['est_amount_vnd'] != null) '= ${_money(l['est_amount_vnd'])}',
          ].join(' · ')),
        ),
      if (lines.isEmpty) Text(context.tr('pg.pick_empty')),
    ]);
  }

  Widget _rfx(Map<String, dynamic> g) {
    final items = (g['rfx'] as List).cast<Map>();
    return _tab([
      for (final r in items)
        Card(
          child: ListTile(
            onTap: () => context.go('/rfqs/${r['id']}'),
            title: Text('${r['code']} · ${r['title']}'),
            subtitle: Text(['${r['kind']}', '${r['pr_code']}', if (r['awarded_vendor_name'] != null) r['awarded_vendor_name']].join(' · ')),
            trailing: StatusChip('${r['status']}', dense: true),
          ),
        ),
      if (items.isEmpty) Text(context.tr('pg.pick_empty')),
    ]);
  }

  Widget _ttms(Map<String, dynamic> g) {
    final box = (g['ttms'] as Map).cast<String, dynamic>();
    final items = (box['items'] as List).cast<Map>();
    return _tab([
      for (final t in items)
        Card(
          child: ListTile(
            title: Text('${t['code']} · ${t['title']}'),
            subtitle: Text([
              if (t['approved_at'] != null) formatDate(t['approved_at'] as String?),
              if (t['package_vnd'] != null) '${context.tr('pg.package_share')}: ${_money(t['package_vnd'])} / ${_money(t['total_vnd'])}',
            ].join(' · ')),
            trailing: Tag(context.label('${t['status']}'), status: '${t['status']}'),
          ),
        ),
      if (items.isEmpty) Text(context.tr('pg.pick_empty')),
      _hidden(box),
    ]);
  }

  Widget _vendors(Map<String, dynamic> g) {
    final items = (g['vendors'] as List).cast<Map>();
    return _tab([
      for (final v in items) ListTile(leading: const Icon(Icons.storefront_outlined), title: Text('${v['name']}'), subtitle: Text(context.tr('pg.vendor.${v['source']}'))),
      if (items.isEmpty) Text(context.tr('pg.pick_empty')),
    ]);
  }

  Widget _contracts(Map<String, dynamic> g) {
    final box = (g['contracts'] as Map).cast<String, dynamic>();
    final items = (box['items'] as List).cast<Map>();
    final pays = (g['payments'] as List).cast<Map>();
    return _tab([
      for (final c in items)
        Card(
          child: ListTile(
            title: Text('${c['code']}${c['contract_no'] != null ? ' (${c['contract_no']})' : ''} · ${c['title']}'),
            subtitle: Text([
              '${c['vendor_name']}',
              if (c['effective_date'] != null) '${formatDate(c['effective_date'] as String?)} › ${formatDate(c['expiry_date'] as String?)}',
              if (c['package_vnd'] != null) '${context.tr('pg.package_share')}: ${_money(c['package_vnd'])} / ${_money(c['total_vnd'])}',
            ].join(' · ')),
            trailing: Tag(context.label('${c['status']}'), status: '${c['status']}'),
          ),
        ),
      if (items.isEmpty) Text(context.tr('pg.pick_empty')),
      _hidden(box),
      if (pays.isNotEmpty) ...[
        const SizedBox(height: 12),
        Text(context.tr('pg.payments'), style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
        for (final m in pays)
          ListTile(
            dense: true,
            title: Text('${m['contract_code']} · ${m['seq']}. ${m['description']}'),
            subtitle: Text([
              formatDate(m['planned_date'] as String?),
              if (m['planned_total_vnd'] != null) _money(m['planned_total_vnd']),
              if (m['paid_vnd'] != null) '${context.tr('pg.paid')} ${_money(m['paid_vnd'])}',
            ].join(' · ')),
          ),
      ],
    ]);
  }

  Widget _history(Map<String, dynamic> g) {
    final items = (g['history'] as List).cast<Map>();
    return _tab([
      for (final h in items)
        ListTile(dense: true, leading: const Icon(Icons.history), title: Text('${h['action']}'), subtitle: Text('${formatDateTime(h['occurred_at'] as String?)} · ${h['actor_username'] ?? ''}')),
    ]);
  }
}

/// Hộp thoại chọn một hồ sơ để liên kết (tìm theo mã / tên).
class _PickDialog extends StatefulWidget {
  const _PickDialog({required this.title, required this.fetch});
  final String title;
  final Future<List<(String, String)>> Function(String q) fetch;

  @override
  State<_PickDialog> createState() => _PickDialogState();
}

class _PickDialogState extends State<_PickDialog> {
  final _q = TextEditingController();
  List<(String, String)>? _items;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _run();
  }

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  Future<void> _run() async {
    try {
      final r = await widget.fetch(_q.text.trim());
      if (mounted) setState(() => _items = r);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.title),
      content: SizedBox(
        width: 520,
        height: 420,
        child: Column(children: [
          TextField(
            key: const Key('pg-pick-search'),
            controller: _q,
            autofocus: true,
            decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: context.tr('pg.pick_search'), isDense: true),
            onSubmitted: (_) => _run(),
          ),
          const SizedBox(height: 8),
          Expanded(
            child: _items == null
                ? LoadingOrError(error: _error, onRetry: _run)
                : _items!.isEmpty
                    ? Center(child: Text(context.tr('pg.pick_empty')))
                    : ListView(children: [
                        for (final it in _items!) ListTile(dense: true, title: Text(it.$2), onTap: () => Navigator.of(context).pop(it.$1)),
                      ]),
          ),
        ]),
      ),
      actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.cancel')))],
    );
  }
}
