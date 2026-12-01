import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

/// Sổ TTNS (Phase MN-3, REQ-MN-012 A): một Tờ trình nhu cầu sinh nhiều PR gốc; tổng ngân sách các PR gốc không vượt số tiền TTNS duyệt.
class TtnsScreen extends StatefulWidget {
  const TtnsScreen({super.key, this.openId});
  final String? openId;

  @override
  State<TtnsScreen> createState() => _TtnsScreenState();
}

const ttnsStatuses = ['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED'];

class _TtnsScreenState extends State<TtnsScreen> {
  final _search = TextEditingController();
  String? _status;
  List<Map<String, dynamic>>? _items;
  Map<String, dynamic>? _master;
  List<(String, String)> _users = [];
  Object? _error;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load().then((_) {
      if (widget.openId != null && mounted) _open(widget.openId!);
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
      final state = context.read<AppState>();
      final r = await Future.wait([
        _api.get('/ttns', query: {'q': _search.text.trim(), 'status': _status, 'page_size': 200}),
        if (_master == null) _api.get('/master/all'),
        if (_master == null && state.user!.can('user.read')) _api.get('/users'),
      ]);
      if (!mounted) return;
      setState(() {
        _items = ((r[0] as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        if (r.length > 1) _master = (r[1] as Map).cast<String, dynamic>();
        if (r.length > 2) {
          _users = [for (final u in ((r[2] as Map)['items'] as List).cast<Map>()) (u['id'] as String, '${u['full_name']} (${u['username']})')];
        }
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  List<FieldSpec> _fields(Map<String, dynamic>? t) {
    final lang = context.read<AppState>().locale.languageCode;
    final approved = t != null && t['status'] == 'APPROVED';
    final showAmount = t == null || t['can_view_financial'] == true;
    return [
      if (!approved) FieldSpec('ttns_no', context.tr('ttns.no'), required: true, maxLength: 80, initial: t?['ttns_no'] as String?),
      if (!approved) FieldSpec('title', context.tr('ttns.title_field'), required: true, initial: t?['title'] as String?),
      if (!approved)
        FieldSpec('department_id', context.tr('ttns.department'), type: FieldType.select, initial: t?['department_id'] as String?,
            options: masterOptions(_master!['departments'] as List, lang)),
      if (!approved && showAmount)
        FieldSpec('approved_amount_vnd', context.tr('ttns.amount'), type: FieldType.number, initial: t?['approved_amount_vnd']?.toString(),
            hint: context.tr('ttns.amount_hint')),
      if (!approved) FieldSpec('created_date', context.tr('ttns.created_date'), type: FieldType.date, initial: t?['created_date'] as String?),
      if (!approved) FieldSpec('submitted_date', context.tr('ttns.submitted_date'), type: FieldType.date, initial: t?['submitted_date'] as String?),
      if (!approved) FieldSpec('unit_approved_date', context.tr('ttns.unit_approved_date'), type: FieldType.date, initial: t?['unit_approved_date'] as String?),
      if (!approved) FieldSpec('approved_date', context.tr('ttns.approved_date'), type: FieldType.date, initial: t?['approved_date'] as String?),
      if (_users.isNotEmpty)
        FieldSpec('budget_approver_id', context.tr('ttns.budget_approver'), type: FieldType.select, initial: t?['budget_approver_id'] as String?,
            options: _users, hint: context.tr('ttns.budget_approver_hint')),
      FieldSpec('notes', context.tr('ttns.notes'), type: FieldType.multiline, maxLength: 2000, initial: t?['notes'] as String?),
    ];
  }

  Future<void> _create() async {
    final v = await showFormDialog(context, title: context.tr('ttns.create'), fields: _fields(null));
    if (v == null || !mounted) return;
    try {
      final r = await _api.post('/ttns', v) as Map;
      if (mounted) showSnack(context, context.tr('common.saved'));
      await _load();
      if (mounted) _open(r['id'] as String);
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _open(String id) async {
    final changed = await showDialog<bool>(context: context, builder: (_) => TtnsDialog(id: id, fieldsBuilder: _fields));
    if (changed == true) await _load();
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null || _master == null) return LoadingOrError(error: _error, onRetry: _load);
    final state = context.watch<AppState>();
    final lang = state.locale.languageCode;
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
              Text(context.tr('ttns.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              SizedBox(
                width: 260,
                child: TextField(
                  controller: _search,
                  decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: context.tr('ttns.search'), isDense: true),
                  onSubmitted: (_) => _load(),
                ),
              ),
              DropdownButton<String?>(
                value: _status,
                hint: Text(context.tr('common.all')),
                items: [
                  DropdownMenuItem<String?>(value: null, child: Text(context.tr('common.all'))),
                  for (final s in ttnsStatuses) DropdownMenuItem<String?>(value: s, child: Text(context.tr('ttns.st.$s'))),
                ],
                onChanged: (v) {
                  setState(() => _status = v);
                  _load();
                },
              ),
              if (state.user!.can('pr.create'))
                FilledButton.icon(key: const Key('ttns-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('ttns.create'))),
            ],
          ),
          const SizedBox(height: 4),
          Text(context.tr('ttns.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 12),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('ttns.empty'))),
          for (final t in _items!)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('ttns-${t['ttns_no']}'),
                onTap: () => _open(t['id'] as String),
                title: Text('${t['ttns_no']} · ${t['title']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text([
                  '${t['department_code']} · ${t['department_name']}',
                  context.tr('ttns.pr_count', {'n': t['pr_count']}),
                  if (t['can_view_financial'] == true && t['approved_amount_vnd'] != null) formatMoney('${t['approved_amount_vnd']}', 'VND', lang),
                  if (t['is_legacy'] == true) context.tr('ttns.legacy'),
                ].join(' · ')),
                trailing: Tag(context.tr('ttns.st.${t['status']}'), status: '${t['status']}'),
              ),
            ),
        ],
      ),
    );
  }
}

/// Chi tiết TTNS: thông tin, số liệu trần, PR gắn kèm, chuyển trạng thái.
class TtnsDialog extends StatefulWidget {
  const TtnsDialog({super.key, required this.id, required this.fieldsBuilder});
  final String id;
  final List<FieldSpec> Function(Map<String, dynamic>?) fieldsBuilder;

  @override
  State<TtnsDialog> createState() => _TtnsDialogState();
}

class _TtnsDialogState extends State<TtnsDialog> {
  Map<String, dynamic>? _t;
  Object? _error;
  bool _changed = false;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await _api.get('/ttns/${widget.id}') as Map;
      if (mounted) setState(() => _t = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _patch(Map<String, dynamic> body) async {
    try {
      final r = await _api.patch('/ttns/${widget.id}', {'version': _t!['version'], ...body}) as Map;
      _changed = true;
      if (mounted) {
        setState(() => _t = r.cast<String, dynamic>());
        showSnack(context, context.tr('common.saved'));
      }
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _edit() async {
    final v = await showFormDialog(context, title: context.tr('common.edit'), fields: widget.fieldsBuilder(_t));
    if (v != null) await _patch(v);
  }

  static const _next = {
    'DRAFT': ['SUBMITTED', 'CANCELLED'],
    'SUBMITTED': ['APPROVED', 'REJECTED', 'DRAFT', 'CANCELLED'],
    'APPROVED': ['CANCELLED'],
    'REJECTED': ['DRAFT'],
    'CANCELLED': <String>[],
  };

  @override
  Widget build(BuildContext context) {
    final lang = context.read<AppState>().locale.languageCode;
    final t = _t;
    return AlertDialog(
      title: Text(t == null ? '…' : '${t['ttns_no']} · ${t['title']}'),
      content: SizedBox(
        width: 720,
        child: t == null
            ? LoadingOrError(error: _error, onRetry: _load)
            : SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Wrap(spacing: 8, children: [
                      Tag(context.tr('ttns.st.${t['status']}'), status: '${t['status']}'),
                      if (t['is_legacy'] == true) Tag(context.tr('ttns.legacy'), status: 'DRAFT'),
                    ]),
                    const SizedBox(height: 8),
                    Text('${context.tr('ttns.department')}: ${t['department_code']} · ${t['department_name']}'),
                    Text('${context.tr('ttns.budget_approver')}: ${t['budget_approver_name'] ?? '—'}'),
                    Text([
                      for (final k in const ['created_date', 'submitted_date', 'unit_approved_date', 'approved_date'])
                        '${context.tr('ttns.$k')}: ${formatDate(t[k] as String?)}',
                    ].join(' · ')),
                    if (t['notes'] != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text('${t['notes']}')),
                    const SizedBox(height: 12),
                    if (t['figures'] != null)
                      Wrap(
                        key: const Key('ttns-figures'),
                        spacing: 12,
                        runSpacing: 8,
                        children: [
                          SizedBox(width: 210, child: KpiCard(label: context.tr('ttns.amount'), value: t['approved_amount_vnd'] == null ? '—' : compactVnd('${t['approved_amount_vnd']}', lang), icon: Icons.request_quote_outlined)),
                          SizedBox(width: 210, child: KpiCard(label: context.tr('ttns.linked_total'), value: compactVnd('${(t['figures'] as Map)['linked_root_total_vnd']}', lang), icon: Icons.link)),
                          SizedBox(width: 210, child: KpiCard(label: context.tr('ttns.remaining'), value: (t['figures'] as Map)['remaining_vnd'] == null ? '—' : compactVnd('${(t['figures'] as Map)['remaining_vnd']}', lang), icon: Icons.savings_outlined)),
                        ],
                      )
                    else
                      Text(context.tr('ttns.amount_hidden'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                    const SizedBox(height: 12),
                    Text(context.tr('ttns.prs'), style: Theme.of(context).textTheme.titleSmall),
                    if ((t['prs'] as List).isEmpty) Text(context.tr('common.empty')),
                    for (final p in (t['prs'] as List).cast<Map>())
                      ListTile(
                        key: Key('ttns-pr-${p['code']}'),
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(p['is_child'] == true ? Icons.subdirectory_arrow_right : Icons.receipt_long_outlined, size: 18),
                        title: Text('${p['code']}${p['pr_no'] == null ? '' : ' (${p['pr_no']})'} · ${p['title']}'),
                        subtitle: Text('${context.label(p['status'] as String)} · ${p['progress']}%'
                            '${p['budget_amount_vnd'] == null ? '' : ' · ${formatMoney('${p['budget_amount_vnd']}', 'VND', lang)}'}'
                            '${p['is_child'] == true ? ' · ${context.tr('ttns.child_not_counted')}' : ''}'),
                        onTap: () {
                          Navigator.of(context).pop(_changed);
                          context.go('/prs/${p['id']}');
                        },
                      ),
                    if ((t['hidden_pr_count'] as int? ?? 0) > 0) Text(context.tr('ttns.hidden_prs', {'n': t['hidden_pr_count']})),
                  ],
                ),
              ),
      ),
      actions: [
        if (t != null && t['can_update'] == true && t['status'] != 'CANCELLED') ...[
          TextButton(key: const Key('ttns-edit'), onPressed: _edit, child: Text(context.tr('common.edit'))),
          for (final s in _next[t['status']] ?? const <String>[])
            TextButton(key: Key('ttns-to-$s'), onPressed: () => _patch({'status': s}), child: Text(context.tr('ttns.to.$s'))),
        ],
        TextButton(onPressed: () => Navigator.of(context).pop(_changed), child: Text(context.tr('common.close'))),
      ],
    );
  }
}
