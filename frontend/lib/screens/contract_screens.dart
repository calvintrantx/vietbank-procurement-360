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

const triggerTypes = ['ADVANCE', 'MILESTONE', 'DELIVERY', 'ACCEPTANCE', 'GO_LIVE', 'SUBSCRIPTION', 'PERIODIC', 'WARRANTY', 'RETENTION', 'FINAL'];
const dueBases = ['FIXED_DATE', 'ACCEPTANCE', 'INVOICE', 'DOCUMENTS_COMPLETE', 'GO_LIVE', 'DELIVERY'];
const renewalDecisions = ['PENDING', 'RENEW', 'NOT_RENEW', 'RENEGOTIATE'];

/// Có cho ghi nhận gia hạn không (máy chủ vẫn kiểm tra lại).
bool canRecordRenewal(Map c) =>
    c['status'] == 'ACTIVE' && c['doc_type'] != 'APPENDIX' && c['renewal_term_months'] != null && c['expiry_date'] != null &&
    (c['max_renewals'] == null || (c['renewal_count'] as num? ?? 0) < (c['max_renewals'] as num)) &&
    c['renewal_decision'] != 'NOT_RENEW' && (c['auto_renewal'] == true || c['renewal_decision'] == 'RENEW');

/// Mở hộp thoại chi tiết hợp đồng (dùng lại ở màn hình Gia hạn / Dòng tiền).
Future<void> showContractDialog(BuildContext context, String id) => showDialog<void>(context: context, builder: (_) => _ContractDialog(id: id));

/// Chuỗi "còn N ngày" / "đã qua N ngày" cho hạn báo trước.
String daysText(BuildContext context, Object? days) {
  if (days == null) return '';
  final n = (days as num).toInt();
  return n >= 0 ? context.tr('ct.rn.days_left', {'n': n}) : context.tr('ct.rn.days_past', {'n': -n});
}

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
  const ContractsScreen({super.key, this.openId});

  /// Mở sẵn hồ sơ khi vào từ drill-down của Dashboard / Báo cáo (`?open=<id>`).
  final String? openId;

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
    final v = await showFormDialog(context, title: context.tr('ct.add_milestone'), note: context.tr('ct.ms.basis_auto'), fields: [
      FieldSpec('description', context.tr('ct.ms.description'), required: true),
      FieldSpec('trigger_type', context.tr('ct.ms.trigger'), type: FieldType.select, required: true, initial: 'MILESTONE', options: [for (final t in triggerTypes) (t, context.tr('ct.ms.tr.$t'))]),
      FieldSpec('planned_amount_before_vat', context.tr('ct.ms.amount'), type: FieldType.money, required: true),
      FieldSpec('vat_amount', context.tr('ct.ms.vat'), type: FieldType.money),
      FieldSpec('due_basis', context.tr('ct.ms.basis'), type: FieldType.select, required: true, initial: 'FIXED_DATE', options: [for (final b in dueBases) (b, context.tr('ct.ms.basis.$b'))]),
      FieldSpec('due_days', context.tr('ct.ms.due_days'), type: FieldType.number, initial: '0'),
      FieldSpec('planned_date', context.tr('ct.ms.date'), type: FieldType.date, hint: context.tr('ct.ms.date_hint')),
      FieldSpec('payment_condition', context.tr('ct.ms.condition'), type: FieldType.multiline, maxLength: 2000),
      FieldSpec('required_documents', context.tr('ct.ms.required_docs'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await _run(() => _api.post('/contracts/${widget.id}/milestones', milestoneBody(v)));
  }

  Future<void> _milestoneEvents(Map<String, dynamic> m) async {
    final v = await showFormDialog(context, title: '${context.tr('ct.ms.events')} · #${m['seq']}', note: context.tr('ct.ms.basis_auto'), fields: [
      FieldSpec('due_basis', context.tr('ct.ms.basis'), type: FieldType.select, required: true, initial: '${m['due_basis'] ?? 'FIXED_DATE'}', options: [for (final b in dueBases) (b, context.tr('ct.ms.basis.$b'))]),
      FieldSpec('due_days', context.tr('ct.ms.due_days'), type: FieldType.number, initial: '${m['due_days'] ?? 0}'),
      FieldSpec('planned_date', context.tr('ct.ms.date'), type: FieldType.date, initial: m['planned_date'] as String?),
      FieldSpec('invoice_date', context.tr('ct.ms.invoice_date'), type: FieldType.date, initial: m['invoice_date'] as String?),
      FieldSpec('documents_complete_date', context.tr('ct.ms.docs_date'), type: FieldType.date, initial: m['documents_complete_date'] as String?),
      FieldSpec('go_live_date', context.tr('ct.ms.golive_date'), type: FieldType.date, initial: m['go_live_date'] as String?),
    ]);
    if (v == null) return;
    await _run(() => _api.patch('/contracts/milestones/${m['id']}', {...milestoneBody(v), 'version': m['version']}));
  }

  Future<void> _editRenewal() async {
    final c = _c!;
    String? s(Object? x) => x?.toString();
    final v = await showFormDialog(context, title: context.tr('ct.rn.edit'), fields: [
      FieldSpec('auto_renewal', context.tr('ct.rn.auto'), type: FieldType.select, required: true, initial: '${c['auto_renewal'] == true}',
          options: [('true', context.tr('common.yes')), ('false', context.tr('common.no'))]),
      FieldSpec('initial_term_months', context.tr('ct.rn.initial_term'), type: FieldType.number, initial: s(c['initial_term_months'])),
      FieldSpec('renewal_term_months', context.tr('ct.rn.term'), type: FieldType.number, initial: s(c['renewal_term_months'])),
      FieldSpec('max_renewals', context.tr('ct.rn.max'), type: FieldType.number, initial: s(c['max_renewals'])),
      FieldSpec('renewal_notice_days', context.tr('ct.rn.notice_days'), type: FieldType.number, initial: s(c['renewal_notice_days'])),
      FieldSpec('termination_notice_days', context.tr('ct.rn.termination_days'), type: FieldType.number, initial: s(c['termination_notice_days'])),
      FieldSpec('renewal_decision', context.tr('ct.rn.decision'), type: FieldType.select, required: true, initial: '${c['renewal_decision'] ?? 'PENDING'}',
          options: [for (final d in renewalDecisions) (d, context.tr('ct.rn.dec.$d'))]),
      FieldSpec('renewal_decision_note', context.tr('ct.rn.decision_note'), type: FieldType.multiline, initial: s(c['renewal_decision_note']), maxLength: 2000),
      FieldSpec('planned_renewal_date', context.tr('ct.rn.planned_date'), type: FieldType.date, initial: s(c['planned_renewal_date'])),
      FieldSpec('renewal_conditions', context.tr('ct.rn.conditions'), type: FieldType.multiline, initial: s(c['renewal_conditions']), maxLength: 5000),
    ]);
    if (v == null) return;
    await _run(() => _api.patch('/contracts/${widget.id}', {...renewalBody(v), 'version': c['version']}));
  }

  /// Người ký phía NCC (REQ-MN-042): chỉ liệt kê người còn hiệu lực; máy chủ kiểm tra lại hiệu lực tại ngày ký và hạn mức.
  Future<void> _setSignatory() async {
    final c = _c!;
    List<Map> sigs;
    try {
      sigs = (((await _api.get('/vendors/signatories', query: {'vendor_id': c['vendor_id'], 'page_size': '100'})) as Map)['items'] as List).cast<Map>()
          .where((s) => s['state'] == 'EFFECTIVE' || s['state'] == 'NOT_YET_EFFECTIVE' || s['id'] == c['vendor_signatory_id']).toList();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      return;
    }
    if (!mounted) return;
    const none = '__none__';
    final v = await showFormDialog(context, title: context.tr('ct.vendor_signatory_set'), fields: [
      FieldSpec('vendor_signatory_id', context.tr('ct.vendor_signatory'), type: FieldType.select, required: true, initial: (c['vendor_signatory_id'] as String?) ?? none, options: [
        (none, context.tr('ct.vendor_signatory_none')),
        for (final s in sigs) (s['id'] as String, [s['full_name'], s['position'], context.tr('vd.auth.${s['authority_type']}')].whereType<String>().join(' · ')),
      ]),
    ]);
    if (v == null) return;
    final id = v['vendor_signatory_id'];
    setState(() => _busy = true);
    try {
      final r = await _api.patch('/contracts/${widget.id}', {'vendor_signatory_id': id == none ? null : id, 'version': c['version']}) as Map;
      if (!mounted) return;
      setState(() => _c = ((r['contract'] ?? r) as Map).cast<String, dynamic>());
      showSnack(context, context.tr('common.saved'));
    } catch (e) {
      // Lỗi hiệu lực / hạn mức hiện trong hộp thoại (snackbar nằm sau lớp phủ của hộp thoại hợp đồng).
      if (mounted) {
        await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
          title: Text(context.tr('ct.vendor_signatory_set')),
          content: Text(context.errorText(e), key: const Key('ct-vendor-signatory-error')),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(context.tr('common.close')))],
        ));
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _renew() async {
    final c = _c!;
    final note = await askComment(context, title: context.tr('ct.act.renew'), label: context.tr('ct.rn.renew_note'));
    if (note == null) return;
    await _run(() => _api.post('/contracts/${widget.id}/actions', {'action': 'renew', 'version': c['version'], if (note.isNotEmpty) 'reason': note}));
  }

  Future<void> _evidence(Map<String, dynamic> p, {bool missing = false}) async {
    await showDialog<void>(
      context: context,
      builder: (_) => AlertDialog(
        title: Text('${context.tr('ct.pay.evidence')} · ${p['code']}'),
        content: SizedBox(
          width: 640,
          child: SingleChildScrollView(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              if (missing)
                Padding(
                  padding: const EdgeInsets.only(bottom: 12),
                  child: Text(context.tr('ct.pay.evidence_missing'), key: const Key('pay-evidence-missing'), style: TextStyle(color: Theme.of(context).colorScheme.error)),
                ),
              DocumentsPanel(entity: 'payment', entityId: p['id'] as String),
            ]),
          ),
        ),
        actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.close')))],
      ),
    );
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
      // Chỉ xác nhận Đã thanh toán khi đã có chứng từ tải lên chính đề nghị này (AT-MN-24).
      final docs = ((await _api.get('/documents', query: {'entity': 'payment', 'entity_id': p['id']}) as Map)['items'] as List).cast<Map>();
      if (!mounted) return;
      if (docs.isEmpty) {
        // Thông báo đặt ngay trong hộp thoại chứng từ (snackbar nằm sau lớp phủ hộp thoại, người dùng không thấy).
        await _evidence(p, missing: true);
        return;
      }
      final v = await showFormDialog(context, title: context.tr('ct.pay.act.mark_paid'), fields: [
        FieldSpec('actual_date', context.tr('ct.pay.actual_date'), type: FieldType.date, required: true, initial: isoDate(DateTime.now())),
        FieldSpec('payment_ref', context.tr('ct.pay.ref'), required: true, maxLength: 100),
        FieldSpec('evidence_document_id', context.tr('ct.pay.evidence'), type: FieldType.select, required: true, initial: docs.last['id'] as String,
            options: [for (final d in docs) (d['id'] as String, '${d['filename']} (${d['doc_kind']})')]),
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
                    InfoRow(
                      context.tr('ct.vendor_signatory'),
                      Row(children: [
                        Flexible(
                          child: Text(
                            c['vendor_signatory_name'] == null ? context.tr('ct.vendor_signatory_none') : [c['vendor_signatory_name'], c['vendor_signatory_position']].whereType<String>().join(' · '),
                            key: const Key('ct-vendor-signatory'),
                          ),
                        ),
                        if (c['can_update'] == true && !_busy && ['DRAFT', 'ACTIVE'].contains(c['status']))
                          IconButton(key: const Key('ct-vendor-signatory-edit'), tooltip: context.tr('ct.vendor_signatory_set'), icon: const Icon(Icons.edit_outlined, size: 18), onPressed: _setSignatory),
                      ]),
                    ),
                    InfoRow(context.tr('ct.doc_type'), Text(context.label('${c['doc_type']}'))),
                    InfoRow(context.tr('ct.value'), Text(m(c['total_vnd']), style: const TextStyle(fontWeight: FontWeight.w700))),
                    InfoRow(context.tr('ct.expiry'), Text(formatDate('${c['expiry_date'] ?? ''}'))),
                    const Divider(),
                    Row(children: [
                      Expanded(child: Text(context.tr('ct.rn.title'), style: const TextStyle(fontWeight: FontWeight.w700))),
                      if (c['can_update'] == true && !_busy && c['doc_type'] != 'APPENDIX' && ['DRAFT', 'ACTIVE'].contains(c['status']))
                        OutlinedButton.icon(key: const Key('ct-rn-edit'), onPressed: _editRenewal, icon: const Icon(Icons.event_repeat_outlined), label: Text(context.tr('ct.rn.edit'))),
                      if (c['can_update'] == true && !_busy && canRecordRenewal(c)) ...[
                        const SizedBox(width: 8),
                        FilledButton.tonal(key: const Key('ct-act-renew'), onPressed: _renew, child: Text(context.tr('ct.act.renew'))),
                      ],
                    ]),
                    if (c['notice_missed'] == true)
                      Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Tag(context.tr('ct.rn.missed'), status: 'REJECTED')),
                    InfoRow(context.tr('ct.rn.auto'), Text(context.tr(c['auto_renewal'] == true ? 'common.yes' : 'common.no'), key: const Key('ct-rn-auto'))),
                    if (c['renewal_term_months'] != null) InfoRow(context.tr('ct.rn.term'), Text('${c['renewal_term_months']}')),
                    InfoRow(context.tr('ct.rn.count'), Text('${c['renewal_count'] ?? 0}${c['max_renewals'] != null ? ' / ${c['max_renewals']}' : ''}')),
                    if (c['renewal_notice_deadline'] != null)
                      InfoRow(context.tr('ct.rn.notice_deadline'), Text('${formatDate('${c['renewal_notice_deadline']}')} (${daysText(context, c['days_to_notice'])})', key: const Key('ct-rn-deadline'),
                          style: TextStyle(fontWeight: FontWeight.w600, color: c['notice_missed'] == true || (c['days_to_notice'] as num? ?? 99) <= 14 ? Theme.of(context).colorScheme.error : null))),
                    if (c['termination_notice_deadline'] != null) InfoRow(context.tr('ct.rn.termination_deadline'), Text(formatDate('${c['termination_notice_deadline']}'))),
                    InfoRow(context.tr('ct.rn.decision'), Text(context.tr('ct.rn.dec.${c['renewal_decision'] ?? 'PENDING'}'), key: const Key('ct-rn-decision'))),
                    if (c['renewal_owner_name'] != null) InfoRow(context.tr('ct.rn.owner'), Text('${c['renewal_owner_name']}')),
                    if (c['renewal_conditions'] != null) InfoRow(context.tr('ct.rn.conditions'), Text('${c['renewal_conditions']}')),
                    if (c['actual_renewal_date'] != null) InfoRow(context.tr('ct.rn.actual_date'), Text(formatDate('${c['actual_renewal_date']}'))),
                    for (final r in (c['renewals'] as List? ?? const []))
                      Text(context.tr('ct.rn.history_row', {
                        'seq': r['seq'], 'from': formatDate('${r['previous_expiry']}'), 'to': formatDate('${r['new_expiry']}'), 'm': r['term_months'],
                        'auto': r['is_automatic'] == true ? context.tr('ct.rn.auto_suffix') : '',
                      }), style: const TextStyle(fontStyle: FontStyle.italic)),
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
                              Text('${context.tr('ct.ms.tr.${ms['trigger_type'] ?? 'MILESTONE'}')}  ·  ${context.tr('ct.ms.basis.${ms['due_basis'] ?? 'FIXED_DATE'}').replaceAll(' N ', ' ${ms['due_days'] ?? 0} ')}'
                                  '${ms['basis_date'] != null && ms['due_basis'] != 'FIXED_DATE' ? '  ·  ${context.tr('ct.ms.basis_date')}: ${formatDate('${ms['basis_date']}')}' : ''}'
                                  '  ·  ${context.tr('ct.ms.due_date')}: ${ms['due_date'] != null ? formatDate('${ms['due_date']}') : context.tr('ct.ms.waiting_event')}', key: Key('ct-ms-due-${ms['seq']}')),
                              Text('${context.tr('ct.ms.date')}: ${formatDate('${ms['planned_date'] ?? ''}')}  ·  ${context.tr('ct.ms.planned')}: ${m(ms['planned_total_vnd'] ?? ms['planned_total'])}  ·  ${context.tr('ct.paid')}: ${m(ms['paid_to_date'])}  ·  ${context.tr('ct.outstanding')}: ${m(ms['outstanding'])}'),
                              if (c['can_update'] == true && c['can_view_price'] == true && ms['derived_status'] != 'CANCELLED' && ms['derived_status'] != 'PAID' && !_busy)
                                TextButton(key: Key('ct-ms-events-${ms['seq']}'), onPressed: () => _milestoneEvents((ms as Map).cast<String, dynamic>()), child: Text(context.tr('ct.ms.events'))),
                              if (c['can_request_payment'] == true && user.can('payment.request') && ms['derived_status'] != 'PAID' && ms['derived_status'] != 'CANCELLED' && !_busy)
                                TextButton(key: Key('ct-pay-${ms['seq']}'), onPressed: () => _requestPayment((ms as Map).cast<String, dynamic>()), child: Text(context.tr('ct.request_payment'))),
                              for (final p in (c['payments'] as List).where((x) => x['milestone_id'] == ms['id']))
                                Padding(
                                  padding: const EdgeInsets.only(top: 4),
                                  child: Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                                    Text('${p['code']} · ${context.label('${p['payment_type']}')} · ${m(p['amount_vnd'])}'),
                                    Tag(context.tr('pay.st.${p['status']}'), status: '${p['status']}'),
                                    TextButton.icon(key: Key('pay-docs-${p['code']}'), onPressed: () => _evidence((p as Map).cast<String, dynamic>()), icon: const Icon(Icons.attach_file, size: 16), label: Text(context.tr('ct.pay.documents'))),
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

/// Chuyển giá trị chuỗi của form đợt thanh toán sang đúng kiểu API (số nguyên cho due_days).
Map<String, dynamic> milestoneBody(Map<String, String> v) => {
  for (final e in v.entries) e.key: e.key == 'due_days' ? int.parse(e.value) : e.value,
};

/// Chuyển giá trị form gia hạn sang đúng kiểu API: boolean, số nguyên; trường số để trống gửi null.
Map<String, dynamic> renewalBody(Map<String, String> v) {
  const ints = ['initial_term_months', 'renewal_term_months', 'max_renewals', 'renewal_notice_days', 'termination_notice_days'];
  return {
    'auto_renewal': v['auto_renewal'] == 'true',
    for (final k in ints) k: v[k] == null ? null : int.parse(v[k]!),
    'renewal_decision': v['renewal_decision'] ?? 'PENDING',
    for (final k in const ['renewal_decision_note', 'planned_renewal_date', 'renewal_conditions']) if (v[k] != null) k: v[k],
  };
}
