import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';

/// Price Benchmark (Phase MN-4b, REQ-MN-021 price benchmark): tra cứu đơn giá trúng thầu lịch sử theo từ khoá hoặc SKU,
/// trong phạm vi RFx người dùng được xem. Chỉ đọc; không gửi cho NCC.
class BenchmarkScreen extends StatefulWidget {
  const BenchmarkScreen({super.key});

  @override
  State<BenchmarkScreen> createState() => _BenchmarkScreenState();
}

class _BenchmarkScreenState extends State<BenchmarkScreen> {
  final _q = TextEditingController();
  bool _bySku = false;
  bool _loading = false;
  Map<String, dynamic>? _data;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  Future<void> _search() async {
    final q = _q.text.trim();
    if (q.length < (_bySku ? 1 : 2)) {
      showSnack(context, context.tr('bm.query_hint'), error: true);
      return;
    }
    setState(() => _loading = true);
    try {
      final r = await _api.get('/rfqs/benchmark', query: {_bySku ? 'sku' : 'q': q}) as Map;
      if (mounted) setState(() => _data = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final stats = ((_data?['stats'] as List?) ?? const []).cast<Map>();
    final items = ((_data?['items'] as List?) ?? const []).cast<Map>();
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(context.tr('bm.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(context.tr('bm.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: 12),
        Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          SizedBox(
            width: 360,
            child: TextField(
              key: const Key('bm-query'),
              controller: _q,
              decoration: InputDecoration(prefixIcon: const Icon(Icons.search), labelText: context.tr(_bySku ? 'bm.sku' : 'bm.keyword')),
              onSubmitted: (_) => _search(),
            ),
          ),
          ChoiceChip(key: const Key('bm-mode-kw'), label: Text(context.tr('bm.mode_kw')), selected: !_bySku, onSelected: (_) => setState(() => _bySku = false)),
          ChoiceChip(key: const Key('bm-mode-sku'), label: Text(context.tr('bm.mode_sku')), selected: _bySku, onSelected: (_) => setState(() => _bySku = true)),
          FilledButton.icon(key: const Key('bm-search'), onPressed: _loading ? null : _search, icon: const Icon(Icons.price_check_outlined), label: Text(context.tr('bm.search'))),
        ]),
        const SizedBox(height: 16),
        if (_loading) const Center(child: CircularProgressIndicator()),
        if (_data != null && items.isEmpty) Text(context.tr('bm.empty'), key: const Key('bm-empty')),
        if (stats.isNotEmpty)
          SectionCard(
            title: context.tr('bm.summary'),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              for (final s in stats)
                Padding(
                  padding: const EdgeInsets.only(bottom: 4),
                  child: Text(
                    key: Key('bm-stat-${s['currency']}-${s['uom']}'),
                    '${s['uom']} · ${s['currency']} · ${context.tr('bm.stats', {'n': s['n']})} · ${context.tr('bm.min')} ${formatMoney('${s['min_price']}', '${s['currency']}', lang)} · ${context.tr('bm.avg')} ${formatMoney('${s['avg_price']}', '${s['currency']}', lang)} · ${context.tr('bm.max')} ${formatMoney('${s['max_price']}', '${s['currency']}', lang)} · ${context.tr('bm.latest')} ${formatMoney('${s['latest_price']}', '${s['currency']}', lang)}',
                  ),
                ),
              const SizedBox(height: 4),
              Text('${_data!['note']}', style: Theme.of(context).textTheme.bodySmall),
            ]),
          ),
        const SizedBox(height: 12),
        for (final it in items)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: ListTile(
              key: Key('bm-row-${it['rfq_code']}-${it['description']}'),
              title: Text('${it['description']}${it['sku'] != null ? ' · ${it['sku']}' : ''}'),
              subtitle: Text([
                '${it['rfq_code']} · ${it['rfq_title']}',
                '${it['vendor_code']} · ${it['vendor_name']}',
                '${it['quantity']} ${it['uom']}',
                if (it['awarded_at'] != null) formatDate('${it['awarded_at']}'),
              ].join(' · ')),
              trailing: Text(formatMoney('${it['unit_price']}', '${it['currency']}', lang), style: const TextStyle(fontWeight: FontWeight.w700)),
              onTap: () => context.go('/rfqs/${it['rfq_id']}'),
            ),
          ),
      ],
    );
  }
}
