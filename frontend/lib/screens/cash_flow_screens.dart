import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';
import 'contract_screens.dart';

/// Lịch thanh toán & dòng tiền (Menu 07, REQ-MN-038–040, AT-MN-23, 25, 26).
/// Số liệu do máy chủ tính (BigInt, VND); màn hình chỉ hiển thị.
class CashFlowScreen extends StatefulWidget {
  const CashFlowScreen({super.key, this.packageId, this.embedded = false});

  /// Khi có: dòng tiền của các hợp đồng thuộc gói (dùng trong chi tiết gói).
  final String? packageId;
  final bool embedded;

  @override
  State<CashFlowScreen> createState() => _CashFlowScreenState();
}

class _CashFlowScreenState extends State<CashFlowScreen> {
  late String _from;
  int _months = 12;
  Map<String, dynamic>? _data;
  Object? _error;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    final n = DateTime.now();
    final start = DateTime(n.year, n.month - 2);
    _from = '${start.year}-${start.month.toString().padLeft(2, '0')}';
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await _api.get('/contracts/cash-flow', query: {'from': _from, 'months': _months, if (widget.packageId != null) 'package_id': widget.packageId}) as Map;
      if (mounted) setState(() => _data = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  List<String> _monthOptions() {
    final n = DateTime.now();
    return [
      for (var i = -12; i <= 6; i++)
        () {
          final d = DateTime(n.year, n.month + i);
          return '${d.year}-${d.month.toString().padLeft(2, '0')}';
        }(),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final d = _data;
    if (d == null) return LoadingOrError(error: _error, onRetry: _load);
    final lang = context.read<AppState>().locale.languageCode;
    String m(Object? v) => formatMoney('${v ?? 0}', 'VND', lang);
    final months = (d['months'] as List).cast<Map>();
    final schedule = (d['schedule'] as List).cast<Map>();
    final totals = (d['totals'] as Map).cast<String, dynamic>();
    final maxV = months.fold<double>(1, (a, r) => [a, double.parse('${r['planned']}'), double.parse('${r['actual']}'), double.parse('${r['forecast']}')].reduce((x, y) => x > y ? x : y));
    final err = Theme.of(context).colorScheme.error;
    Widget bar(Object? v, Color c) => Container(height: 6, width: 160 * (double.parse('${v ?? 0}').abs() / maxV), color: c);
    final scheme = Theme.of(context).colorScheme;
    final content = <Widget>[
      if (!widget.embedded) ...[
        Text(context.tr('cash.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(context.tr('cash.hint'), style: TextStyle(color: scheme.onSurfaceVariant)),
        const SizedBox(height: 12),
      ],
      Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        Text(context.tr('cash.from')),
        DropdownButton<String>(
          key: const Key('cf-from'),
          value: _monthOptions().contains(_from) ? _from : null,
          items: [for (final o in _monthOptions()) DropdownMenuItem(value: o, child: Text(o))],
          onChanged: (v) {
            if (v == null) return;
            setState(() => _from = v);
            _load();
          },
        ),
        Text(context.tr('cash.months')),
        DropdownButton<int>(
          key: const Key('cf-months'),
          value: _months,
          items: [for (final n in const [6, 12, 24]) DropdownMenuItem(value: n, child: Text('$n'))],
          onChanged: (v) {
            if (v == null) return;
            setState(() => _months = v);
            _load();
          },
        ),
      ]),
      const SizedBox(height: 8),
      Wrap(spacing: 12, runSpacing: 8, children: [
        _Kpi(key: const Key('cf-total-planned'), label: context.tr('cash.total_planned'), value: m(totals['planned'])),
        _Kpi(key: const Key('cf-total-actual'), label: context.tr('cash.total_actual'), value: m(totals['actual'])),
        _Kpi(key: const Key('cf-total-outstanding'), label: context.tr('cash.total_outstanding'), value: m(totals['outstanding'])),
        _Kpi(label: context.tr('cash.overdue'), value: '${d['overdue']}', color: (d['overdue'] as num) > 0 ? err : null),
        _Kpi(label: context.tr('cash.awaiting'), value: '${d['awaiting_trigger']}'),
        _Kpi(label: context.tr('cash.contracts'), value: '${d['contracts']}'),
      ]),
      const SizedBox(height: 12),
      SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: DataTable(
          key: const Key('cf-table'),
          columns: [
            DataColumn(label: Text(context.tr('cash.month'))),
            DataColumn(label: Text(context.tr('cash.planned')), numeric: true),
            DataColumn(label: Text(context.tr('cash.actual')), numeric: true),
            DataColumn(label: Text(context.tr('cash.variance')), numeric: true),
            DataColumn(label: Text(context.tr('cash.forecast')), numeric: true),
            const DataColumn(label: Text('')),
          ],
          rows: [
            for (final r in months)
              DataRow(key: ValueKey('cf-${r['month']}'), cells: [
                DataCell(Text('${r['month']}', style: TextStyle(fontWeight: r['is_past'] == true ? FontWeight.normal : FontWeight.w600))),
                DataCell(Text(m(r['planned']))),
                DataCell(Text(m(r['actual']))),
                DataCell(Text(m(r['variance']), style: TextStyle(color: '${r['variance']}'.startsWith('-') && r['is_past'] == true ? err : null))),
                DataCell(Text(m(r['forecast']))),
                DataCell(Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start, children: [
                  bar(r['planned'], scheme.outline), const SizedBox(height: 2), bar(r['actual'], scheme.primary), const SizedBox(height: 2), bar(r['forecast'], scheme.tertiary),
                ])),
              ]),
            if ('${(d['unscheduled'] as Map)['planned']}' != '0')
              DataRow(cells: [
                DataCell(Text(context.tr('cash.unscheduled'))),
                DataCell(Text(m((d['unscheduled'] as Map)['planned']))),
                const DataCell(Text('')), const DataCell(Text('')),
                DataCell(Text(m((d['unscheduled'] as Map)['forecast']))),
                const DataCell(Text('')),
              ]),
          ],
        ),
      ),
      const SizedBox(height: 16),
      Text(context.tr('cash.schedule'), style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
      if (schedule.isEmpty) Padding(padding: const EdgeInsets.all(12), child: Text(context.tr('cash.empty'))),
      for (final s in schedule)
        Card(
          margin: const EdgeInsets.only(top: 6),
          child: ListTile(
            key: Key('cf-ms-${s['code']}'),
            onTap: () => showContractDialog(context, s['contract_id'] as String).then((_) => _load()),
            title: Text('${s['contract_code']} · #${s['seq']} ${s['description']}'),
            subtitle: Text([
              '${s['vendor_name']}',
              context.tr('ct.ms.tr.${s['trigger_type']}'),
              context.tr('ct.ms.basis.${s['due_basis']}').replaceAll(' N ', ' ${s['due_days']} '),
              '${context.tr('ct.ms.due_date')}: ${s['due_date'] != null ? formatDate('${s['due_date']}') : context.tr('ct.ms.waiting_event')}',
              '${context.tr('cash.planned')}: ${m(s['planned_vnd'])}',
              '${context.tr('ct.paid')}: ${m(s['paid_vnd'])}',
              '${context.tr('cash.outstanding')}: ${m(s['outstanding_vnd'])}',
            ].join(' · ')),
            trailing: Tag(context.tr('ct.ms.st.${s['derived_status']}'), status: '${s['derived_status']}'),
          ),
        ),
    ];
    if (widget.embedded) return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: content);
    return RefreshIndicator(onRefresh: _load, child: ListView(padding: const EdgeInsets.all(16), children: content));
  }
}

class _Kpi extends StatelessWidget {
  const _Kpi({super.key, required this.label, required this.value, this.color});
  final String label;
  final String value;
  final Color? color;

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        Text(label, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 12)),
        const SizedBox(height: 2),
        Text(value, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16, color: color)),
      ]),
    ),
  );
}

/// Gia hạn & hạn báo trước (Menu 07, AT-MN-20, 21): hợp đồng sắp đến hạn báo trước, sắp xếp theo hạn báo trước.
class ContractRenewalsScreen extends StatefulWidget {
  const ContractRenewalsScreen({super.key});

  @override
  State<ContractRenewalsScreen> createState() => _ContractRenewalsScreenState();
}

class _ContractRenewalsScreenState extends State<ContractRenewalsScreen> {
  int? _within = 90;
  bool _autoOnly = false;
  bool _missedOnly = false;
  List<Map<String, dynamic>>? _items;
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
      final r = await _api.get('/contracts', query: {
        'page_size': 200, 'sort': 'renewal_notice_deadline', 'status': 'ACTIVE',
        if (_missedOnly) 'notice_missed': true else if (_within != null) 'notice_within_days': _within,
        if (_autoOnly) 'auto_renewal': true,
      }) as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final err = Theme.of(context).colorScheme.error;
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(context.tr('rn.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text(context.tr('rn.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 8),
          Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Text(context.tr('rn.within')),
            DropdownButton<int?>(
              key: const Key('rn-within'),
              value: _within,
              items: [
                DropdownMenuItem(value: null, child: Text(context.tr('common.all'))),
                for (final d in const [14, 30, 60, 90, 180]) DropdownMenuItem(value: d, child: Text(context.tr('rn.within_days', {'n': d}))),
              ],
              onChanged: _missedOnly ? null : (v) {
                setState(() => _within = v);
                _load();
              },
            ),
            FilterChip(key: const Key('rn-auto'), label: Text(context.tr('rn.auto_only')), selected: _autoOnly, onSelected: (v) {
              setState(() => _autoOnly = v);
              _load();
            }),
            FilterChip(key: const Key('rn-missed'), label: Text(context.tr('rn.missed_only')), selected: _missedOnly, onSelected: (v) {
              setState(() => _missedOnly = v);
              _load();
            }),
          ]),
          const SizedBox(height: 8),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('rn.empty'))),
          for (final c in _items!)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('rn-${c['code']}'),
                onTap: () => showContractDialog(context, c['id'] as String).then((_) => _load()),
                leading: Icon(c['auto_renewal'] == true ? Icons.autorenew : Icons.event_repeat_outlined),
                title: Text('${c['code']} · ${c['title']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text([
                  '${c['vendor_name']}',
                  if (c['renewal_notice_deadline'] != null)
                    '${context.tr('ct.rn.notice_deadline')}: ${formatDate('${c['renewal_notice_deadline']}')} (${daysText(context, c['days_to_notice'])})',
                  '${context.tr('ct.expiry')}: ${formatDate('${c['expiry_date'] ?? ''}')}',
                  '${context.tr('ct.rn.decision')}: ${context.tr('ct.rn.dec.${c['renewal_decision'] ?? 'PENDING'}')}',
                  if (c['renewal_owner_name'] != null) '${context.tr('ct.rn.owner')}: ${c['renewal_owner_name']}',
                ].join('  ·  ')),
                trailing: c['notice_missed'] == true
                    ? Tag(context.tr('ct.rn.missed'), status: 'REJECTED')
                    : Text(daysText(context, c['days_to_notice']), style: TextStyle(fontWeight: FontWeight.w700, color: (c['days_to_notice'] as num? ?? 99) <= 14 ? err : null)),
              ),
            ),
        ],
      ),
    );
  }
}
