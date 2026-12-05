import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/file_saver.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

/// Danh sách RFI / RFQ / RFP; tạo mới theo một PR hoặc RFx độc lập (Phase MN-4a). `kind` lấy từ route `/rfqs?kind=RFI`.
class RfqListScreen extends StatefulWidget {
  const RfqListScreen({super.key, this.kind});
  final String? kind;

  @override
  State<RfqListScreen> createState() => _RfqListScreenState();
}

class _RfqListScreenState extends State<RfqListScreen> {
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
      final r = await _api.get('/rfqs', query: {'kind': ?_kind}) as Map;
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
    final v = await showFormDialog(context, title: context.tr('rfq.create'), note: context.tr('rfx.create_note'), fields: [
      FieldSpec('pr_id', context.tr('rfq.pr'), type: FieldType.select, initial: '', options: [('', context.tr('rfx.standalone')), for (final p in prs) ('${p['id']}', '${p['code']} · ${p['title']}')]),
      FieldSpec('kind', context.tr('rfq.kind'), type: FieldType.select, required: true, initial: _kind ?? 'RFQ', options: const [('RFI', 'RFI'), ('RFQ', 'RFQ'), ('RFP', 'RFP')]),
      FieldSpec('title', context.tr('rfq.title'), required: true, maxLength: 300),
      FieldSpec('due_date', context.tr('rfq.due_date'), type: FieldType.date),
      FieldSpec('clarification_deadline', context.tr('rfx.clarification_deadline'), type: FieldType.date),
      FieldSpec('evaluation_method', context.tr('rfx.method'), type: FieldType.select, required: true, initial: 'LOWEST_PRICE',
          options: [for (final m in const ['LOWEST_PRICE', 'WEIGHTED']) (m, context.tr('rfx.method.$m'))]),
      FieldSpec('technical_weight', context.tr('rfx.tw'), type: FieldType.number),
      FieldSpec('commercial_weight', context.tr('rfx.cw'), type: FieldType.number),
      FieldSpec('benchmark_amount', context.tr('rfx.benchmark_amount'), type: FieldType.money),
      FieldSpec('benchmark_source', context.tr('rfx.benchmark_source'), maxLength: 500),
      FieldSpec('is_confidential', context.tr('rfx.confidential'), type: FieldType.select, initial: 'false', options: [('false', context.tr('rfx.no')), ('true', context.tr('rfx.yes'))]),
      FieldSpec('item_description', context.tr('rfx.item_desc'), maxLength: 500),
      FieldSpec('item_quantity', context.tr('rfx.item_qty'), type: FieldType.number),
      FieldSpec('item_uom', context.tr('rfx.item_uom'), maxLength: 30),
    ]);
    if (v == null || !mounted) return;
    try {
      final r = await _api.post('/rfqs', rfxCreateBody(v)) as Map;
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
        const SizedBox(height: 8),
        Wrap(spacing: 8, children: [
          for (final k in const [null, 'RFI', 'RFQ', 'RFP'])
            ChoiceChip(
              key: Key('rfx-kind-${k ?? 'ALL'}'),
              label: Text(k ?? context.tr('rfx.all')),
              selected: _kind == k,
              onSelected: (_) {
                setState(() => _kind = k);
                _load();
              },
            ),
        ]),
        const SizedBox(height: 12),
        if (_items!.isEmpty) Text(context.tr('common.empty')),
        for (final r in _items!)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: ListTile(
              key: Key('rfq-${r['code']}'),
              title: Text('${r['code']} · ${r['title']}', style: const TextStyle(fontWeight: FontWeight.w600)),
              subtitle: Text('${r['kind']} · ${r['pr_code'] ?? context.tr('rfx.standalone_tag')} · ${context.tr('rfq.counts', {'i': r['invited_count'] ?? 0, 'q': r['quote_count'] ?? 0})}'),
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

  /// Cho widget test: thay hộp chọn tệp.
  static Future<({String name, Uint8List bytes})?> Function()? pickOverride;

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
    final v = await showFormDialog(context, title: context.tr('rfq.invite'), note: _r!['category_id'] != null ? context.tr('rfx.invite_note') : null, fields: [
      FieldSpec('vendor_id', context.tr('rfq.vendor'), type: FieldType.select, required: true, options: [for (final x in vendors) if (!invited.contains(x['id'])) ('${x['id']}', '${x['code']} · ${x['name']}')]),
      FieldSpec('exception_reason', context.tr('rfx.exception_reason'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/rfqs/${widget.id}/invitations', {
      'vendor_id': v['vendor_id'],
      if ((v['exception_reason'] ?? '').trim().isNotEmpty) 'exception_reason': v['exception_reason']!.trim(),
    }));
  }

  Future<void> _addQuote() async {
    final items = (_r!['items'] as List).cast<Map>();
    final pending = (_r!['invitations'] as List).cast<Map>().where((i) => i['has_quote'] != true && i['vendor_status'] == 'ACTIVE').toList();
    final v = await showFormDialog(context, title: context.tr('rfq.quote_add'), note: context.tr('rfq.quote_note'), fields: [
      FieldSpec('vendor_id', context.tr('rfq.vendor'), type: FieldType.select, required: true, options: [for (final i in pending) ('${i['vendor_id']}', '${i['vendor_code']} · ${i['vendor_name']}')]),
      FieldSpec('vat_rate', context.tr('rfq.vat'), type: FieldType.number, initial: '10'),
      FieldSpec('delivery_days', context.tr('rfq.delivery_days'), type: FieldType.number),
      FieldSpec('payment_terms', context.tr('rfq.payment_terms')),
      FieldSpec('other_costs', context.tr('rfx.other_costs'), type: FieldType.money),
      FieldSpec('quote_ref', context.tr('rfx.quote_ref'), maxLength: 100),
      for (final it in items) FieldSpec('p_${it['id']}', '${it['line_no']}. ${it['description']} (${it['quantity']} ${it['uom']})', type: FieldType.money, required: true),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/rfqs/${widget.id}/quotes', {'vendor_id': v['vendor_id'], ..._quoteBody(v, items)}), ok: 'rfq.quote_saved');
  }

  Map<String, dynamic> _quoteBody(Map<String, String> v, List<Map> items) => {
    if (v['vat_rate'] != null) 'vat_rate': v['vat_rate'],
    if (v['delivery_days'] != null) 'delivery_days': int.tryParse(v['delivery_days']!),
    if (v['payment_terms'] != null) 'payment_terms': v['payment_terms'],
    if (v['other_costs'] != null) 'other_costs': v['other_costs'],
    if (v['quote_ref'] != null) 'quote_ref': v['quote_ref'],
    'lines': [for (final it in items) {'rfq_item_id': it['id'], 'unit_price': v['p_${it['id']}']}],
  };

  /// Phiên bản báo giá mới: REVISED khi đang phát hành, NEGOTIATED sau khi đóng.
  Future<void> _revise(String kind) async {
    final items = (_r!['items'] as List).cast<Map>();
    final quoted = (_r!['invitations'] as List).cast<Map>().where((i) => i['current_quote_id'] != null).toList();
    final v = await showFormDialog(context, title: context.tr(kind == 'NEGOTIATED' ? 'rfx.negotiate' : 'rfx.revise'), note: context.tr('rfx.revision_note'), fields: [
      FieldSpec('quote_id', context.tr('rfq.vendor'), type: FieldType.select, required: true,
          options: [for (final i in quoted) ('${i['current_quote_id']}', '${i['vendor_code']} · ${i['vendor_name']} · ${context.tr('rfx.revision', {'n': i['revisions'] ?? 1})}')]),
      FieldSpec('vat_rate', context.tr('rfq.vat'), type: FieldType.number, initial: '10'),
      FieldSpec('other_costs', context.tr('rfx.other_costs'), type: FieldType.money),
      FieldSpec('quote_ref', context.tr('rfx.quote_ref'), maxLength: 100),
      for (final it in items) FieldSpec('p_${it['id']}', '${it['line_no']}. ${it['description']} (${it['quantity']} ${it['uom']})', type: FieldType.money, required: true),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/rfqs/${widget.id}/quotes/${v['quote_id']}/revisions', {'kind': kind, ..._quoteBody(v, items)}), ok: 'rfq.quote_saved');
  }

  Future<void> _score() async {
    final quoted = (_r!['invitations'] as List).cast<Map>().where((i) => i['current_quote_id'] != null).toList();
    final v = await showFormDialog(context, title: context.tr('rfx.score'), fields: [
      FieldSpec('vendor_id', context.tr('rfq.vendor'), type: FieldType.select, required: true, options: [for (final i in quoted) ('${i['vendor_id']}', '${i['vendor_code']} · ${i['vendor_name']}')]),
      FieldSpec('technical_score', context.tr('rfx.score_value'), type: FieldType.number, required: true),
      FieldSpec('note', context.tr('rfx.note'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await _run(() => _api.put('/rfqs/${widget.id}/evaluations/${v['vendor_id']}', {'technical_score': v['technical_score'], if (v['note'] != null) 'note': v['note']}));
  }

  Future<void> _linkPr() async {
    List<Map> prs;
    try {
      prs = ((await _api.get('/prs', query: {'page_size': '100'}) as Map)['items'] as List).cast<Map>().where((p) => !['CLOSED', 'CANCELLED'].contains(p['status'])).toList();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      return;
    }
    if (!mounted) return;
    final v = await showFormDialog(context, title: context.tr('rfx.link_pr'), fields: [
      FieldSpec('pr_id', context.tr('rfq.pr'), type: FieldType.select, required: true, options: [for (final p in prs) ('${p['id']}', '${p['code']} · ${p['title']}')]),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/rfqs/${widget.id}/link-pr', {'pr_id': v['pr_id'], 'version': _r!['version']}), ok: 'rfx.linked');
  }

  Future<void> _quoteTemplate() async {
    try {
      final bytes = await _api.getBytes('/rfqs/${widget.id}/quote-template?lang=${context.lang}');
      final path = await saveBytesFile('Quote_${_r!['code']}.xlsx', bytes, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      if (mounted) showSnack(context, path ?? context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  /// Nhập báo giá NCC từ file Excel theo mẫu: kiểm tra + xem trước (không ghi), xác nhận rồi mới ghi.
  Future<void> _importQuote() async {
    ({String name, Uint8List bytes})? file;
    if (RfqDetailScreen.pickOverride != null) {
      file = await RfqDetailScreen.pickOverride!();
    } else {
      final picked = await FilePicker.pickFiles(type: FileType.custom, allowedExtensions: const ['xlsx']);
      if (picked.isNotEmpty) file = (name: picked.first.name, bytes: await picked.first.readAsBytes());
    }
    if (file == null || !mounted) return;
    final path = '/rfqs/${widget.id}/quotes/import';
    try {
      final pv = (await _api.upload(path, {'dry_run': 'true'}, file.name, file.bytes) as Map).cast<String, dynamic>();
      if (!mounted) return;
      final cur = _r!['currency'] as String;
      final vendor = (pv['vendor'] as Map);
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(context.tr('rfx.import_preview')),
          content: SizedBox(
            width: 520,
            child: SingleChildScrollView(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text('${vendor['code']} · ${vendor['name']}', style: const TextStyle(fontWeight: FontWeight.w700)),
                Text('${context.tr('rfx.import_kind')}: ${context.tr('rfx.kind.${pv['kind']}')}'),
                const SizedBox(height: 8),
                for (final l in (pv['lines'] as List).cast<Map>())
                  Text('${l['line_no']}. ${l['description']}: ${l['quantity']} x ${formatMoney('${l['unit_price']}', cur, context.lang)} = ${formatMoney('${l['amount']}', cur, context.lang)}'),
                const Divider(),
                Text('${context.tr('rfq.before_vat')}: ${formatMoney('${pv['amount_before_vat']}', cur, context.lang)}', style: const TextStyle(fontWeight: FontWeight.w700)),
              ]),
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(context.tr('common.cancel'))),
            FilledButton(key: const Key('rfx-import-confirm'), onPressed: () => Navigator.pop(ctx, true), child: Text(context.tr('rfx.import_confirm'))),
          ],
        ),
      );
      if (ok != true || !mounted) return;
      await _run(() => _api.upload(path, const {}, file!.name, file.bytes), ok: 'rfq.quote_saved');
    } on ApiException catch (e) {
      if (!mounted) return;
      final issues = (e.details is Map && (e.details as Map)['issues'] is List) ? ((e.details as Map)['issues'] as List).cast<Map>() : const <Map>[];
      if (issues.isEmpty) {
        showSnack(context, context.errorText(e), error: true);
        return;
      }
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(context.tr('rfx.import_errors', {'n': issues.length})),
          content: SizedBox(
            width: 520,
            child: SingleChildScrollView(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                for (final i in issues) Text('${(i['cell'] ?? '').toString().isEmpty ? '' : '${i['cell']}: '}${i['message']}', key: Key('rfx-import-issue-${i['code']}')),
              ]),
            ),
          ),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(context.tr('common.close')))],
        ),
      );
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  /// Thư mời báo giá (PDF) cho một NCC đã mời, theo mẫu đang hiệu lực hoặc mẫu chọn.
  Future<void> _invitationPdf(Map inv) async {
    String? code;
    try {
      final t = ((await _api.get('/rfqs/document-templates', query: {'scope': 'RFX_INVITATION'}) as Map)['items'] as List).cast<Map>();
      if (t.isNotEmpty && mounted) {
        final v = await showFormDialog(context, title: context.tr('rfx.invitation_pdf'), fields: [
          FieldSpec('template_code', context.tr('rfx.template'), type: FieldType.select, initial: '',
              options: [('', context.tr('rfx.template_default')), for (final x in t) ('${x['code']}', '${x['code']} · ${x['name']} (v${x['version_no']})')]),
        ]);
        if (v == null) return;
        code = (v['template_code'] ?? '').isEmpty ? null : v['template_code'];
      }
      final bytes = await _api.getBytes('/rfqs/${widget.id}/invitation-document?vendor_id=${inv['vendor_id']}${code != null ? '&template_code=$code' : ''}');
      final path = await saveBytesFile('Invitation_${_r!['code']}_${inv['vendor_code']}.pdf', bytes);
      if (mounted) showSnack(context, path ?? context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  /// Benchmark theo từng hạng mục: đơn giá trúng thầu lịch sử cùng SKU / mô tả.
  Future<void> _benchmark() async {
    Map<String, dynamic> b;
    try {
      b = (await _api.get('/rfqs/${widget.id}/benchmark') as Map).cast<String, dynamic>();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      return;
    }
    if (!mounted) return;
    final cur = b['currency'] as String;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(context.tr('bm.title')),
        content: SizedBox(
          width: 640,
          child: SingleChildScrollView(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              if (b['benchmark_amount'] != null) Text('${context.tr('rfx.benchmark_amount')}: ${formatMoney('${b['benchmark_amount']}', cur, context.lang)}${b['benchmark_source'] != null ? ' (${b['benchmark_source']})' : ''}'),
              Text(context.tr('bm.coverage', {'a': (b['coverage'] as Map)['with_history'], 'b': (b['coverage'] as Map)['items']})),
              if (b['estimated_total'] != null) Text('${context.tr('bm.estimated')}: ${formatMoney('${b['estimated_total']}', cur, context.lang)}', key: const Key('bm-estimated'), style: const TextStyle(fontWeight: FontWeight.w700)),
              const Divider(),
              for (final it in (b['items'] as List).cast<Map>())
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text('${it['line_no']}. ${it['description']} (${it['quantity']} ${it['uom']})'),
                  subtitle: Text((it['n'] as int) == 0
                      ? context.tr('bm.no_history')
                      : '${context.tr('bm.stats', {'n': it['n']})} · ${context.tr('bm.min')} ${formatMoney('${it['min_price']}', cur, context.lang)} · ${context.tr('bm.avg')} ${formatMoney('${it['avg_price']}', cur, context.lang)} · ${context.tr('bm.max')} ${formatMoney('${it['max_price']}', cur, context.lang)} · ${context.tr('bm.latest')} ${formatMoney('${it['latest_price']}', cur, context.lang)} (${it['latest_rfq_code']})'),
                ),
              const SizedBox(height: 8),
              Text('${b['note']}', style: Theme.of(context).textTheme.bodySmall),
            ]),
          ),
        ),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(context.tr('common.close')))],
      ),
    );
  }

  Future<void> _award() async {
    final cmp = (_r!['comparison'] as Map).cast<String, dynamic>();
    final quotes = (cmp['quotes'] as List).cast<Map>();
    final v = await showFormDialog(context, title: context.tr('rfq.award'), note: context.tr('rfx.award_note'), fields: [
      FieldSpec('vendor_id', context.tr('rfq.vendor'), type: FieldType.select, required: true, initial: '${cmp['recommended_vendor_id'] ?? cmp['lowest_vendor_id']}', options: [for (final q in quotes) ('${q['vendor_id']}', '${q['vendor_code']} · ${q['vendor_name']}')]),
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
    final weighted = r['evaluation_method'] == 'WEIGHTED';
    final ev = (cmp['evaluation'] as Map?)?.cast<String, dynamic>();
    final evRows = ((ev?['rows'] as List?) ?? const []).cast<Map>();
    final savings = (r['savings'] as Map?)?.cast<String, dynamic>();
    String vendorName(Object? id) => quotes.where((q) => q['vendor_id'] == id).map((q) => '${q['vendor_code']} · ${q['vendor_name']}').firstOrNull ?? '$id';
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
          child: Text([
            '${r['kind']}',
            r['pr_code'] != null ? '${r['pr_code']} · ${r['pr_title']}' : context.tr('rfx.standalone_tag'),
            if (r['due_date'] != null) '${context.tr('rfq.due_date')}: ${formatDate('${r['due_date']}')}',
            if (r['clarification_deadline'] != null) '${context.tr('rfx.clarification_deadline')}: ${formatDate('${r['clarification_deadline']}')}',
            context.tr('rfx.method.${r['evaluation_method'] ?? 'LOWEST_PRICE'}'),
            if (r['is_confidential'] == true) context.tr('rfx.confidential'),
            if (r['category_name'] != null) '${r['category_name']}',
            if (r['benchmark_amount'] != null) '${context.tr('rfx.benchmark_amount')}: ${formatMoney('${r['benchmark_amount']}', '${r['currency']}', context.lang)}',
          ].join(' · ')),
        ),
        if (r['kind'] == 'RFI') Padding(padding: const EdgeInsets.fromLTRB(48, 0, 0, 12), child: Text(context.tr('rfx.rfi_note'))),
        Wrap(spacing: 8, runSpacing: 8, children: [
          if (manage && ['DRAFT', 'ISSUED'].contains(status)) OutlinedButton.icon(key: const Key('rfq-invite'), onPressed: _invite, icon: const Icon(Icons.person_add_alt, size: 18), label: Text(context.tr('rfq.invite'))),
          if (manage && status == 'DRAFT') FilledButton(key: const Key('rfq-issue'), onPressed: () => _run(() => _api.post('/rfqs/${widget.id}/issue')), child: Text(context.tr('rfq.issue'))),
          if (manage && r['kind'] != 'RFI' && status != 'CANCELLED') OutlinedButton.icon(key: const Key('rfx-quote-template'), onPressed: _quoteTemplate, icon: const Icon(Icons.download_outlined, size: 18), label: Text(context.tr('rfx.quote_template'))),
          if (manage && r['kind'] != 'RFI' && ['ISSUED', 'CLOSED'].contains(status)) OutlinedButton.icon(key: const Key('rfx-import'), onPressed: _importQuote, icon: const Icon(Icons.upload_file_outlined, size: 18), label: Text(context.tr('rfx.import'))),
          OutlinedButton.icon(key: const Key('rfx-benchmark'), onPressed: _benchmark, icon: const Icon(Icons.price_check_outlined, size: 18), label: Text(context.tr('bm.title'))),
          if (manage && status == 'ISSUED') OutlinedButton.icon(key: const Key('rfq-quote'), onPressed: _addQuote, icon: const Icon(Icons.request_quote_outlined, size: 18), label: Text(context.tr('rfq.quote_add'))),
          if (manage && status == 'ISSUED' && quotes.isNotEmpty) OutlinedButton(key: const Key('rfx-revise'), onPressed: () => _revise('REVISED'), child: Text(context.tr('rfx.revise'))),
          if (manage && status == 'CLOSED' && r['kind'] != 'RFI' && quotes.isNotEmpty) OutlinedButton(key: const Key('rfx-negotiate'), onPressed: () => _revise('NEGOTIATED'), child: Text(context.tr('rfx.negotiate'))),
          if (manage && weighted && ['ISSUED', 'CLOSED'].contains(status) && quotes.isNotEmpty) OutlinedButton(key: const Key('rfx-score'), onPressed: _score, child: Text(context.tr('rfx.score'))),
          if (manage && r['pr_id'] == null && status != 'CANCELLED') OutlinedButton.icon(key: const Key('rfx-link-pr'), onPressed: _linkPr, icon: const Icon(Icons.link, size: 18), label: Text(context.tr('rfx.link_pr'))),
          if (manage && status == 'ISSUED') FilledButton(key: const Key('rfq-close'), onPressed: () => _run(() => _api.post('/rfqs/${widget.id}/close')), child: Text(context.tr('rfq.close'))),
          if (canAward && status == 'CLOSED') FilledButton(key: const Key('rfq-award'), onPressed: _award, child: Text(context.tr('rfq.award'))),
          if (status == 'AWARDED' && manage && r['pr_id'] != null) FilledButton(key: const Key('rfq-ttms'), onPressed: _toTtms, child: Text(context.tr('rfq.to_ttms'))),
          if (manage && !['AWARDED', 'CANCELLED'].contains(status)) TextButton(onPressed: _cancel, child: Text(context.tr('rfq.cancel'))),
        ]),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('rfq.invited'),
          child: (r['invitations'] as List).isEmpty
              ? Text(context.tr('common.empty'))
              : Column(children: [
                  for (final i in (r['invitations'] as List).cast<Map>())
                    ListTile(
                      key: Key('rfx-inv-${i['vendor_code']}'),
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Text('${i['vendor_code']} · ${i['vendor_name']}'),
                      subtitle: i['is_exception'] == true ? Text('${context.tr('rfx.exception')}: ${i['exception_reason']}', style: TextStyle(color: Colors.orange.shade800)) : null,
                      trailing: Row(mainAxisSize: MainAxisSize.min, children: [
                        if (manage && status != 'CANCELLED')
                          IconButton(key: Key('rfx-inv-pdf-${i['vendor_code']}'), tooltip: context.tr('rfx.invitation_pdf'), onPressed: () => _invitationPdf(i), icon: const Icon(Icons.picture_as_pdf_outlined, size: 20)),
                        Icon(i['has_quote'] == true ? Icons.check_circle : Icons.hourglass_empty, size: 18),
                      ]),
                    ),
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
              // Chưa có báo giá: vẫn hiện danh sách hạng mục (lấy từ PR hoặc nhập tay) để người lập kiểm tra trước khi phát hành.
              ? Column(key: const Key('rfx-items'), crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(context.tr('rfq.no_quotes')),
                  const SizedBox(height: 6),
                  for (final it in (r['items'] as List? ?? const []).cast<Map>())
                    Padding(
                      padding: const EdgeInsets.only(top: 2),
                      child: Text('${it['line_no']}. ${it['description']} (${it['quantity']} ${it['uom']})${it['sku'] != null ? ' · SKU ${it['sku']}' : ''}'),
                    ),
                ])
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
        if (evRows.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: SectionCard(
              key: const Key('rfx-evaluation'),
              title: context.tr('rfx.evaluation', {'method': context.tr('rfx.method.${ev!['method']}')}),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                if (ev['complete'] != true) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(context.tr('rfx.eval_incomplete'), style: TextStyle(color: Theme.of(context).colorScheme.error))),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: DataTable(columnSpacing: 20, columns: [
                    DataColumn(label: Text(context.tr('rfq.rank'))),
                    DataColumn(label: Text(context.tr('rfq.vendor'))),
                    DataColumn(label: Text(context.tr('rfx.tco')), numeric: true),
                    DataColumn(label: Text(context.tr('rfx.commercial')), numeric: true),
                    if (weighted) DataColumn(label: Text('${context.tr('rfx.technical')} (${ev['technical_weight']}%)'), numeric: true),
                    if (weighted) DataColumn(label: Text(context.tr('rfx.weighted')), numeric: true),
                  ], rows: [
                    for (final e in evRows)
                      DataRow(cells: [
                        DataCell(Text('#${e['rank']}${ev['complete'] == true && e['rank'] == 1 ? ' · ${context.tr('rfx.recommended')}' : ''}')),
                        DataCell(Text(vendorName(e['vendor_id']))),
                        DataCell(Text(formatMoney('${e['tco']}', cur, lang))),
                        DataCell(Text('${e['commercial_score']}')),
                        if (weighted) DataCell(Text('${e['technical_score'] ?? '—'}')),
                        if (weighted) DataCell(Text('${e['weighted_score'] ?? '—'}', style: const TextStyle(fontWeight: FontWeight.w700))),
                      ]),
                  ]),
                ),
              ]),
            ),
          ),
        if (savings != null)
          Padding(
            padding: const EdgeInsets.only(top: 12),
            child: SectionCard(
              key: const Key('rfx-savings'),
              title: context.tr('savings.title'),
              child: Wrap(spacing: 24, runSpacing: 8, children: [
                for (final (k, f) in const [('savings.initial', 'initial_quote'), ('savings.final', 'final_price'), ('savings.negotiated', 'negotiated_savings'), ('savings.avoidance', 'cost_avoidance')])
                  Text('${context.tr(k)}: ${formatMoney('${savings[f]}', cur, lang)}${f == 'negotiated_savings' ? ' (${savings['negotiated_savings_pct']}%)' : f == 'cost_avoidance' ? ' (${savings['cost_avoidance_pct']}%)' : ''}'),
                if (savings['budget_variance'] != null) Text('${context.tr('savings.budget_variance')}: ${formatMoney('${savings['budget_variance']}', 'VND', lang)}'),
                if (savings['cost_avoidance_basis'] != null)
                  Text(
                    key: const Key('rfx-savings-basis'),
                    '${context.tr('savings.basis')}: ${context.tr('savings.basis.${savings['cost_avoidance_basis_used']}')}${savings['cost_avoidance_baseline'] != null ? ' (${formatMoney('${savings['cost_avoidance_baseline']}', cur, lang)})' : ''}${savings['cost_avoidance_finance_confirmed'] == true ? '' : ' · ${context.tr('savings.pending_finance')}'}',
                    style: TextStyle(color: savings['cost_avoidance_finance_confirmed'] == true ? null : Colors.orange.shade800),
                  ),
              ]),
            ),
          ),
      ],
    );
  }
}

/// Thân yêu cầu tạo RFx từ giá trị hộp thoại: RFx độc lập gửi hạng mục đầu tiên; LOWEST_PRICE không gửi trọng số.
Map<String, dynamic> rfxCreateBody(Map<String, String> v) {
  final standalone = (v['pr_id'] ?? '').isEmpty;
  final weighted = v['evaluation_method'] == 'WEIGHTED';
  return {
    if (!standalone) 'pr_id': v['pr_id'],
    'kind': v['kind'] ?? 'RFQ',
    'title': v['title'],
    if (v['due_date'] != null) 'due_date': v['due_date'],
    if (v['clarification_deadline'] != null) 'clarification_deadline': v['clarification_deadline'],
    'evaluation_method': v['evaluation_method'] ?? 'LOWEST_PRICE',
    if (weighted && v['technical_weight'] != null) 'technical_weight': v['technical_weight'],
    if (weighted && v['commercial_weight'] != null) 'commercial_weight': v['commercial_weight'],
    'is_confidential': v['is_confidential'] == 'true',
    if (v['benchmark_amount'] != null && v['benchmark_amount']!.isNotEmpty) 'benchmark_amount': v['benchmark_amount'],
    if (v['benchmark_source'] != null && v['benchmark_source']!.isNotEmpty) 'benchmark_source': v['benchmark_source'],
    if (standalone && v['item_description'] != null)
      'items': [
        {'description': v['item_description'], 'quantity': v['item_quantity'] ?? '1', 'uom': v['item_uom'] ?? 'gói'},
      ],
  };
}
