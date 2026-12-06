import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

/// Ngân sách gốc (Budget Master): trần ngân sách theo mã ngân sách / năm, phân bổ cho các gói kế hoạch.
class BudgetsScreen extends StatefulWidget {
  const BudgetsScreen({super.key});

  @override
  State<BudgetsScreen> createState() => _BudgetsScreenState();
}

class _BudgetsScreenState extends State<BudgetsScreen> {
  int _year = DateTime.now().year;
  List<Map<String, dynamic>>? _items;
  Map<String, dynamic>? _master;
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
      final r = await Future.wait([_api.get('/budgets', query: {'year': _year, 'page_size': 500}), if (_master == null) _api.get('/master/all')]);
      if (!mounted) return;
      setState(() {
        _items = ((r[0] as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        if (r.length > 1) _master = (r[1] as Map).cast<String, dynamic>();
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  List<FieldSpec> _fields(Map<String, dynamic>? b) {
    final lang = context.read<AppState>().locale.languageCode;
    final depts = masterOptions(_master!['departments'] as List, lang);
    final approved = b != null && b['status'] != 'DRAFT';
    return [
      if (!approved) FieldSpec('code', context.tr('budget.code'), required: true, maxLength: 60, initial: b?['code'] as String?),
      FieldSpec('name', context.tr('budget.name'), required: true, initial: b?['name'] as String?),
      if (!approved) FieldSpec('owner_department_id', context.tr('budget.owner'), type: FieldType.select, required: true, initial: b?['owner_department_id'] as String?, options: depts),
      FieldSpec('beneficiary_department_id', context.tr('budget.beneficiary'), type: FieldType.select, initial: b?['beneficiary_department_id'] as String?, options: depts),
      if (!approved) FieldSpec('expense_type', context.tr('plan.expense_type'), type: FieldType.select, required: true, initial: (b?['expense_type'] as String?) ?? 'CAPEX', options: const [('CAPEX', 'CAPEX'), ('OPEX', 'OPEX')]),
      FieldSpec('cost_center', context.tr('budget.cost_center'), maxLength: 60, initial: b?['cost_center'] as String?),
      FieldSpec('funding_source', context.tr('budget.funding_source'), maxLength: 60, initial: b?['funding_source'] as String?),
      if (!approved) FieldSpec('approved_amount_vnd', context.tr('budget.amount'), type: FieldType.number, required: true, initial: b?['approved_amount_vnd']?.toString()),
      if (!approved) FieldSpec('contingency_vnd', context.tr('budget.contingency'), type: FieldType.number, initial: b?['contingency_vnd']?.toString()),
      FieldSpec('notes', context.tr('budget.notes'), type: FieldType.multiline, maxLength: 2000, initial: b?['notes'] as String?),
    ];
  }

  Future<void> _create() async {
    final v = await showFormDialog(context, title: context.tr('budget.create'), fields: _fields(null));
    if (v == null || !mounted) return;
    try {
      await _api.post('/budgets', {'fiscal_year': _year, ...v});
      if (mounted) showSnack(context, context.tr('common.saved'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _open(Map<String, dynamic> row) async {
    final changed = await showDialog<bool>(context: context, builder: (_) => BudgetDialog(id: row['id'] as String, fieldsBuilder: _fields));
    if (changed == true) await _load();
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null || _master == null) return LoadingOrError(error: _error, onRetry: _load);
    final state = context.watch<AppState>();
    final lang = state.locale.languageCode;
    final years = [for (var y = DateTime.now().year - 3; y <= DateTime.now().year + 2; y++) y];
    BigInt sum(String k) => _items!.fold(BigInt.zero, (a, b) => a + BigInt.parse('${(b['figures'] as Map)[k] ?? 0}'));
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
              Text(context.tr('budget.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              DropdownButton<int>(
                key: const Key('budget-year'),
                value: _year,
                items: [for (final y in years) DropdownMenuItem(value: y, child: Text('$y'))],
                onChanged: (v) {
                  if (v == null) return;
                  setState(() => _year = v);
                  _load();
                },
              ),
              if (state.user!.can('budget.manage')) FilledButton.icon(key: const Key('budget-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('budget.create'))),
            ],
          ),
          const SizedBox(height: 4),
          Text(context.tr('budget.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 12),
          Wrap(
            spacing: 12,
            runSpacing: 12,
            children: [
              for (final k in const [('approved_vnd', 'budget.fig.approved', Icons.account_balance_outlined), ('allocated_vnd', 'budget.fig.allocated', Icons.link), ('available_vnd', 'budget.fig.available', Icons.savings_outlined), ('committed_vnd', 'plan.sum.committed', Icons.gavel_outlined), ('paid_vnd', 'plan.sum.paid', Icons.payments_outlined)])
                SizedBox(width: 220, child: KpiCard(label: context.tr(k.$2), value: compactVnd(sum(k.$1).toString(), lang), icon: k.$3)),
            ],
          ),
          const SizedBox(height: 12),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('budget.empty'))),
          for (final b in _items!)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('budget-${b['code']}'),
                onTap: () => _open(b),
                title: Text('${b['code']} · ${b['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text(
                  '${state.isVi ? b['owner_department_name'] : (b['owner_department_name_en'] ?? b['owner_department_name'])} · ${b['expense_type']} · ${context.tr('budget.packages_n', {'n': b['package_count']})}\n'
                  '${context.tr('budget.fig.approved')}: ${formatMoney('${b['approved_amount_vnd']}', 'VND', lang)}  |  ${context.tr('budget.fig.available')}: ${formatMoney('${(b['figures'] as Map)['available_vnd']}', 'VND', lang)}',
                ),
                isThreeLine: true,
                trailing: Tag(context.tr('budget.st.${b['status']}'), status: '${b['status']}'),
              ),
            ),
        ],
      ),
    );
  }
}

class BudgetDialog extends StatefulWidget {
  const BudgetDialog({super.key, required this.id, required this.fieldsBuilder});
  final String id;
  final List<FieldSpec> Function(Map<String, dynamic>?) fieldsBuilder;

  @override
  State<BudgetDialog> createState() => _BudgetDialogState();
}

class _BudgetDialogState extends State<BudgetDialog> {
  Map<String, dynamic>? _b;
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
      final r = await _api.get('/budgets/${widget.id}') as Map;
      if (mounted) setState(() => _b = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  String _vnd(Object? v) => v == null ? '—' : formatMoney('$v', 'VND', context.read<AppState>().locale.languageCode);

  Future<void> _run(Future<dynamic> Function() call) async {
    setState(() => _busy = true);
    try {
      final r = await call() as Map;
      if (!mounted) return;
      setState(() {
        _b = r.cast<String, dynamic>();
        _changed = true;
      });
      showSnack(context, context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _edit() async {
    final v = await showFormDialog(context, title: context.tr('budget.edit'), fields: widget.fieldsBuilder(_b));
    if (v == null) return;
    await _run(() => _api.patch('/budgets/${widget.id}', {'version': _b!['version'], ...v}));
  }

  Future<void> _revise() async {
    final b = _b!;
    final v = await showFormDialog(context, title: context.tr('budget.revise'), note: context.tr('budget.revise_note'), fields: [
      FieldSpec('new_amount_vnd', context.tr('budget.amount'), type: FieldType.number, required: true, initial: '${b['approved_amount_vnd']}'),
      FieldSpec('new_contingency_vnd', context.tr('budget.contingency'), type: FieldType.number, initial: '${b['contingency_vnd']}'),
      FieldSpec('reason', context.tr('budget.reason'), type: FieldType.multiline, required: true, maxLength: 2000),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/budgets/${widget.id}/revisions', v));
  }

  Future<void> _decide(Map rev, String decision) async {
    String? note;
    if (decision == 'reject') {
      note = await askComment(context, title: context.tr('budget.reject'), required: true);
      if (note == null) return;
    }
    await _run(() => _api.post('/budgets/${widget.id}/revisions/${rev['id']}/decision', {'decision': decision, 'note': ?note}));
  }

  @override
  Widget build(BuildContext context) {
    final b = _b;
    final user = context.watch<AppState>().user!;
    final canManage = b?['can_manage'] == true;
    final canApprove = b?['can_approve'] == true;
    final fig = (b?['figures'] as Map?) ?? const {};
    final revisions = (b?['revisions'] as List?) ?? const [];
    return AlertDialog(
      title: Text(b == null ? context.tr('budget.title') : '${b['code']} · ${b['name']}'),
      content: SizedBox(
        width: 640,
        child: b == null
            ? SizedBox(height: 160, child: LoadingOrError(error: _error, onRetry: _load))
            : SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    InfoRow(context.tr('common.status'), Align(alignment: Alignment.centerLeft, child: Tag(context.tr('budget.st.${b['status']}'), status: '${b['status']}'))),
                    InfoRow(context.tr('budget.owner'), Text('${b['owner_department_name']}')),
                    InfoRow(context.tr('budget.beneficiary'), Text('${b['beneficiary_department_name'] ?? '—'}')),
                    InfoRow(context.tr('budget.cost_center'), Text('${b['cost_center'] ?? '—'}')),
                    InfoRow(context.tr('budget.funding_source'), Text('${b['funding_source'] ?? '—'}')),
                    InfoRow(context.tr('plan.expense_type'), Text('${b['expense_type']}')),
                    InfoRow(context.tr('budget.original'), Text(_vnd(b['original_amount_vnd']))),
                    const Divider(),
                    for (final k in const [('approved_vnd', 'budget.fig.approved'), ('contingency_vnd', 'budget.contingency'), ('allocated_vnd', 'budget.fig.allocated'), ('pending_vnd', 'budget.fig.pending'), ('available_vnd', 'budget.fig.available'), ('committed_vnd', 'plan.sum.committed'), ('paid_vnd', 'plan.sum.paid')])
                      InfoRow(context.tr(k.$2), Text(_vnd(fig[k.$1]), key: Key('budget-fig-${k.$1}'))),
                    const Divider(),
                    Text(context.tr('budget.packages'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    if ((b['packages'] as List).isEmpty) Text(context.tr('budget.no_packages')),
                    for (final p in b['packages'] as List)
                      Text('${p['code']} · ${p['name']} · ${context.tr('plan.st.${p['status']}')} · ${_vnd(p['approved_amount_vnd'])}'),
                    if (revisions.isNotEmpty) ...[
                      const Divider(),
                      Text(context.tr('plan.revisions'), style: const TextStyle(fontWeight: FontWeight.w700)),
                      for (final r in revisions)
                        Row(
                          children: [
                            Expanded(child: Text('#${r['revision_no']} · ${_vnd(r['old_amount_vnd'])} › ${_vnd(r['new_amount_vnd'])} · ${context.tr('budget.rev.${r['status']}')} · ${r['reason']}')),
                            if (r['status'] == 'PENDING' && canApprove && !_busy) ...[
                              TextButton(key: Key('budget-rev-approve-${r['revision_no']}'), onPressed: () => _decide(r as Map, 'approve'), child: Text(context.tr('budget.approve'))),
                              TextButton(onPressed: () => _decide(r as Map, 'reject'), child: Text(context.tr('budget.reject'))),
                            ],
                          ],
                        ),
                    ],
                  ],
                ),
              ),
      ),
      actions: [
        if (b != null && !_busy) ...[
          if (canManage && b['status'] != 'CLOSED') TextButton(key: const Key('budget-edit'), onPressed: _edit, child: Text(context.tr('common.edit'))),
          if (canManage && b['status'] == 'APPROVED') TextButton(key: const Key('budget-revise'), onPressed: _revise, child: Text(context.tr('budget.revise'))),
          if (canApprove && b['status'] == 'DRAFT' && b['created_by'] != user.id)
            FilledButton.tonal(key: const Key('budget-approve'), onPressed: () => _run(() => _api.post('/budgets/${widget.id}/actions', {'action': 'approve', 'version': b['version']})), child: Text(context.tr('budget.approve'))),
          if (canApprove && b['status'] == 'APPROVED')
            TextButton(onPressed: () => _run(() => _api.post('/budgets/${widget.id}/actions', {'action': 'close', 'version': b['version']})), child: Text(context.tr('budget.close'))),
          if (canApprove && b['status'] == 'CLOSED')
            TextButton(onPressed: () => _run(() => _api.post('/budgets/${widget.id}/actions', {'action': 'reopen', 'version': b['version']})), child: Text(context.tr('budget.reopen'))),
        ],
        TextButton(onPressed: () => Navigator.of(context).pop(_changed), child: Text(context.tr('common.close'))),
      ],
    );
  }
}
