import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/delivery_panel.dart';
import '../widgets/documents_panel.dart';
import '../widgets/forms.dart';

const _contractStatuses = ['DRAFT', 'ACTIVE', 'COMPLETED', 'TERMINATED', 'CANCELLED'];
const _docTypes = ['CONTRACT', 'APPENDIX', 'PO'];

/// Hành động hợp đồng theo trạng thái.
List<String> contractActionsFor(String status) => switch (status) {
  'DRAFT' => ['activate', 'cancel'],
  'ACTIVE' => ['complete', 'terminate'],
  _ => [],
};

/// Hành động thanh toán theo trạng thái (quyền do máy chủ kiểm tra).
List<String> paymentActionsFor(String status) => switch (status) {
  'REQUESTED' => ['submit_review', 'hold', 'reject', 'cancel'],
  'UNDER_REVIEW' => ['approve', 'reject', 'hold'],
  'APPROVED' => ['submit_to_finance', 'hold'],
  'SUBMITTED_TO_FINANCE' => ['mark_paid', 'hold'],
  'ON_HOLD' => ['resume', 'cancel'],
  _ => [],
};

class ContractsScreen extends StatefulWidget {
  const ContractsScreen({super.key});

  @override
  State<ContractsScreen> createState() => _ContractsScreenState();
}

class _ContractsScreenState extends State<ContractsScreen> {
  String? _status;
  String? _docType;
  int? _expiring;
  final _search = TextEditingController();
  List<Map<String, dynamic>>? _items;
  Object? _error;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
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
      final r = await _api.get('/contracts', query: {
        'page_size': 100,
        if (_status != null) 'status': _status,
        if (_docType != null) 'doc_type': _docType,
        if (_expiring != null) 'expiring_within_days': _expiring,
        if (_search.text.trim().isNotEmpty) 'q': _search.text.trim(),
      }) as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _open(String id) async {
    await showDialog<void>(context: context, builder: (_) => _ContractDialog(id: id));
    await _load();
  }

  Future<void> _create() async {
    final id = await showDialog<String>(context: context, builder: (_) => const _CreateContractDialog());
    if (id != null) {
      await _load();
      if (mounted) await _open(id);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final user = context.watch<AppState>().user!;
    final lang = context.read<AppState>().locale.languageCode;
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
              Text(context.tr('nav.contracts'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              DropdownButton<String?>(
                value: _status,
                hint: Text(context.tr('common.status')),
                items: [DropdownMenuItem(value: null, child: Text(context.tr('common.all'))), for (final s in _contractStatuses) DropdownMenuItem(value: s, child: Text(context.tr('ct.st.$s')))],
                onChanged: (v) {
                  setState(() => _status = v);
                  _load();
                },
              ),
              DropdownButton<String?>(
                value: _docType,
                hint: Text(context.tr('ct.doc_type')),
                items: [DropdownMenuItem(value: null, child: Text(context.tr('common.all'))), for (final s in _docTypes) DropdownMenuItem(value: s, child: Text(context.label(s)))],
                onChanged: (v) {
                  setState(() => _docType = v);
                  _load();
                },
              ),
              DropdownButton<int?>(
                value: _expiring,
                hint: Text(context.tr('ct.expiring')),
                items: [DropdownMenuItem(value: null, child: Text(context.tr('common.all'))), for (final d in const [30, 60, 90, 180]) DropdownMenuItem(value: d, child: Text(context.tr('ct.expiring_days', {'n': d})))],
                onChanged: (v) {
                  setState(() => _expiring = v);
                  _load();
                },
              ),
              SizedBox(width: 220, child: TextField(controller: _search, decoration: InputDecoration(isDense: true, prefixIcon: const Icon(Icons.search), hintText: context.tr('common.search')), onSubmitted: (_) => _load())),
              if (user.can('contract.create')) FilledButton.icon(key: const Key('contract-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('ct.create'))),
            ],
          ),
          const SizedBox(height: 12),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('ct.empty'))),
          for (final c in _items!)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('ct-${c['code']}'),
                onTap: () => _open(c['id'] as String),
                title: Text('${c['code']} · ${c['title']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text(
                  '${c['vendor_name']} · ${context.label('${c['doc_type']}')}\n'
                  '${c['total_vnd'] == null ? context.tr('common.masked') : formatMoney('${c['total_vnd']}', 'VND', lang)}'
                  '${c['expiry_date'] != null ? '  ·  ${context.tr('ct.expiry')}: ${formatDate('${c['expiry_date']}')}' : ''}',
                ),
                isThreeLine: true,
                trailing: Tag(context.tr('ct.st.${c['status']}'), status: '${c['status']}'),
              ),
            ),
        ],
      ),
    );
  }
}

class _ContractDialog extends StatefulWidget {
  const _ContractDialog({required this.id});
  final String id;

  @override
  State<_ContractDialog> createState() => _ContractDialogState();
}

class _ContractDialogState extends State<_ContractDialog> {
  Map<String, dynamic>? _c;
  Object? _error;
  bool _busy = false;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await _api.get('/contracts/${widget.id}') as Map;
      if (mounted) setState(() => _c = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<dynamic> Function() call) async {
    setState(() => _busy = true);
    try {
      final r = await call() as Map;
      if (!mounted) return;
      setState(() => _c = ((r['contract'] ?? r) as Map).cast<String, dynamic>());
      showSnack(context, context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _contractAction(String a) async {
    final c = _c!;
    String? reason;
    if (a != 'activate') {
      reason = await askComment(context, title: context.tr('ct.act.$a'), required: a == 'terminate' || a == 'cancel');
      if (reason == null) return;
    }
    await _run(() => _api.post('/contracts/${widget.id}/actions', {'action': a, 'version': c['version'], if (reason != null && reason.isNotEmpty) 'reason': reason}));
  }

  Future<void> _addMilestone() async {
    final v = await showFormDialog(context, title: context.tr('ct.add_milestone'), fields: [
      FieldSpec('description', context.tr('ct.ms.description'), required: true),
      FieldSpec('planned_amount_before_vat', context.tr('ct.ms.amount'), type: FieldType.money, required: true),
      FieldSpec('vat_amount', context.tr('ct.ms.vat'), type: FieldType.money),
      FieldSpec('planned_date', context.tr('ct.ms.date'), type: FieldType.date),
      FieldSpec('payment_condition', context.tr('ct.ms.condition'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/contracts/${widget.id}/milestones', v));
  }

  Future<void> _requestPayment(Map<String, dynamic> m) async {
    final v = await showFormDialog(context, title: context.tr('ct.request_payment'), fields: [
      FieldSpec('payment_type', context.tr('ct.pay.type'), type: FieldType.select, required: true, initial: 'PARTIAL', options: [for (final t in const ['ADVANCE', 'PARTIAL', 'FINAL', 'RETENTION', 'REFUND', 'ADJUSTMENT']) (t, context.label(t))]),
      FieldSpec('request_date', context.tr('ct.pay.request_date'), type: FieldType.date, required: true, initial: isoDate(DateTime.now())),
      FieldSpec('amount', context.tr('ct.pay.amount'), type: FieldType.money, required: true, initial: m['outstanding']?.toString()),
      FieldSpec('invoice_no', context.tr('ct.pay.invoice')),
      FieldSpec('notes', context.tr('common.notes'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/contracts/milestones/${m['id']}/payments', v));
  }

  Future<void> _paymentAction(Map<String, dynamic> p, String a) async {
    final body = <String, dynamic>{'action': a, 'version': p['version']};
    if (a == 'mark_paid') {
      final v = await showFormDialog(context, title: context.tr('ct.pay.act.mark_paid'), fields: [
        FieldSpec('actual_date', context.tr('ct.pay.actual_date'), type: FieldType.date, required: true, initial: isoDate(DateTime.now())),
        FieldSpec('payment_ref', context.tr('ct.pay.ref'), required: true, maxLength: 100),
      ]);
      if (v == null) return;
      body.addAll(v);
    } else if (a == 'reject' || a == 'hold' || a == 'cancel') {
      final c = await askComment(context, title: context.tr('ct.pay.act.$a'), required: true);
      if (c == null) return;
      body['comment'] = c;
    }
    await _run(() => _api.post('/contracts/payments/${p['id']}/actions', body));
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.read<AppState>().locale.languageCode;
    final user = context.watch<AppState>().user!;
    final c = _c;
    String m(Object? v) => v == null ? context.tr('common.masked') : formatMoney('$v', 'VND', lang);
    return AlertDialog(
      title: Text(c == null ? context.tr('nav.contracts') : '${c['code']} · ${c['title']}'),
      content: SizedBox(
        width: 900,
        child: c == null
            ? SizedBox(height: 160, child: LoadingOrError(error: _error, onRetry: _load))
            : SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    InfoRow(context.tr('common.status'), Align(alignment: Alignment.centerLeft, child: Tag(context.tr('ct.st.${c['status']}'), status: '${c['status']}'))),
                    InfoRow(context.tr('ct.vendor'), Text('${c['vendor_code']} · ${c['vendor_name']}')),
                    InfoRow(context.tr('ct.doc_type'), Text(context.label('${c['doc_type']}'))),
                    InfoRow(context.tr('ct.value'), Text(m(c['total_vnd']), style: const TextStyle(fontWeight: FontWeight.w700))),
                    InfoRow(context.tr('ct.expiry'), Text(formatDate('${c['expiry_date'] ?? ''}'))),
                    if (c['summary'] != null) ...[
                      InfoRow(context.tr('ct.paid'), Text(m((c['summary'] as Map)['paid_to_date']))),
                      InfoRow(context.tr('ct.outstanding'), Text(m((c['summary'] as Map)['outstanding']))),
                      InfoRow(context.tr('ct.overdue_ms'), Text('${(c['summary'] as Map)['overdue_milestones']}')),
                    ],
                    const Divider(),
                    Text(context.tr('ct.lines'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    for (final l in c['lines'] as List) Text('${l['ttms_code']} · ${l['pr_code']} · ${l['item_name']} · ${l['quantity']} ${l['uom']} · ${m(l['total_vnd'])}'),
                    const Divider(),
                    Row(children: [
                      Expanded(child: Text(context.tr('ct.milestones'), style: const TextStyle(fontWeight: FontWeight.w700))),
                      if (c['can_update'] == true && !_busy) OutlinedButton.icon(key: const Key('ct-add-ms'), onPressed: _addMilestone, icon: const Icon(Icons.add), label: Text(context.tr('ct.add_milestone'))),
                    ]),
                    for (final ms in c['milestones'] as List)
                      Card(
                        margin: const EdgeInsets.symmetric(vertical: 4),
                        child: Padding(
                          padding: const EdgeInsets.all(10),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(children: [
                                Expanded(child: Text('#${ms['seq']} ${ms['description']}', style: const TextStyle(fontWeight: FontWeight.w600))),
                                Tag(context.tr('ct.ms.st.${ms['derived_status']}'), status: '${ms['derived_status']}'),
                              ]),
                              Text('${context.tr('ct.ms.date')}: ${formatDate('${ms['planned_date'] ?? ''}')}  ·  ${context.tr('ct.ms.planned')}: ${m(ms['planned_total_vnd'] ?? ms['planned_total'])}  ·  ${context.tr('ct.paid')}: ${m(ms['paid_to_date'])}  ·  ${context.tr('ct.outstanding')}: ${m(ms['outstanding'])}'),
                              if (c['can_request_payment'] == true && user.can('payment.request') && ms['derived_status'] != 'PAID' && ms['derived_status'] != 'CANCELLED' && !_busy)
                                TextButton(key: Key('ct-pay-${ms['seq']}'), onPressed: () => _requestPayment((ms as Map).cast<String, dynamic>()), child: Text(context.tr('ct.request_payment'))),
                              for (final p in (c['payments'] as List).where((x) => x['milestone_id'] == ms['id']))
                                Padding(
                                  padding: const EdgeInsets.only(top: 4),
                                  child: Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                                    Text('${p['code']} · ${context.label('${p['payment_type']}')} · ${m(p['amount_vnd'])}'),
                                    Tag(context.tr('pay.st.${p['status']}'), status: '${p['status']}'),
                                    if (!_busy)
                                      for (final a in paymentActionsFor('${p['status']}'))
                                        TextButton(key: Key('pay-act-${p['code']}-$a'), onPressed: () => _paymentAction((p as Map).cast<String, dynamic>(), a), child: Text(context.tr('ct.pay.act.$a'))),
                                  ]),
                                ),
                            ],
                          ),
                        ),
                      ),
                    const Divider(),
                    DeliveryPanel(contractId: widget.id, contractStatus: '${c['status']}', milestones: c['milestones'] as List),
                    const Divider(),
                    DocumentsPanel(entity: 'contract', entityId: widget.id, canUpload: c['can_update'] == true),
                  ],
                ),
              ),
      ),
      actions: [
        if (c != null && !_busy && c['can_update'] == true)
          for (final a in contractActionsFor('${c['status']}')) FilledButton.tonal(key: Key('ct-act-$a'), onPressed: () => _contractAction(a), child: Text(context.tr('ct.act.$a'))),
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.close'))),
      ],
    );
  }
}

/// Tạo hợp đồng / phụ lục / PO từ các dòng TTMS đã duyệt của cùng một nhà cung cấp.
class _CreateContractDialog extends StatefulWidget {
  const _CreateContractDialog();

  @override
  State<_CreateContractDialog> createState() => _CreateContractDialogState();
}

class _CreateContractDialogState extends State<_CreateContractDialog> {
  final _title = TextEditingController();
  List<Map<String, dynamic>> _ttms = [];
  Map<String, dynamic>? _t;
  final Set<String> _picked = {};
  String? _err;
  bool _busy = false;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _api.get('/ttms', query: {'status': 'APPROVED', 'page_size': 100}).then((r) {
      if (mounted) setState(() => _ttms = ((r as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    }).catchError((Object e) {
      if (mounted) setState(() => _err = context.errorText(e));
    });
  }

  @override
  void dispose() {
    _title.dispose();
    super.dispose();
  }

  Future<void> _pick(Map<String, dynamic> t) async {
    try {
      final d = await _api.get('/ttms/${t['id']}') as Map;
      if (!mounted) return;
      setState(() {
        _t = d.cast<String, dynamic>();
        if (_title.text.isEmpty) _title.text = '${t['title']}';
        _picked.clear();
      });
    } catch (e) {
      if (mounted) setState(() => _err = context.errorText(e));
    }
  }

  double _left(Map l) => (double.tryParse('${l['quantity']}') ?? 0) - (double.tryParse('${l['qty_contracted']}') ?? 0);

  Future<void> _save() async {
    final lines = (_t?['lines'] as List? ?? []).where((l) => _picked.contains(l['id'])).toList();
    if (_title.text.trim().length < 3 || lines.isEmpty) {
      setState(() => _err = context.tr('ct.err.pick'));
      return;
    }
    final vendors = {for (final l in lines) l['vendor_id']};
    if (vendors.length != 1) {
      setState(() => _err = context.tr('ct.err.one_vendor'));
      return;
    }
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      final r = await _api.post('/contracts', {
        'doc_type': 'CONTRACT',
        'vendor_id': vendors.first,
        'title': _title.text.trim(),
        'lines': [for (final l in lines) {'ttms_line_id': l['id'], 'quantity': _left(l as Map).toString()}],
      }) as Map;
      if (mounted) Navigator.of(context).pop(r['id'] as String);
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _err = context.errorText(e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.tr('ct.create')),
      content: SizedBox(
        width: 640,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(context.tr('ct.from_ttms'), style: Theme.of(context).textTheme.bodySmall),
              TextField(key: const Key('ct-title'), controller: _title, decoration: InputDecoration(labelText: '${context.tr('ct.title')} *')),
              const SizedBox(height: 8),
              if (_t == null) ...[
                if (_ttms.isEmpty) Text(context.tr('ct.no_approved_ttms')),
                for (final t in _ttms) ListTile(dense: true, contentPadding: EdgeInsets.zero, key: Key('pick-ttms-${t['code']}'), title: Text('${t['code']} · ${t['title']}'), onTap: () => _pick(t)),
              ] else ...[
                Row(children: [
                  Expanded(child: Text('${_t!['code']} · ${_t!['title']}', style: const TextStyle(fontWeight: FontWeight.w600))),
                  TextButton(onPressed: () => setState(() => _t = null), child: Text(context.tr('common.back'))),
                ]),
                for (final l in _t!['lines'] as List)
                  CheckboxListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    value: _picked.contains(l['id']),
                    onChanged: _left(l as Map) <= 0 ? null : (v) => setState(() => v == true ? _picked.add(l['id'] as String) : _picked.remove(l['id'])),
                    title: Text('${l['pr_code']} · ${l['item_name']} · ${l['vendor_code'] ?? ''}'),
                    subtitle: Text('${context.tr('ct.qty_left')}: ${_left(l).toStringAsFixed(_left(l) == _left(l).roundToDouble() ? 0 : 3)} ${l['uom']}'),
                  ),
              ],
              if (_err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_err!, style: const TextStyle(color: Colors.redAccent))),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: _busy ? null : () => Navigator.of(context).pop(), child: Text(context.tr('common.cancel'))),
        FilledButton(key: const Key('ct-save'), onPressed: _busy ? null : _save, child: Text(context.tr('common.save'))),
      ],
    );
  }
}
