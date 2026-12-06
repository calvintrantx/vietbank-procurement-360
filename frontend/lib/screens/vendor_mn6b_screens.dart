import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

/// Phase MN-6b: Due Diligence có nguồn / xác minh độc lập, Scorecard theo tiêu chí cấu hình (Studio VENDOR_SCORECARD),
/// 6 trạng thái NCC, đổi trạng thái qua đề nghị + phê duyệt (người duyệt khác người đề nghị).

const vendorStatuses = ['ACTIVE', 'CONDITIONAL', 'RESTRICTED', 'SUSPENDED', 'BLACKLISTED', 'INACTIVE'];
const ddTypes = ['LEGAL', 'FINANCIAL', 'TAX', 'REFERENCE', 'SECURITY', 'OTHER'];
const ddResults = ['PASS', 'CONDITIONAL', 'FAIL'];
const ddVerification = ['UNVERIFIED', 'VERIFIED', 'REJECTED'];
const statusRequestStates = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'];

/// Màu thẻ theo trạng thái NCC: xanh (giao dịch được), vàng (có điều kiện / hạn chế), đỏ (không giao dịch).
String vendorStatusTag(Object? s) => switch (s) {
  'ACTIVE' => 'ACTIVE',
  'CONDITIONAL' || 'RESTRICTED' => 'PENDING',
  _ => 'CANCELLED',
};
String ddVerificationTag(Object? s) => switch (s) {
  'VERIFIED' => 'ACTIVE',
  'REJECTED' => 'CANCELLED',
  _ => 'PENDING',
};
String requestTag(Object? s) => switch (s) {
  'APPROVED' => 'ACTIVE',
  'PENDING' => 'PENDING',
  _ => 'CANCELLED',
};

/// Thân POST scorecard: điểm số nguyên theo mã tiêu chí đang dùng.
Map<String, dynamic> scorecardBody(List<Map> criteria, Map<String, String> v) => {
  'period': v['period'],
  'scores': {for (final c in criteria) c['code'] as String: int.parse(v['score_${c['code']}']!)},
  if (v['comment'] != null) 'comment': v['comment'],
};

/// Thân POST Due Diligence: chỉ gửi trường có giá trị.
Map<String, dynamic> dueDiligenceBody(Map<String, String> v) => {
  'check_type': v['check_type'],
  'result': v['result'],
  for (final f in ['valid_until', 'notes', 'source', 'source_ref', 'source_date'])
    if (v[f] != null) f: v[f],
  'ai_assisted': v['ai_assisted'] == 'true',
};

/// Lỗi trong hộp thoại (snackbar nằm sau lớp phủ hộp thoại nên không đọc được).
Future<void> showErrorDialog(BuildContext context, Object e) => showDialog<void>(
  context: context,
  builder: (ctx) => AlertDialog(
    content: Text(context.errorText(e), key: const Key('mn6b-error')),
    actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(context.tr('common.close')))],
  ),
);

String ddSubtitle(BuildContext context, Map d) => [
  if (d['source'] != null) '${context.tr('dd.source')}: ${d['source']}${d['source_ref'] != null ? ' (${d['source_ref']})' : ''}',
  if (d['source_date'] != null) '${context.tr('dd.source_date')}: ${formatDate(d['source_date'] as String)}',
  if (d['valid_until'] != null) '${context.tr('vendor.valid_until')}: ${formatDate(d['valid_until'] as String)}${d['is_expired'] == true ? ' (${context.tr('dd.expired')})' : ''}',
  d['notes'],
  d['checked_by_name'],
  if (d['ai_assisted'] == true) context.tr('dd.ai_assisted'),
  if (d['verified_by_name'] != null) context.tr('dd.verified_by', {'name': d['verified_by_name']}),
  d['verification_note'],
].whereType<String>().join(' · ');

// ---------------------------------------------------------------------------
// Trạng thái NCC trong chi tiết NCC
// ---------------------------------------------------------------------------
class VendorStatusSection extends StatelessWidget {
  const VendorStatusSection({super.key, required this.vendor, required this.api, required this.onChanged});
  final Map<String, dynamic> vendor;
  final ApiClient api;
  final Future<void> Function(Future<dynamic> Function() call) onChanged;

  Future<void> _request(BuildContext context) async {
    final cur = vendor['status'] as String;
    final v = await showFormDialog(context, title: context.tr('vst.request'), note: context.tr('vst.request_note'), fields: [
      FieldSpec('to_status', context.tr('vst.to'), type: FieldType.select, required: true,
          options: [for (final s in vendorStatuses) if (s != cur) (s, context.tr('vst.$s'))]),
      FieldSpec('reason', context.tr('vst.reason'), type: FieldType.multiline, required: true, maxLength: 1000),
    ]);
    if (v == null) return;
    await onChanged(() => api.post('/vendors/${vendor['id']}/status-requests', {'to_status': v['to_status'], 'reason': v['reason']}));
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user!;
    final pending = vendor['pending_status_request'] as Map?;
    final status = vendor['status'] as String;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        Tag(context.tr('vst.$status'), status: vendorStatusTag(status), key: const Key('vst-current')),
        if (user.can('vendor.manage') && pending == null)
          TextButton(key: const Key('vendor-status'), onPressed: () => _request(context), child: Text(context.tr('vst.request'))),
      ]),
      if (vendor['status_reason'] != null) InfoRow(context.tr('vst.status_reason'), Text('${vendor['status_reason']}')),
      if (vendor['can_transact'] == false)
        Padding(padding: const EdgeInsets.only(top: 4), child: Text(context.tr('vst.no_transact'), style: TextStyle(color: Theme.of(context).colorScheme.error))),
      if (pending != null) StatusRequestCard(request: pending.cast<String, dynamic>(), api: api, onChanged: onChanged),
    ]);
  }
}

/// Một đề nghị đổi trạng thái: duyệt / từ chối (vendor.status_approve), huỷ (người đề nghị). Máy chủ kiểm tra lại người duyệt khác người đề nghị.
class StatusRequestCard extends StatelessWidget {
  const StatusRequestCard({super.key, required this.request, required this.api, required this.onChanged, this.showVendor = false});
  final Map<String, dynamic> request;
  final ApiClient api;
  final Future<void> Function(Future<dynamic> Function() call) onChanged;
  final bool showVendor;

  Future<void> _decide(BuildContext context, String decision) async {
    final note = await askComment(context, title: context.tr(decision == 'APPROVE' ? 'vst.approve' : 'vst.reject'),
        label: context.tr(decision == 'APPROVE' ? 'vst.decision_note' : 'vst.reject_reason'), required: decision == 'REJECT');
    if (note == null) return;
    await onChanged(() => api.post('/vendors/status-requests/${request['id']}/decision', {'decision': decision, if (note.isNotEmpty) 'note': note}));
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user!;
    final r = request;
    final open = r['status'] == 'PENDING';
    final code = r['vendor_code'];
    return Card(
      key: Key('vst-req-$code'),
      margin: const EdgeInsets.symmetric(vertical: 4),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(
              child: Text(
                '${showVendor ? '$code · ${r['vendor_name']} · ' : ''}${context.tr('vst.pending', {'from': context.tr('vst.${r['from_status']}'), 'to': context.tr('vst.${r['to_status']}')})}',
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ),
            Tag(context.tr('vst.req.${r['status']}'), status: requestTag(r['status'])),
          ]),
          const SizedBox(height: 4),
          Text('${context.tr('vst.reason')}: ${r['reason']}'),
          Text(context.tr('vst.pending_by', {'name': r['requested_by_name'], 'at': formatDateTime(r['requested_at'] as String?)}),
              style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          if (r['decided_by_name'] != null) Text('${r['decided_by_name']} · ${formatDateTime(r['decided_at'] as String?)}${r['decision_note'] != null ? ' · ${r['decision_note']}' : ''}'),
          if (open)
            Wrap(spacing: 8, children: [
              if (user.can('vendor.status_approve')) ...[
                FilledButton(key: Key('vst-approve-$code'), onPressed: () => _decide(context, 'APPROVE'), child: Text(context.tr('vst.approve'))),
                OutlinedButton(key: Key('vst-reject-$code'), onPressed: () => _decide(context, 'REJECT'), child: Text(context.tr('vst.reject'))),
              ],
              if (user.can('vendor.manage') && r['requested_by'] == user.id)
                TextButton(key: Key('vst-cancel-$code'), onPressed: () => onChanged(() => api.post('/vendors/status-requests/${r['id']}/cancel', {})), child: Text(context.tr('vst.cancel'))),
            ]),
        ]),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Due Diligence trong chi tiết NCC
// ---------------------------------------------------------------------------
class VendorDueDiligenceSection extends StatelessWidget {
  const VendorDueDiligenceSection({super.key, required this.vendor, required this.api, required this.manage, required this.onChanged});
  final Map<String, dynamic> vendor;
  final ApiClient api;
  final bool manage;
  final Future<void> Function(Future<dynamic> Function() call) onChanged;

  Future<void> _add(BuildContext context) async {
    final v = await showFormDialog(context, title: context.tr('vendor.dd_add'), note: context.tr('dd.verify_hint'), fields: [
      FieldSpec('check_type', context.tr('vendor.dd_type'), type: FieldType.select, required: true, initial: 'LEGAL', options: [for (final t in ddTypes) (t, context.label(t))]),
      FieldSpec('result', context.tr('vendor.dd_result'), type: FieldType.select, required: true, initial: 'PASS', options: [for (final t in ddResults) (t, context.label(t))]),
      FieldSpec('source', context.tr('dd.source'), maxLength: 300, hint: context.tr('dd.source_hint')),
      FieldSpec('source_ref', context.tr('dd.source_ref'), maxLength: 300),
      FieldSpec('source_date', context.tr('dd.source_date'), type: FieldType.date),
      FieldSpec('valid_until', context.tr('vendor.valid_until'), type: FieldType.date),
      FieldSpec('ai_assisted', context.tr('dd.ai_assisted'), type: FieldType.select, required: true, initial: 'false', options: [('false', context.tr('common.no')), ('true', context.tr('common.yes'))]),
      FieldSpec('notes', context.tr('common.note'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await onChanged(() => api.post('/vendors/${vendor['id']}/due-diligence', dueDiligenceBody(v)));
  }

  @override
  Widget build(BuildContext context) {
    final items = ((vendor['due_diligence'] as List?) ?? const []).cast<Map>();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Expanded(child: Text(context.tr('vendor.dd'), style: const TextStyle(fontWeight: FontWeight.w700))),
        if (manage) TextButton.icon(key: const Key('vendor-dd-add'), onPressed: () => _add(context), icon: const Icon(Icons.add, size: 18), label: Text(context.tr('vendor.dd_add'))),
      ]),
      if (items.isEmpty) Text(context.tr('common.empty')),
      for (final d in items) DueDiligenceTile(item: d.cast<String, dynamic>(), api: api, manage: manage, onChanged: onChanged),
    ]);
  }
}

class DueDiligenceTile extends StatelessWidget {
  const DueDiligenceTile({super.key, required this.item, required this.api, required this.manage, required this.onChanged, this.showVendor = false});
  final Map<String, dynamic> item;
  final ApiClient api;
  final bool manage;
  final bool showVendor;
  final Future<void> Function(Future<dynamic> Function() call) onChanged;

  Future<void> _verify(BuildContext context, String decision) async {
    final note = await askComment(context, title: context.tr(decision == 'VERIFIED' ? 'dd.verify' : 'dd.reject'), label: context.tr('dd.verify_note'), required: decision == 'REJECTED');
    if (note == null) return;
    await onChanged(() => api.post('/vendors/due-diligence/${item['id']}/verify', {'decision': decision, if (note.isNotEmpty) 'note': note}));
  }

  @override
  Widget build(BuildContext context) {
    final d = item;
    final key = '${showVendor ? '${d['vendor_code']}-' : ''}${d['check_type']}';
    return ListTile(
      key: Key('dd-$key'),
      dense: true,
      contentPadding: EdgeInsets.zero,
      leading: Icon(d['result'] == 'PASS' ? Icons.check_circle : d['result'] == 'FAIL' ? Icons.cancel : Icons.warning_amber, size: 20),
      title: Text('${showVendor ? '${d['vendor_code']} · ${d['vendor_name']} · ' : ''}${context.label(d['check_type'] as String)} · ${context.label(d['result'] as String)}'),
      subtitle: Text(ddSubtitle(context, d)),
      trailing: Wrap(spacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
        Tag(context.tr('dd.ver.${d['verification_status']}'), status: ddVerificationTag(d['verification_status'])),
        if (manage && d['verification_status'] == 'UNVERIFIED') ...[
          IconButton(key: Key('dd-verify-$key'), tooltip: context.tr('dd.verify'), icon: const Icon(Icons.verified_outlined, size: 20), onPressed: () => _verify(context, 'VERIFIED')),
          IconButton(key: Key('dd-reject-$key'), tooltip: context.tr('dd.reject'), icon: const Icon(Icons.block, size: 20), onPressed: () => _verify(context, 'REJECTED')),
        ],
      ]),
    );
  }
}

// ---------------------------------------------------------------------------
// Scorecard trong chi tiết NCC
// ---------------------------------------------------------------------------
class VendorScorecardSection extends StatelessWidget {
  const VendorScorecardSection({super.key, required this.vendor, required this.api, required this.manage, required this.onChanged});
  final Map<String, dynamic> vendor;
  final ApiClient api;
  final bool manage;
  final Future<void> Function(Future<dynamic> Function() call) onChanged;

  Future<void> _add(BuildContext context) async {
    Map cfg;
    try {
      cfg = await api.get('/vendors/scorecard-config') as Map;
    } catch (e) {
      if (context.mounted) await showErrorDialog(context, e);
      return;
    }
    if (!context.mounted) return;
    final criteria = ((cfg['payload'] as Map)['criteria'] as List).cast<Map>();
    // Trong trình xử lý sự kiện: đọc không lắng nghe (context.lang dùng watch).
    final lang = context.read<AppState>().locale.languageCode;
    final v = await showFormDialog(context, title: context.tr('vendor.score_add'), note: configText(context, cfg), fields: [
      FieldSpec('period', context.tr('vendor.period'), required: true, hint: context.tr('sc.period_hint')),
      for (final c in criteria)
        FieldSpec('score_${c['code']}', '${lang == 'vi' ? c['name_vi'] : (c['name_en'] ?? c['name_vi'])} (${context.tr('sc.weight', {'w': c['weight']})})',
            type: FieldType.select, required: true, initial: '3', options: [for (var i = 1; i <= 5; i++) ('$i', '$i')]),
      FieldSpec('comment', context.tr('common.note'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await onChanged(() => api.post('/vendors/${vendor['id']}/scorecards', scorecardBody(criteria, v)));
  }

  @override
  Widget build(BuildContext context) {
    final items = ((vendor['scorecards'] as List?) ?? const []).cast<Map>();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Expanded(
          child: Text('${context.tr('vendor.scorecard')}${vendor['average_score'] != null ? ' · ${context.tr('vendor.avg')}: ${vendor['average_score']}/100' : ''}',
              style: const TextStyle(fontWeight: FontWeight.w700)),
        ),
        if (manage) TextButton.icon(key: const Key('vendor-score-add'), onPressed: () => _add(context), icon: const Icon(Icons.add, size: 18), label: Text(context.tr('vendor.score_add'))),
      ]),
      if (items.isEmpty) Text(context.tr('common.empty')),
      for (final s in items)
        ListTile(
          key: Key('sc-${s['period']}'),
          dense: true,
          contentPadding: EdgeInsets.zero,
          title: Text('${s['period']} · ${s['total_score']}/100'),
          subtitle: Text([
            for (final x in ((s['scores'] as List?) ?? const []).cast<Map>()) '${x['criterion_name']} ${x['score']} (${x['weight']})',
            s['comment'], s['evaluated_by_name'],
          ].whereType<String>().join(' · ')),
        ),
    ]);
  }
}

String configText(BuildContext context, Map cfg) {
  final p = (cfg['payload'] as Map?) ?? const {};
  return [
    '${context.tr('sc.config')}: ${cfg['source'] == 'STUDIO' ? context.tr('sc.config_studio', {'code': cfg['code'], 'v': cfg['version_no']}) : context.tr('sc.config_default')}',
    if (p['period_types'] != null) context.tr('sc.periods', {'p': (p['period_types'] as List).join(', ')}),
    if (p['evaluator_roles'] != null) context.tr('sc.evaluators', {'r': (p['evaluator_roles'] as List).join(', ')}),
  ].join(' · ');
}

// ---------------------------------------------------------------------------
// Màn hình danh sách (Menu 08)
// ---------------------------------------------------------------------------
abstract class _ListState<T extends StatefulWidget> extends State<T> {
  List<Map<String, dynamic>>? items;
  Object? error;
  final q = TextEditingController();
  String get path;
  Map<String, String> get query;

  @override
  void initState() {
    super.initState();
    load();
  }

  @override
  void dispose() {
    q.dispose();
    super.dispose();
  }

  Future<void> load() async {
    setState(() => error = null);
    try {
      final r = await context.read<AppState>().api.get(path, query: {if (q.text.trim().isNotEmpty) 'q': q.text.trim(), ...query, 'page_size': '200'}) as Map;
      if (mounted) setState(() => items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => error = e);
    }
  }

  Future<void> run(Future<dynamic> Function() call) async {
    try {
      await call();
      if (mounted) showSnack(context, context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
    await load();
  }

  Widget header(String title, String hint) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
    Text(context.tr(title), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
    const SizedBox(height: 4),
    Text(context.tr(hint), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
    const SizedBox(height: 12),
  ]);

  Widget search(String key, String label) => SizedBox(
    width: 280,
    child: TextField(key: Key(key), controller: q, decoration: InputDecoration(prefixIcon: const Icon(Icons.search), labelText: context.tr(label)), onSubmitted: (_) => load()),
  );

  Widget dropdown(String key, String label, String value, List<(String, String)> options, ValueChanged<String> onChanged) => SizedBox(
    width: 240,
    child: DropdownButtonFormField<String>(
      key: Key(key),
      initialValue: value,
      isExpanded: true,
      decoration: InputDecoration(labelText: context.tr(label)),
      items: [for (final (v, l) in options) DropdownMenuItem(value: v, child: Text(l))],
      onChanged: (v) => onChanged(v ?? ''),
    ),
  );
}

class VendorDueDiligenceScreen extends StatefulWidget {
  const VendorDueDiligenceScreen({super.key});
  @override
  State<VendorDueDiligenceScreen> createState() => _VendorDueDiligenceScreenState();
}

class _VendorDueDiligenceScreenState extends _ListState<VendorDueDiligenceScreen> {
  String _ver = '';
  bool _expiring = false;
  @override
  String get path => '/vendors/due-diligence';
  @override
  Map<String, String> get query => {if (_ver.isNotEmpty) 'verification_status': _ver, if (_expiring) 'expiring_within_days': '30'};

  @override
  Widget build(BuildContext context) {
    if (items == null) return LoadingOrError(error: error, onRetry: load);
    final s = context.read<AppState>();
    final manage = s.user!.can('vendor.manage');
    return ListView(padding: const EdgeInsets.all(16), children: [
      header('dd.list_title', 'dd.list_hint'),
      Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        search('dd-search', 'vendor.search'),
        dropdown('dd-ver', 'dd.filter', _ver, [('', context.tr('common.all')), for (final v in ddVerification) (v, context.tr('dd.ver.$v'))], (v) {
          _ver = v;
          load();
        }),
        FilterChip(key: const Key('dd-expiring'), label: Text(context.tr('dd.expiring')), selected: _expiring, onSelected: (v) {
          _expiring = v;
          load();
        }),
      ]),
      const SizedBox(height: 12),
      if (items!.isEmpty) Text(context.tr('dd.empty')),
      for (final d in items!) Card(margin: const EdgeInsets.only(bottom: 8), child: Padding(padding: const EdgeInsets.symmetric(horizontal: 12), child: DueDiligenceTile(item: d, api: s.api, manage: manage, onChanged: run, showVendor: true))),
    ]);
  }
}

class VendorScorecardsScreen extends StatefulWidget {
  const VendorScorecardsScreen({super.key});
  @override
  State<VendorScorecardsScreen> createState() => _VendorScorecardsScreenState();
}

class _VendorScorecardsScreenState extends _ListState<VendorScorecardsScreen> {
  final _period = TextEditingController();
  Map? _cfg;
  @override
  String get path => '/vendors/scorecards';
  @override
  Map<String, String> get query => {if (_period.text.trim().isNotEmpty) 'period': _period.text.trim().toUpperCase()};

  @override
  Future<void> load() async {
    try {
      final c = await context.read<AppState>().api.get('/vendors/scorecard-config') as Map;
      if (mounted) setState(() => _cfg = c);
    } catch (_) {/* danh sách vẫn hiển thị */}
    await super.load();
  }

  @override
  void dispose() {
    _period.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (items == null) return LoadingOrError(error: error, onRetry: load);
    final lang = context.lang;
    final criteria = ((_cfg?['payload'] as Map?)?['criteria'] as List? ?? const []).cast<Map>();
    return ListView(padding: const EdgeInsets.all(16), children: [
      header('sc.list_title', 'sc.list_hint'),
      if (_cfg != null)
        Card(
          key: const Key('sc-config'),
          margin: const EdgeInsets.only(bottom: 12),
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(configText(context, _cfg!), style: const TextStyle(fontWeight: FontWeight.w600)),
              const SizedBox(height: 4),
              Text([for (final c in criteria) '${lang == 'vi' ? c['name_vi'] : (c['name_en'] ?? c['name_vi'])} ${c['weight']}%'].join(' · ')),
            ]),
          ),
        ),
      Wrap(spacing: 12, runSpacing: 8, children: [
        search('sc-search', 'vendor.search'),
        SizedBox(
          width: 200,
          child: TextField(key: const Key('sc-period'), controller: _period, decoration: InputDecoration(labelText: context.tr('sc.period_filter'), hintText: '2026'), onSubmitted: (_) => load()),
        ),
      ]),
      const SizedBox(height: 12),
      if (items!.isEmpty) Text(context.tr('sc.empty')),
      for (final s in items!)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            key: Key('sc-${s['vendor_code']}-${s['period']}'),
            title: Text('${s['vendor_code']} · ${s['vendor_name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
            subtitle: Text([s['period'], s['evaluated_by_name'], formatDate(s['evaluated_at'] as String?), if (s['config_code'] != null) '${s['config_code']} v${s['config_version']}'].whereType<String>().join(' · ')),
            trailing: Text('${s['total_score']}/100', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
          ),
        ),
    ]);
  }
}

class VendorStatusRequestsScreen extends StatefulWidget {
  const VendorStatusRequestsScreen({super.key});
  @override
  State<VendorStatusRequestsScreen> createState() => _VendorStatusRequestsScreenState();
}

class _VendorStatusRequestsScreenState extends _ListState<VendorStatusRequestsScreen> {
  String _state = 'PENDING';
  @override
  String get path => '/vendors/status-requests';
  @override
  Map<String, String> get query => {if (_state.isNotEmpty) 'status': _state};

  @override
  Widget build(BuildContext context) {
    if (items == null) return LoadingOrError(error: error, onRetry: load);
    final api = context.read<AppState>().api;
    return ListView(padding: const EdgeInsets.all(16), children: [
      header('vst.list_title', 'vst.list_hint'),
      dropdown('vst-filter', 'vst.filter', _state, [('', context.tr('vst.all')), for (final s in statusRequestStates) (s, context.tr('vst.req.$s'))], (v) {
        _state = v;
        load();
      }),
      const SizedBox(height: 12),
      if (items!.isEmpty) Text(context.tr('vst.empty')),
      for (final r in items!) StatusRequestCard(request: r, api: api, onChanged: run, showVendor: true),
    ]);
  }
}
