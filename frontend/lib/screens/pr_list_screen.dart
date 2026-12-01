import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';

const prStatuses = [
  'DRAFT',
  'SUBMITTED',
  'RFQ',
  'QUOTATION',
  'EVALUATION',
  'NEGOTIATION',
  'APPROVAL',
  'CONTRACTING',
  'DELIVERY',
  'ACCEPTANCE',
  'PAYMENT',
  'CLOSED',
  'ON_HOLD',
  'CANCELLED',
];

class PrListScreen extends StatefulWidget {
  const PrListScreen({super.key, this.initialQuery = const {}});
  final Map<String, String> initialQuery;

  @override
  State<PrListScreen> createState() => _PrListScreenState();
}

class _PrListScreenState extends State<PrListScreen> {
  final _search = TextEditingController();
  Set<String> _statuses = {};
  String? _priority;
  bool _overdue = false;
  bool _mine = false;
  bool _active = false;
  /// Lọc theo cấp PR (từ submenu): 'root' = PR chính / độc lập, 'child' = PR con.
  String? _level;
  /// Submenu Phase MN-3: 'docs' | 'assignment' | 'any' (chưa đủ hồ sơ / chờ phân công), PR hoàn thành một phần, lọc theo TTNS.
  String? _pending;
  bool _partial = false;
  String? _ttnsId;
  int _page = 1;
  final int _pageSize = 20;
  List<Map<String, dynamic>>? _items;
  int _total = 0;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _applyQuery(widget.initialQuery);
    _load();
  }

  @override
  void didUpdateWidget(covariant PrListScreen old) {
    super.didUpdateWidget(old);
    if (old.initialQuery.toString() != widget.initialQuery.toString()) {
      _applyQuery(widget.initialQuery);
      _load();
    }
  }

  void _applyQuery(Map<String, String> q) {
    _search.text = q['q'] ?? '';
    _statuses = (q['status'] ?? '').split(',').where((s) => s.isNotEmpty).toSet();
    _overdue = q['overdue'] == 'true';
    _mine = q['mine'] == 'true';
    _active = q['active'] == 'true';
    _level = q['children_only'] == 'true' ? 'child' : (q['root_only'] == 'true' ? 'root' : null);
    _pending = const ['docs', 'assignment', 'any'].contains(q['pending']) ? q['pending'] : null;
    _partial = q['partial'] == 'true';
    _ttnsId = q['ttns_id'];
    _priority = null;
    _page = 1;
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _error = null;
      _items = null;
    });
    try {
      final d = await context.read<AppState>().api.get(
        '/prs',
        query: {
          'q': _search.text.trim(),
          'status': _statuses.join(','),
          'priority': _priority,
          if (_overdue) 'overdue': 'true',
          if (_mine) 'mine': 'true',
          if (_active) 'active': 'true',
          if (_level == 'root') 'root_only': 'true',
          if (_level == 'child') 'children_only': 'true',
          if (_pending != null) 'pending': _pending,
          if (_partial) 'partial': 'true',
          if (_ttnsId != null) 'ttns_id': _ttnsId,
          'page': _page,
          'page_size': _pageSize,
          'sort': 'deadline',
          'order': 'asc',
        },
      ) as Map;
      if (!mounted) return;
      setState(() {
        _items = (d['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _total = d['total'] as int;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user!;
    final wide = MediaQuery.sizeOf(context).width >= 1000;
    final pages = (_total / _pageSize).ceil().clamp(1, 9999);
    return Padding(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  _level == null ? context.tr('nav.prs') : context.tr('pr.level.$_level'),
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
              if (user.can('pr.create'))
                FilledButton.icon(onPressed: () => context.go('/prs/new'), icon: const Icon(Icons.add), label: Text(context.tr('pr.new'))),
            ],
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              SizedBox(
                width: 260,
                child: TextField(
                  controller: _search,
                  decoration: InputDecoration(hintText: context.tr('search.hint'), prefixIcon: const Icon(Icons.search, size: 20)),
                  onSubmitted: (_) {
                    _page = 1;
                    _load();
                  },
                ),
              ),
              _StatusFilter(
                selected: _statuses,
                onChanged: (s) {
                  setState(() => _statuses = s);
                  _page = 1;
                  _load();
                },
              ),
              SizedBox(
                width: 170,
                child: DropdownButtonFormField<String?>(
                  key: ValueKey('prio-$_priority'),
                  initialValue: _priority,
                  isExpanded: true,
                  decoration: InputDecoration(labelText: context.tr('pr.priority')),
                  items: [
                    DropdownMenuItem(value: null, child: Text(context.tr('common.all'))),
                    for (final p in const ['critical', 'high', 'normal', 'low']) DropdownMenuItem(value: p, child: Text(context.label(p))),
                  ],
                  onChanged: (v) {
                    setState(() => _priority = v);
                    _page = 1;
                    _load();
                  },
                ),
              ),
              FilterChip(
                label: Text(context.tr('pr.filter_active')),
                selected: _active,
                onSelected: (v) {
                  setState(() => _active = v);
                  _page = 1;
                  _load();
                },
              ),
              FilterChip(
                label: Text(context.tr('pr.filter_overdue')),
                selected: _overdue,
                onSelected: (v) {
                  setState(() => _overdue = v);
                  _page = 1;
                  _load();
                },
              ),
              if (_pending != null || _partial || _ttnsId != null)
                InputChip(
                  key: const Key('pr-submenu-filter'),
                  deleteIcon: const Icon(Icons.close, size: 18),
                  label: Text(_partial
                      ? context.tr('pr.filter_partial')
                      : _pending != null
                          ? context.tr('pr.filter_pending_$_pending')
                          : context.tr('pr.filter_ttns')),
                  onDeleted: () {
                    setState(() {
                      _pending = null;
                      _partial = false;
                      _ttnsId = null;
                    });
                    _page = 1;
                    _load();
                  },
                ),
              FilterChip(
                label: Text(context.tr('pr.filter_mine')),
                selected: _mine,
                onSelected: (v) {
                  setState(() => _mine = v);
                  _page = 1;
                  _load();
                },
              ),
              IconButton(onPressed: _load, icon: const Icon(Icons.refresh), tooltip: context.tr('common.reload')),
            ],
          ),
          const SizedBox(height: 12),
          Expanded(
            child: Card(
              clipBehavior: Clip.antiAlias,
              child: _items == null
                  ? LoadingOrError(error: _error, onRetry: _load)
                  : _items!.isEmpty
                  ? Center(child: Text(context.tr('common.empty')))
                  : wide
                  ? _table(context)
                  : _cards(context),
            ),
          ),
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              Text('$_total PR · ${context.tr('common.page')} $_page/$pages'),
              IconButton(
                onPressed: _page > 1
                    ? () {
                        _page--;
                        _load();
                      }
                    : null,
                icon: const Icon(Icons.chevron_left),
              ),
              IconButton(
                onPressed: _page < pages
                    ? () {
                        _page++;
                        _load();
                      }
                    : null,
                icon: const Icon(Icons.chevron_right),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _table(BuildContext context) {
    final lang = context.lang;
    return SingleChildScrollView(
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: DataTable(
          showCheckboxColumn: false,
          columnSpacing: 20,
          columns: [
            DataColumn(label: Text(context.tr('pr.code'))),
            DataColumn(label: Text(context.tr('pr.title'))),
            DataColumn(label: Text(context.tr('pr.status'))),
            DataColumn(label: Text(context.tr('pr.priority'))),
            DataColumn(label: Text(context.tr('pr.pic'))),
            DataColumn(label: Text(context.tr('pr.department'))),
            DataColumn(label: Text(context.tr('pr.budget')), numeric: true),
            DataColumn(label: Text(context.tr('pr.deadline'))),
            DataColumn(label: Text(context.tr('pr.progress'))),
          ],
          rows: [
            for (final p in _items!)
              DataRow(
                onSelectChanged: (_) => context.go('/prs/${p['id']}'),
                cells: [
                  DataCell(
                    Row(
                      children: [
                        if (p['is_confidential'] == true)
                          const Padding(
                            padding: EdgeInsets.only(right: 4),
                            child: Icon(Icons.shield_outlined, size: 14, color: Colors.redAccent),
                          ),
                        Text(p['code'] as String, style: const TextStyle(fontWeight: FontWeight.w600)),
                      ],
                    ),
                  ),
                  DataCell(
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 320),
                      child: Text(p['title'] as String, overflow: TextOverflow.ellipsis),
                    ),
                  ),
                  DataCell(StatusChip(p['status'] as String, dense: true)),
                  DataCell(PriorityDot(p['priority'] as String)),
                  DataCell(Text((p['pic_name'] ?? '—') as String)),
                  DataCell(
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 180),
                      child: Text(
                        ((lang == 'vi' ? p['department_name'] : p['department_name_en']) ?? '—') as String,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ),
                  DataCell(
                    MaskedValue(
                      text: formatMoney(p['budget_amount'] as String?, p['currency'] as String, lang),
                      masked: (p['masked_fields'] as List).contains('budget_amount'),
                    ),
                  ),
                  DataCell(
                    Text(
                      formatDate(p['deadline'] as String?),
                      style: TextStyle(
                        color: p['is_overdue'] == true ? Colors.red : null,
                        fontWeight: p['is_overdue'] == true ? FontWeight.w600 : null,
                      ),
                    ),
                  ),
                  DataCell(ProgressCell(p['progress'] as int)),
                ],
              ),
          ],
        ),
      ),
    );
  }

  Widget _cards(BuildContext context) {
    final lang = context.lang;
    return ListView.separated(
      itemCount: _items!.length,
      separatorBuilder: (_, _) => const Divider(height: 1),
      itemBuilder: (context, i) {
        final p = _items![i];
        return ListTile(
          onTap: () => context.go('/prs/${p['id']}'),
          title: Text('${p['code']} · ${p['title']}', maxLines: 2, overflow: TextOverflow.ellipsis),
          subtitle: Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Wrap(
              spacing: 8,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                StatusChip(p['status'] as String, dense: true),
                PriorityDot(p['priority'] as String),
                Text(
                  '${context.tr('pr.deadline')}: ${formatDate(p['deadline'] as String?)}',
                  style: TextStyle(color: p['is_overdue'] == true ? Colors.red : null),
                ),
                MaskedValue(
                  text: formatMoney(p['budget_amount'] as String?, p['currency'] as String, lang),
                  masked: (p['masked_fields'] as List).contains('budget_amount'),
                ),
              ],
            ),
          ),
          trailing: ProgressCell(p['progress'] as int, width: 70),
        );
      },
    );
  }
}

class _StatusFilter extends StatelessWidget {
  const _StatusFilter({required this.selected, required this.onChanged});
  final Set<String> selected;
  final void Function(Set<String>) onChanged;

  @override
  Widget build(BuildContext context) {
    return OutlinedButton.icon(
      icon: const Icon(Icons.filter_list, size: 18),
      label: Text(
        selected.isEmpty ? '${context.tr('pr.status')}: ${context.tr('common.all')}' : '${context.tr('pr.status')} (${selected.length})',
      ),
      onPressed: () async {
        final temp = {...selected};
        final result = await showDialog<Set<String>>(
          context: context,
          builder: (ctx) => StatefulBuilder(
            builder: (ctx, setS) => AlertDialog(
              title: Text(context.tr('pr.status')),
              content: SizedBox(
                width: 320,
                child: ListView(
                  shrinkWrap: true,
                  children: [
                    for (final s in prStatuses)
                      CheckboxListTile(
                        dense: true,
                        value: temp.contains(s),
                        title: Text(context.label(s)),
                        onChanged: (v) => setS(() => v == true ? temp.add(s) : temp.remove(s)),
                      ),
                  ],
                ),
              ),
              actions: [
                TextButton(onPressed: () => Navigator.pop(ctx, <String>{}), child: Text(context.tr('common.all'))),
                FilledButton(onPressed: () => Navigator.pop(ctx, temp), child: Text(context.tr('common.confirm'))),
              ],
            ),
          ),
        );
        if (result != null) onChanged(result);
      },
    );
  }
}
