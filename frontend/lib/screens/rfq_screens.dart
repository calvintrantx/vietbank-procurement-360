import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

/// Danh sách RFQ/RFP; tạo mới theo một PR.
class RfqListScreen extends StatefulWidget {
  const RfqListScreen({super.key});

  @override
  State<RfqListScreen> createState() => _RfqListScreenState();
}

class _RfqListScreenState extends State<RfqListScreen> {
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
      final r = await _api.get('/rfqs') as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _create() async {
    List<Map> prs;
    try {
      prs = ((await _api.get('/prs', query: {'page_size': '100'}) as Map)['items'] as List).cast<Map>().where((p) => !['CLOSED', 'CANCELLED'].contains(p['status'])).toList();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      return;
    }
    if (!mounted) return;
    final v = await showFormDialog(context, title: context.tr('rfq.create'), note: context.tr('rfq.create_note'), fields: [
      FieldSpec('pr_id', context.tr('rfq.pr'), type: FieldType.select, required: true, options: [for (final p in prs) ('${p['id']}', '${p['code']} · ${p['title']}')]),
      FieldSpec('kind', context.tr('rfq.kind'), type: FieldType.select, required: true, initial: 'RFQ', options: [('RFQ', 'RFQ'), ('RFP', 'RFP')]),
      FieldSpec('title', context.tr('rfq.title'), required: true, maxLength: 300),
      FieldSpec('due_date', context.tr('rfq.due_date'), type: FieldType.date),
    ]);
    if (v == null || !mounted) return;
    try {
      final r = await _api.post('/rfqs', v) as Map;
      if (mounted) context.go('/rfqs/${r['id']}');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final manage = context.watch<AppState>().user!.can('rfq.manage');
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(
          spacing: 12,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Text(context.tr('nav.rfq'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
            if (manage) FilledButton.icon(key: const Key('rfq-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('rfq.create'))),
          ],
        ),
        const SizedBox(height: 12),
        if (_items!.isEmpty) Text(context.tr('common.empty')),
        for (final r in _items!)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: ListTile(
              key: Key('rfq-${r['code']}'),
              title: Text('${r['code']} · ${r['title']}', style: const TextStyle(fontWeight: FontWeight.w600)),
              subtitle: Text('${r['kind']} · ${r['pr_code']} · ${context.tr('rfq.counts', {'i': r['invited_count'] ?? 0, 'q': r['quote_count'] ?? 0})}'),
              trailing: Tag(context.label(r['status'] as String), status: r['status'] == 'AWARDED' ? 'ACTIVE' : (r['status'] == 'CANCELLED' ? 'CANCELLED' : 'ON_HOLD')),
              onTap: () => context.go('/rfqs/${r['id']}'),
            ),
          ),
      ],
    );
  }
}

class RfqDetailScreen extends StatefulWidget {
  const RfqDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<RfqDetailScreen> createState() => _RfqDetailScreenState();
}

class _RfqDetailScreenState extends State<RfqDetailScreen> {
  Map<String, dynamic>? _r;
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
      final r = await _api.get('/rfqs/${widget.id}') as Map;
      if (mounted) setState(() => _r = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<dynamic> Function() fn, {String? ok}) async {
    try {
      await fn();
      if (ok != null && mounted) showSnack(context, context.tr(ok));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _invite() async {
    final vendors = ((await _api.get('/vendors', query: {'status': 'ACTIVE', 'page_size': '100'}) as Map)['items'] as List).cast<Map>();
    final invited = {for (final i in (_r!['invitations'] as List).cast<Map>()) i['vendor_id']};
    if (!mounted) return;
    final v = await showFormDialog(context, title: context.tr('rfq.invite'), fields: [
      FieldSpec('vendor_id', context.tr('rfq.vendor'), type: FieldType.select, required: true, options: [for (final x in vendors) if (!invited.contains(x['id'])) ('${x['id']}', '${x['code']} · ${x['name']}')]),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/rfqs/${widget.id}/invitations', v));
  }

  Future<void> _addQuote() async {
    final items = (_r!['items'] as List).cast<Map>();
    final pending = (_r!['invitations'] as List).cast<Map>().where((i) => i['has_quote'] != true && i['vendor_status'] == 'ACTIVE').toList();
    final v = await showFormDialog(context, title: context.tr('rfq.quote_add'), note: context.tr('rfq.quote_note'), fields: [
      FieldSpec('vendor_id', context.tr('rfq.vendor'), type: FieldType.select, required: true, options: [for (final i in pending) ('${i['vendor_id']}', '${i['vendor_code']} · ${i['vendor_name']}')]),
      FieldSpec('vat_rate', context.tr('rfq.vat'), type: FieldType.number, initial: '10'),
      FieldSpec('delivery_days', context.tr('rfq.delivery_days'), type: FieldType.number),
      FieldSpec('payment_terms', context.tr('rfq.payment_terms')),
      for (final it in items) FieldSpec('p_${it['id']}', '${it['line_no']}. ${it['description']} (${it['quantity']} ${it['uom']})', type: FieldType.money, required: true),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/rfqs/${widget.id}/quotes', {
      'vendor_id': v['vendor_id'],
      if (v['vat_rate'] != null) 'vat_rate': v['vat_rate'],
      if (v['delivery_days'] != null) 'delivery_days': int.tryParse(v['delivery_days']!),
      if (v['payment_terms'] != null) 'payment_terms': v['payment_terms'],
      'lines': [for (final it in items) {'rfq_item_id': it['id'], 'unit_price': v['p_${it['id']}']}],
    }), ok: 'rfq.quote_saved');
  }

  Future<void> _award() async {
    final cmp = (_r!['comparison'] as Map).cast<String, dynamic>();
    final quotes = (cmp['quotes'] as List).cast<Map>();
    final v = await showFormDialog(context, title: context.tr('rfq.award'), note: context.tr('rfq.award_note'), fields: [
      FieldSpec('vendor_id', context.tr('rfq.vendor'), type: FieldType.select, required: true, initial: '${cmp['lowest_vendor_id']}', options: [for (final q in quotes) ('${q['vendor_id']}', '${q['vendor_code']} · ${q['vendor_name']}')]),
      FieldSpec('reason', context.tr('common.reason'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/rfqs/${widget.id}/award', v), ok: 'rfq.awarded');
  }

  Future<void> _cancel() async {
    final reason = await askComment(context, title: context.tr('rfq.cancel'), required: true, label: context.tr('common.reason'));
    if (reason == null) return;
    await _run(() => _api.post('/rfqs/${widget.id}/cancel', {'reason': reason}));
  }

  Future<void> _toTtms() async {
    try {
      final d = await _api.get('/rfqs/${widget.id}/ttms-draft') as Map;
      final t = await _api.post('/ttms', {
        'title': d['title'],
        'lines': [
          for (final l in (d['lines'] as List).cast<Map>())
            {...l, 'quantity': (num.parse('${l['quantity']}')).toString()},
        ],
      });
      if (mounted) {
        showSnack(context, context.tr('rfq.ttms_created', {'code': '${(t as Map)['code']}'}));
        context.go('/ttms');
      }
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_r == null) return LoadingOrError(error: _error, onRetry: _load);
    final r = _r!;
    final status = r['status'] as String;
    final manage = r['can_manage'] == true;
    final canAward = r['can_award'] == true;
    final lang = context.lang;
    final cmp = (r['comparison'] as Map).cast<String, dynamic>();
    final quotes = (cmp['quotes'] as List).cast<Map>();
    final items = (cmp['items'] as List).cast<Map>();
    final cur = r['currency'] as String;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Row(children: [
          IconButton(onPressed: () => context.go('/rfqs'), icon: const Icon(Icons.arrow_back)),
          Expanded(child: Text('${r['code']} · ${r['title']}', style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
          Tag(context.label(status), status: status == 'AWARDED' ? 'ACTIVE' : (status == 'CANCELLED' ? 'CANCELLED' : 'ON_HOLD')),
        ]),
        Padding(
          padding: const EdgeInsets.fromLTRB(48, 4, 0, 12),
          child: Text('${r['kind']} · ${r['pr_code']} · ${r['pr_title']}${r['due_date'] != null ? ' · ${context.tr('rfq.due_date')}: ${formatDate('${r['due_date']}')}' : ''}'),
        ),
        Wrap(spacing: 8, runSpacing: 8, children: [
          if (manage && ['DRAFT', 'ISSUED'].contains(status)) OutlinedButton.icon(key: const Key('rfq-invite'), onPressed: _invite, icon: const Icon(Icons.person_add_alt, size: 18), label: Text(context.tr('rfq.invite'))),
          if (manage && status == 'DRAFT') FilledButton(key: const Key('rfq-issue'), onPressed: () => _run(() => _api.post('/rfqs/${widget.id}/issue')), child: Text(context.tr('rfq.issue'))),
          if (manage && status == 'ISSUED') OutlinedButton.icon(key: const Key('rfq-quote'), onPressed: _addQuote, icon: const Icon(Icons.request_quote_outlined, size: 18), label: Text(context.tr('rfq.quote_add'))),
          if (manage && status == 'ISSUED') FilledButton(key: const Key('rfq-close'), onPressed: () => _run(() => _api.post('/rfqs/${widget.id}/close')), child: Text(context.tr('rfq.close'))),
          if (canAward && status == 'CLOSED') FilledButton(key: const Key('rfq-award'), onPressed: _award, child: Text(context.tr('rfq.award'))),
          if (status == 'AWARDED' && manage) FilledButton(key: const Key('rfq-ttms'), onPressed: _toTtms, child: Text(context.tr('rfq.to_ttms'))),
          if (manage && !['AWARDED', 'CANCELLED'].contains(status)) TextButton(onPressed: _cancel, child: Text(context.tr('rfq.cancel'))),
        ]),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('rfq.invited'),
          child: (r['invitations'] as List).isEmpty
              ? Text(context.tr('common.empty'))
              : Column(children: [
                  for (final i in (r['invitations'] as List).cast<Map>())
                    ListTile(dense: true, contentPadding: EdgeInsets.zero, title: Text('${i['vendor_code']} · ${i['vendor_name']}'), trailing: Icon(i['has_quote'] == true ? Icons.check_circle : Icons.hourglass_empty, size: 18)),
                ]),
        ),
        if (status == 'AWARDED')
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: SectionCard(
              title: context.tr('rfq.winner'),
              child: Text('${quotes.where((q) => q['vendor_id'] == r['awarded_vendor_id']).map((q) => '${q['vendor_code']} · ${q['vendor_name']}').firstOrNull ?? ''}${r['award_reason'] != null ? '\n${r['award_reason']}' : ''}'),
            ),
          ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('rfq.compare'),
          child: quotes.isEmpty
              ? Text(context.tr('rfq.no_quotes'))
              : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  if (cmp['fewer_than_three'] == true) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(context.tr('rfq.fewer_than_three'), style: TextStyle(color: Theme.of(context).colorScheme.error))),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: DataTable(
                      columnSpacing: 20,
                      columns: [
                        DataColumn(label: Text(context.tr('rfq.item'))),
                        for (final q in quotes) DataColumn(label: Text('${q['vendor_code']}\n${q['vendor_name']}', style: const TextStyle(fontSize: 12)), numeric: true),
                      ],
                      rows: [
                        for (final it in items)
                          DataRow(cells: [
                            DataCell(Text('${it['line_no']}. ${it['description']} (${it['quantity']} ${it['uom']})')),
                            for (final q in quotes)
                              DataCell(() {
                                final pr = (it['prices'] as List).cast<Map>().firstWhere((x) => x['vendor_id'] == q['vendor_id']);
                                return Text(formatMoney('${pr['unit_price']}', cur, lang), style: TextStyle(fontWeight: pr['is_lowest'] == true ? FontWeight.w700 : null, color: pr['is_lowest'] == true ? Colors.green.shade700 : null));
                              }()),
                          ]),
                        DataRow(cells: [DataCell(Text(context.tr('rfq.before_vat'))), for (final q in quotes) DataCell(Text(formatMoney('${q['amount_before_vat']}', cur, lang)))]),
                        DataRow(cells: [DataCell(Text('${context.tr('rfq.vat')} (%)')), for (final q in quotes) DataCell(Text('${q['vat_rate']}'))]),
                        DataRow(cells: [DataCell(Text(context.tr('rfq.total'), style: const TextStyle(fontWeight: FontWeight.w700))), for (final q in quotes) DataCell(Text(formatMoney('${q['total_amount']}', cur, lang), style: const TextStyle(fontWeight: FontWeight.w700)))]),
                        DataRow(cells: [DataCell(Text(context.tr('rfq.rank'))), for (final q in quotes) DataCell(Text('#${q['rank']}${q['delta_pct'] != null && '${q['delta_pct']}' != '0.00' ? ' (+${q['delta_pct']}%)' : ''}'))]),
                        DataRow(cells: [DataCell(Text(context.tr('rfq.delivery_days'))), for (final q in quotes) DataCell(Text('${q['delivery_days'] ?? '—'}'))]),
                      ],
                    ),
                  ),
                ]),
        ),
      ],
    );
  }
}
