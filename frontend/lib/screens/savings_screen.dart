import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';

/// Savings & Cost Analysis (Phase MN-4a): RFx đã chọn NCC trong phạm vi, tổng theo tiền tệ, từ điển chỉ số tài chính.
class SavingsScreen extends StatefulWidget {
  const SavingsScreen({super.key});

  @override
  State<SavingsScreen> createState() => _SavingsScreenState();
}

class _SavingsScreenState extends State<SavingsScreen> {
  Map<String, dynamic>? _data;
  List<Map>? _dict;
  Map<String, dynamic>? _policy;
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
      final r = await _api.get('/rfqs/savings') as Map;
      final d = await _api.get('/rfqs/financial-dictionary') as Map;
      if (mounted) {
        setState(() {
          _data = r.cast<String, dynamic>();
          _dict = (d['items'] as List).cast<Map>();
          _policy = (d['cost_avoidance_policy'] as Map?)?.cast<String, dynamic>();
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_data == null) return LoadingOrError(error: _error, onRetry: _load);
    final lang = context.lang;
    final items = (_data!['items'] as List).cast<Map>();
    final totals = (_data!['totals'] as List).cast<Map>();
    final theme = Theme.of(context);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(context.tr('savings.title'), style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(context.tr('savings.hint')),
        if (_policy != null)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(
              key: const Key('savings-policy'),
              '${context.tr('savings.basis')}: ${context.tr('savings.basis.${_policy!['basis']}')} · ${context.tr('savings.policy_source')}: ${_policy!['source']}${_policy!['finance_confirmed'] == true ? '' : ' · ${context.tr('savings.pending_finance')}'}',
              style: TextStyle(color: _policy!['finance_confirmed'] == true ? null : Colors.orange.shade800, fontWeight: FontWeight.w600),
            ),
          ),
        const SizedBox(height: 12),
        Wrap(spacing: 12, runSpacing: 12, children: [
          for (final t in totals)
            SizedBox(
              width: 360,
              child: Card(
                key: Key('savings-total-${t['currency']}'),
                child: Padding(
                  padding: const EdgeInsets.all(16),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text('${t['currency']} · ${context.tr('savings.count', {'n': t['rfq_count']})}', style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
                    const SizedBox(height: 8),
                    Text('${context.tr('savings.initial')}: ${formatMoney('${t['initial_quote']}', '${t['currency']}', lang)}'),
                    Text('${context.tr('savings.final')}: ${formatMoney('${t['final_price']}', '${t['currency']}', lang)}'),
                    Text('${context.tr('savings.negotiated')}: ${formatMoney('${t['negotiated_savings']}', '${t['currency']}', lang)} (${t['negotiated_savings_pct']}%)',
                        style: TextStyle(fontWeight: FontWeight.w700, color: Colors.green.shade700)),
                    Text('${context.tr('savings.avoidance')}: ${formatMoney('${t['cost_avoidance']}', '${t['currency']}', lang)}'),
                  ]),
                ),
              ),
            ),
        ]),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('savings.rfq'),
          child: items.isEmpty
              ? Text(context.tr('savings.empty'))
              : SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: DataTable(columnSpacing: 20, columns: [
                    DataColumn(label: Text(context.tr('savings.rfq'))),
                    DataColumn(label: Text(context.tr('rfq.vendor'))),
                    DataColumn(label: Text(context.tr('savings.initial')), numeric: true),
                    DataColumn(label: Text(context.tr('savings.final')), numeric: true),
                    DataColumn(label: Text(context.tr('savings.negotiated')), numeric: true),
                    DataColumn(label: Text(context.tr('savings.avoidance')), numeric: true),
                    DataColumn(label: Text(context.tr('savings.budget_variance')), numeric: true),
                  ], rows: [
                    for (final r in items)
                      () {
                        final s = (r['savings'] as Map).cast<String, dynamic>();
                        final cur = '${r['currency']}';
                        return DataRow(
                          onSelectChanged: (_) => context.go('/rfqs/${r['id']}'),
                          cells: [
                            DataCell(Text('${r['code']} · ${r['title']}', key: Key('savings-row-${r['code']}'))),
                            DataCell(Text('${r['awarded_vendor_name'] ?? ''}')),
                            DataCell(Text(formatMoney('${s['initial_quote']}', cur, lang))),
                            DataCell(Text(formatMoney('${s['final_price']}', cur, lang))),
                            DataCell(Text('${formatMoney('${s['negotiated_savings']}', cur, lang)} (${s['negotiated_savings_pct']}%)')),
                            DataCell(Text('${formatMoney('${s['cost_avoidance']}', cur, lang)} (${s['cost_avoidance_pct']}%)')),
                            DataCell(Text(s['budget_variance'] == null ? '—' : formatMoney('${s['budget_variance']}', 'VND', lang))),
                          ],
                        );
                      }(),
                  ]),
                ),
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('savings.dictionary'),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            for (final d in _dict!)
              ListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                title: Text('${lang == 'vi' ? d['name_vi'] : d['name_en']} (${d['unit']})', style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text('${context.tr('savings.formula')}: ${d['formula']}\n${context.tr('savings.source')}: ${d['source']}${d['note'] != null ? '\n${d['note']}' : ''}'),
              ),
          ]),
        ),
      ],
    );
  }
}
