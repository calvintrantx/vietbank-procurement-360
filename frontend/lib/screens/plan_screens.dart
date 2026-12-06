import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

const _planStatuses = ['DRAFT', 'UNIT_REVIEW', 'SUBMITTED', 'APPROVED', 'DEFERRED', 'CANCELLED', 'CARRIED_FORWARD', 'CLOSED'];

/// Hành động hợp lệ theo trạng thái hạng mục kế hoạch: (hành động, quyền cần có).
List<(String, String)> planActionsFor(String status) => switch (status) {
  'DRAFT' => [('submit', 'plan.update')],
  'UNIT_REVIEW' => [('unit_confirm', 'plan.unit_confirm'), ('unit_return', 'plan.unit_confirm')],
  'SUBMITTED' => [('approve', 'plan.approve'), ('return', 'plan.approve')],
  'APPROVED' => [('close', 'plan.approve')],
  'CLOSED' => [('reopen', 'plan.approve')],
  _ => [],
};

class PlansScreen extends StatefulWidget {
  const PlansScreen({super.key, this.openId});

  /// Mở sẵn hồ sơ khi vào từ drill-down của Dashboard / Báo cáo (`?open=<id>`).
  final String? openId;

  @override
  State<PlansScreen> createState() => _PlansScreenState();
}

class _PlansScreenState extends State<PlansScreen> {
  int _year = DateTime.now().year;
  String? _status;
  final _search = TextEditingController();
  List<Map<String, dynamic>>? _items;
  Map<String, dynamic>? _summary;
  Map<String, dynamic>? _master;
  List<Map<String, dynamic>> _budgets = const [];
  Object? _error;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load().then((_) {
      if (widget.openId != null && mounted) _open({'id': widget.openId!});
    });
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final q = {'year': _year, 'page_size': 200, if (_status != null) 'status': _status, if (_search.text.trim().isNotEmpty) 'q': _search.text.trim()};
      final results = await Future.wait([
        _api.get('/plans', query: q),
        _api.get('/plans/summary', query: {'year': _year}),
        // Danh sách ngân sách gốc chỉ dùng cho ô chọn; lỗi tải không chặn màn hình kế hoạch.
        _api.get('/budgets', query: {'year': _year, 'page_size': 500}).catchError((_) => <String, dynamic>{'items': <dynamic>[]}),
        if (_master == null) _api.get('/master/all'),
      ]);
      if (!mounted) return;
      setState(() {
        _items = ((results[0] as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _summary = (results[1] as Map).cast<String, dynamic>();
        _budgets = ((results[2] as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).where((b) => b['status'] != 'CLOSED').toList();
        if (results.length > 3) _master = (results[3] as Map).cast<String, dynamic>();
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  String _vnd(Object? v) => v == null ? '—' : formatMoney('$v', 'VND', context.read<AppState>().locale.languageCode);

  List<FieldSpec> _fields(Map<String, dynamic>? p) {
    final lang = context.read<AppState>().locale.languageCode;
    final m = _master!;
    return [
      FieldSpec('name', context.tr('plan.name'), required: true, initial: p?['name'] as String?),
      FieldSpec('expense_type', context.tr('plan.expense_type'), type: FieldType.select, required: true, initial: (p?['expense_type'] as String?) ?? 'CAPEX', options: const [('CAPEX', 'CAPEX'), ('OPEX', 'OPEX')]),
      FieldSpec('department_id', context.tr('plan.department'), type: FieldType.select, required: true, initial: p?['department_id'] as String?, options: masterOptions(m['departments'] as List, lang)),
      FieldSpec('category_id', context.tr('plan.category'), type: FieldType.select, initial: p?['category_id'] as String?, options: masterOptions(m['categories'] as List, lang)),
      FieldSpec('purchase_type', context.tr('plan.purchase_type'), type: FieldType.select, initial: p?['purchase_type'] as String?, options: masterOptions(m['purchase_types'] as List, lang, valueKey: 'code')),
      FieldSpec('plan_type', context.tr('plan.plan_type'), type: FieldType.select, initial: (p?['plan_type'] as String?) ?? 'PLANNED', options: [('PLANNED', context.label('PLANNED')), ('ADDITIONAL', context.label('ADDITIONAL'))]),
      if (_budgets.isNotEmpty)
        FieldSpec('budget_id', context.tr('plan.budget_master'), type: FieldType.select, initial: p?['budget_id'] as String?, options: [for (final b in _budgets) (b['id'] as String, '${b['code']} · ${b['name']}')]),
      FieldSpec('proposed_amount', context.tr('plan.proposed_amount'), type: FieldType.money, required: true, initial: p?['proposed_amount']?.toString()),
      FieldSpec('planned_submit_month', context.tr('plan.submit_month'), type: FieldType.number, initial: p?['planned_submit_month']?.toString()),
      FieldSpec('justification', context.tr('plan.justification'), type: FieldType.multiline, required: true, maxLength: 1000, initial: p?['justification'] as String?),
    ];
  }

  Map<String, dynamic> _body(Map<String, String> v) => {
    ...v,
    if (v['planned_submit_month'] != null) 'planned_submit_month': int.tryParse(v['planned_submit_month']!),
  };

  Future<void> _create() async {
    final v = await showFormDialog(context, title: context.tr('plan.create'), fields: _fields(null));
    if (v == null || !mounted) return;
    try {
      await _api.post('/plans', {'fiscal_year': _year, ..._body(v)});
      if (mounted) showSnack(context, context.tr('plan.created'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _open(Map<String, dynamic> row) async {
    final changed = await showDialog<bool>(
      context: context,
      builder: (_) => _PlanDialog(id: row['id'] as String, fieldsBuilder: _fields, bodyBuilder: _body),
    );
    if (changed == true) await _load();
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null || _master == null) return LoadingOrError(error: _error, onRetry: _load);
    final user = context.watch<AppState>().user!;
    final s = _summary ?? const {};
    final scheme = Theme.of(context).colorScheme;
    final years = [for (var y = DateTime.now().year - 3; y <= DateTime.now().year + 2; y++) y];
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
              Text(context.tr('nav.plans'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              DropdownButton<int>(
                key: const Key('plan-year'),
                value: _year,
                items: [for (final y in years) DropdownMenuItem(value: y, child: Text('$y'))],
                onChanged: (v) {
                  if (v == null) return;
                  setState(() => _year = v);
                  _load();
                },
              ),
              DropdownButton<String?>(
                value: _status,
                hint: Text(context.tr('common.status')),
                items: [
                  DropdownMenuItem(value: null, child: Text(context.tr('common.all'))),
                  for (final st in _planStatuses) DropdownMenuItem(value: st, child: Text(context.tr('plan.st.$st'))),
                ],
                onChanged: (v) {
                  setState(() => _status = v);
                  _load();
                },
              ),
              SizedBox(
                width: 240,
                child: TextField(
                  controller: _search,
                  decoration: InputDecoration(isDense: true, prefixIcon: const Icon(Icons.search), hintText: context.tr('common.search')),
                  onSubmitted: (_) => _load(),
                ),
              ),
              if (user.can('plan.create')) FilledButton.icon(key: const Key('plan-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('plan.create'))),
            ],
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 12,
            runSpacing: 12,
            children: [
              for (final k in const [('approved_vnd', 'plan.sum.approved', Icons.verified_outlined), ('allocated_vnd', 'plan.sum.allocated', Icons.link), ('committed_vnd', 'plan.sum.committed', Icons.gavel_outlined), ('paid_vnd', 'plan.sum.paid', Icons.payments_outlined), ('remaining_vnd', 'plan.sum.remaining', Icons.savings_outlined)])
                SizedBox(width: 230, child: KpiCard(label: context.tr(k.$2), value: compactVnd(s[k.$1]?.toString(), context.read<AppState>().locale.languageCode), icon: k.$3)),
            ],
          ),
          const SizedBox(height: 12),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('plan.empty'))),
          for (final p in _items!)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('plan-${p['code']}'),
                onTap: () => _open(p),
                title: Text('${p['code']} · ${p['name']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(
                    '${context.read<AppState>().isVi ? p['department_name'] : (p['department_name_en'] ?? p['department_name'])} · ${p['expense_type']} · ${context.label('${p['plan_type']}')}\n'
                    '${context.tr('plan.proposed_amount')}: ${_vnd(p['proposed_amount'])}  |  ${context.tr('plan.approved_amount')}: ${_vnd(p['approved_amount_vnd'])}',
                  ),
                ),
                isThreeLine: true,
                trailing: Tag(context.tr('plan.st.${p['status']}'), status: '${p['status']}'),
              ),
            ),
          Padding(padding: const EdgeInsets.only(top: 8), child: Text(context.tr('plan.count', {'n': _items!.length}), style: TextStyle(color: scheme.onSurfaceVariant))),
        ],
      ),
    );
  }
}

class _PlanDialog extends StatefulWidget {
  const _PlanDialog({required this.id, required this.fieldsBuilder, required this.bodyBuilder});
  final String id;
  final List<FieldSpec> Function(Map<String, dynamic>?) fieldsBuilder;
  final Map<String, dynamic> Function(Map<String, String>) bodyBuilder;

  @override
  State<_PlanDialog> createState() => _PlanDialogState();
}

class _PlanDialogState extends State<_PlanDialog> {
  Map<String, dynamic>? _p;
  Object? _error;
  bool _changed = false;
  bool _busy = false;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await _api.get('/plans/${widget.id}') as Map;
      if (mounted) setState(() => _p = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  String _vnd(Object? v) => v == null ? '—' : formatMoney('$v', 'VND', context.read<AppState>().locale.languageCode);

  Future<void> _act(String action) async {
    final p = _p!;
    final body = <String, dynamic>{'action': action, 'version': p['version']};
    if (action == 'approve') {
      final v = await showFormDialog(context, title: context.tr('plan.act.approve'), fields: [FieldSpec('approved_amount', context.tr('plan.approved_amount'), type: FieldType.money, required: true, initial: p['proposed_amount']?.toString())]);
      if (v == null) return;
      body['approved_amount'] = v['approved_amount'];
    } else if (action == 'return' || action == 'unit_return') {
      final c = await askComment(context, title: context.tr('plan.act.$action'), required: true);
      if (c == null) return;
      body['comment'] = c;
    }
    await _run(() => _api.post('/plans/${widget.id}/actions', body));
  }

  Future<void> _edit() async {
    final p = _p!;
    final v = await showFormDialog(context, title: context.tr('plan.edit'), fields: widget.fieldsBuilder(p));
    if (v == null) return;
    await _run(() => _api.patch('/plans/${widget.id}', {'version': p['version'], ...widget.bodyBuilder(v)}));
  }

  Future<void> _run(Future<dynamic> Function() call) async {
    setState(() => _busy = true);
    try {
      final r = await call() as Map;
      if (!mounted) return;
      setState(() {
        _p = r.cast<String, dynamic>();
        _changed = true;
      });
      showSnack(context, context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user!;
    final p = _p;
    return AlertDialog(
      title: Text(p == null ? context.tr('nav.plans') : '${p['code']} · ${p['name']}'),
      content: SizedBox(
        width: 640,
        child: p == null
            ? SizedBox(height: 160, child: LoadingOrError(error: _error, onRetry: _load))
            : SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    InfoRow(context.tr('common.status'), Align(alignment: Alignment.centerLeft, child: Tag(context.tr('plan.st.${p['status']}'), status: '${p['status']}'))),
                    InfoRow(context.tr('plan.department'), Text('${p['department_name'] ?? '—'}')),
                    InfoRow(context.tr('plan.category'), Text('${p['category_name'] ?? '—'}')),
                    InfoRow(context.tr('plan.expense_type'), Text('${p['expense_type']} · ${context.label('${p['plan_type']}')}')),
                    InfoRow(context.tr('plan.budget_master'), Text(p['budget_id'] == null ? '—' : '${p['budget_master_code']} · ${p['budget_master_name']}')),
                    InfoRow(context.tr('plan.proposed_amount'), Text(_vnd(p['proposed_amount']))),
                    InfoRow(context.tr('plan.approved_amount'), Text(_vnd(p['approved_amount_vnd']))),
                    InfoRow(context.tr('plan.justification'), Text('${p['justification'] ?? '—'}')),
                    if (p['last_return_reason'] != null) InfoRow(context.tr('plan.return_reason'), Text('${p['last_return_reason']}', style: const TextStyle(color: Colors.redAccent))),
                    const Divider(),
                    Text(context.tr('plan.figures'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    const SizedBox(height: 4),
                    for (final k in const [('approved_vnd', 'plan.sum.approved'), ('allocated_vnd', 'plan.sum.allocated'), ('available_vnd', 'plan.fig.available'), ('committed_vnd', 'plan.sum.committed'), ('ordered_vnd', 'plan.fig.ordered'), ('paid_vnd', 'plan.sum.paid'), ('remaining_vnd', 'plan.sum.remaining')])
                      InfoRow(context.tr(k.$2), Text(_vnd((p['figures'] as Map?)?[k.$1]))),
                    const Divider(),
                    PlanLinesSection(plan: p, editable: user.can('plan.update') && p['can_update'] == true && !const ['CANCELLED', 'CLOSED', 'CARRIED_FORWARD'].contains(p['status']), onChanged: (r) => setState(() {
                      _p = r;
                      _changed = true;
                    })),
                    if ((p['pr_links'] as List).isNotEmpty) ...[
                      const Divider(),
                      Text(context.tr('plan.linked_prs'), style: const TextStyle(fontWeight: FontWeight.w700)),
                      for (final l in p['pr_links'] as List) Text('${l['code'] ?? context.tr('plan.hidden_pr')} · ${_vnd(l['allocated_amount_vnd'])}'),
                    ],
                    if ((p['revisions'] as List).isNotEmpty) ...[
                      const Divider(),
                      Text(context.tr('plan.revisions'), style: const TextStyle(fontWeight: FontWeight.w700)),
                      for (final r in p['revisions'] as List) Text('#${r['revision_no']} ${r['change_type']} · ${r['status']} · ${r['reason']}'),
                    ],
                  ],
                ),
              ),
      ),
      actions: [
        if (p != null && !_busy) ...[
          if (user.can('plan.update') && const ['DRAFT', 'UNIT_REVIEW'].contains(p['status'])) TextButton(key: const Key('plan-edit'), onPressed: _edit, child: Text(context.tr('common.edit'))),
          for (final a in planActionsFor('${p['status']}').where((a) => user.can(a.$2))) FilledButton.tonal(key: Key('plan-act-${a.$1}'), onPressed: () => _act(a.$1), child: Text(context.tr('plan.act.${a.$1}'))),
        ],
        TextButton(onPressed: () => Navigator.of(context).pop(_changed), child: Text(context.tr('common.close'))),
      ],
    );
  }
}

/// Chi tiết hạng mục (Line Items) của gói kế hoạch. Tổng dòng là ước tính, không cộng vào ngân sách gói.
class PlanLinesSection extends StatefulWidget {
  const PlanLinesSection({super.key, required this.plan, required this.editable, required this.onChanged});
  final Map<String, dynamic> plan;
  final bool editable;
  final void Function(Map<String, dynamic>) onChanged;

  @override
  State<PlanLinesSection> createState() => _PlanLinesSectionState();
}

class _PlanLinesSectionState extends State<PlanLinesSection> {
  bool _busy = false;

  ApiClient get _api => context.read<AppState>().api;
  String get _base => '/plans/${widget.plan['id']}/lines';

  List<FieldSpec> _fields(Map? l) => [
    FieldSpec('description', context.tr('line.description'), required: true, maxLength: 500, initial: l?['description'] as String?),
    FieldSpec('brand', context.tr('line.brand'), maxLength: 120, initial: l?['brand'] as String?),
    FieldSpec('model', context.tr('line.model'), maxLength: 120, initial: l?['model'] as String?),
    FieldSpec('sku', 'SKU', maxLength: 120, initial: l?['sku'] as String?),
    FieldSpec('specification', context.tr('line.spec'), type: FieldType.multiline, maxLength: 5000, initial: l?['specification'] as String?),
    FieldSpec('uom', context.tr('line.uom'), required: true, maxLength: 30, initial: l?['uom'] as String?),
    FieldSpec('quantity', context.tr('line.qty'), type: FieldType.number, required: true, initial: l?['quantity']?.toString()),
    FieldSpec('unit_price', context.tr('line.unit_price'), type: FieldType.money, required: true, initial: l?['unit_price']?.toString()),
    FieldSpec('discount_pct', context.tr('line.discount'), type: FieldType.number, initial: l?['discount_pct']?.toString()),
    FieldSpec('vat_rate', 'VAT %', type: FieldType.number, initial: l?['vat_rate']?.toString()),
  ];

  Future<void> _run(Future<dynamic> Function() call) async {
    setState(() => _busy = true);
    try {
      final r = await call() as Map;
      widget.onChanged(r.cast<String, dynamic>());
      if (mounted) showSnack(context, context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _add() async {
    final v = await showFormDialog(context, title: context.tr('line.add'), fields: _fields(null));
    if (v == null) return;
    await _run(() => _api.post(_base, v));
  }

  Future<void> _edit(Map l) async {
    final v = await showFormDialog(context, title: context.tr('line.edit'), fields: _fields(l));
    if (v == null) return;
    await _run(() => _api.patch('$_base/${l['id']}', {'version': l['version'], ...v}));
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.plan;
    final lines = (p['lines'] as List?) ?? const [];
    final cur = '${p['currency'] ?? 'VND'}';
    final lang = context.read<AppState>().locale.languageCode;
    String money(Object? v) => formatMoney('$v', cur, lang);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(child: Text(context.tr('line.title'), style: const TextStyle(fontWeight: FontWeight.w700))),
            if (widget.editable && !_busy) TextButton.icon(key: const Key('line-add'), onPressed: _add, icon: const Icon(Icons.add, size: 18), label: Text(context.tr('line.add'))),
          ],
        ),
        if (lines.isEmpty) Text(context.tr('line.empty')),
        for (final l in lines)
          Row(
            key: Key('line-${l['line_no']}'),
            children: [
              Expanded(child: Text('#${l['line_no']} ${l['description']} · ${l['quantity']} ${l['uom']} x ${money(l['unit_price'])} · ${money(l['line_total'])}')),
              if (widget.editable && !_busy) ...[
                IconButton(tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined, size: 18), onPressed: () => _edit(l as Map)),
                IconButton(tooltip: context.tr('common.delete'), icon: const Icon(Icons.delete_outline, size: 18), onPressed: () => _run(() => _api.delete('$_base/${l['id']}?version=${l['version']}'))),
              ],
            ],
          ),
        if (lines.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text('${context.tr('line.total')}: ${money(p['lines_total'])}', key: const Key('line-total'), style: const TextStyle(fontWeight: FontWeight.w600)),
          if (p['lines_exceed_budget'] == true) Text(context.tr('line.exceeds'), key: const Key('line-exceeds'), style: const TextStyle(color: Colors.redAccent)),
        ],
      ],
    );
  }
}
