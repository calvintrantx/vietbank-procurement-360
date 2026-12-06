import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/file_saver.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/documents_panel.dart';
import '../widgets/forms.dart';

/// Phase MN-6: người liên hệ, người ký / uỷ quyền, lịch sử quan hệ NCC, loại NCC, kho tài liệu tập trung.

const contactRoles = ['SALES', 'TECHNICAL', 'BILLING', 'SUPPORT', 'MANAGEMENT', 'OTHER'];
const authorityTypes = ['LEGAL_REPRESENTATIVE', 'POWER_OF_ATTORNEY'];
const signatoryStates = ['EFFECTIVE', 'EXPIRED', 'REVOKED', 'NOT_YET_EFFECTIVE'];
const historyKinds = ['RFX_INVITED', 'QUOTE_SUBMITTED', 'RFX_AWARDED', 'TTMS_APPROVED', 'CONTRACT_SIGNED', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT_PAID'];

/// Trường hồ sơ NCC sửa được; trường bỏ trống gửi null để xoá giá trị cũ.
const vendorProfileFields = ['short_name', 'address', 'website', 'legal_representative', 'relationship_since', 'relationship_note'];

/// Thân PATCH hồ sơ NCC: kèm version, trường văn bản bỏ trống = null.
Map<String, dynamic> vendorProfileBody(Map<String, String> v, int version) => {
  'version': version,
  if (v['name'] != null) 'name': v['name'],
  if (v['vendor_type'] != null) 'vendor_type': v['vendor_type'],
  for (final f in ['tax_code', 'contact_name', 'email', 'phone', ...vendorProfileFields]) f: v[f],
};

/// Thân người ký: hạn mức là chuỗi tiền (không float), ngày ISO.
Map<String, dynamic> signatoryBody(Map<String, String> v) => {
  'full_name': v['full_name'],
  'authority_type': v['authority_type'],
  'valid_from': v['valid_from'],
  for (final f in ['position', 'authorization_no', 'authorized_by', 'scope', 'max_amount_vnd', 'valid_to'])
    if (v[f] != null) f: v[f],
};

String signatoryStateText(BuildContext context, Map s) {
  final st = context.tr('vd.state.${s['state']}');
  final d = s['days_to_expiry'];
  return s['state'] == 'EFFECTIVE' && d is num ? '$st (${context.tr('vd.expires_in', {'n': d})})' : st;
}

String statusForState(Object? state) => switch (state) {
  'EFFECTIVE' => 'ACTIVE',
  'NOT_YET_EFFECTIVE' => 'PENDING',
  _ => 'CANCELLED',
};

String vendorTypeName(BuildContext context, Map v) {
  final name = context.lang == 'vi' ? v['vendor_type_name_vi'] : (v['vendor_type_name_en'] ?? v['vendor_type_name_vi']);
  return (name as String?) ?? context.label(v['vendor_type'] as String?);
}

/// Danh mục loại NCC đang dùng (cho form NCC).
Future<List<(String, String)>> loadVendorTypeOptions(BuildContext context, ApiClient api) async {
  final lang = context.read<AppState>().locale.languageCode;
  final r = await api.get('/vendors/types') as Map;
  return [for (final t in (r['items'] as List).cast<Map>()) (t['code'] as String, '${lang == 'vi' ? t['name_vi'] : t['name_en']}')];
}

// ---------------------------------------------------------------------------
// Khối người liên hệ / người ký trong chi tiết NCC
// ---------------------------------------------------------------------------

class VendorContactsSection extends StatelessWidget {
  const VendorContactsSection({super.key, required this.vendor, required this.api, required this.manage, required this.onChanged});
  final Map<String, dynamic> vendor;
  final ApiClient api;
  final bool manage;
  final Future<void> Function(Future<dynamic> Function() call) onChanged;

  Future<void> _edit(BuildContext context, [Map? c]) async {
    final v = await showFormDialog(context, title: context.tr(c == null ? 'vd.contact_add' : 'vd.contact_edit'), fields: [
      FieldSpec('full_name', context.tr('vd.full_name'), required: true, initial: c?['full_name'] as String?, maxLength: 200),
      FieldSpec('position', context.tr('vd.position'), initial: c?['position'] as String?, maxLength: 200),
      FieldSpec('department', context.tr('vd.department'), initial: c?['department'] as String?, maxLength: 200),
      FieldSpec('role', context.tr('vd.role'), type: FieldType.select, required: true, initial: (c?['role'] as String?) ?? 'SALES',
          options: [for (final r in contactRoles) (r, context.tr('vd.role.$r'))]),
      FieldSpec('email', 'Email', initial: c?['email'] as String?, maxLength: 200),
      FieldSpec('phone', context.tr('vendor.phone'), initial: c?['phone'] as String?, maxLength: 50),
      FieldSpec('is_primary', context.tr('vd.primary'), type: FieldType.select, required: true, initial: '${c?['is_primary'] == true}',
          options: [('true', context.tr('common.yes')), ('false', context.tr('common.no'))]),
      FieldSpec('note', context.tr('common.note'), type: FieldType.multiline, initial: c?['note'] as String?, maxLength: 1000),
    ]);
    if (v == null) return;
    final body = <String, dynamic>{
      'full_name': v['full_name'], 'role': v['role'], 'is_primary': v['is_primary'] == 'true',
      for (final f in ['position', 'department', 'email', 'phone', 'note']) f: v[f],
    };
    final base = '/vendors/${vendor['id']}/contacts';
    if (c == null) {
      body.removeWhere((k, val) => val == null);
      await onChanged(() => api.post(base, body));
    } else {
      await onChanged(() => api.patch('$base/${c['id']}', {...body, 'version': c['version']}));
    }
  }

  Future<void> _delete(BuildContext context, Map c) async {
    if (!await confirmDialog(context, context.tr('vd.contact_delete_confirm'))) return;
    await onChanged(() => api.delete('/vendors/${vendor['id']}/contacts/${c['id']}'));
  }

  @override
  Widget build(BuildContext context) {
    final items = ((vendor['contacts'] as List?) ?? const []).cast<Map>();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Expanded(child: Text(context.tr('vd.contacts'), style: const TextStyle(fontWeight: FontWeight.w700))),
        if (manage) TextButton.icon(key: const Key('vd-contact-add'), onPressed: () => _edit(context), icon: const Icon(Icons.add, size: 18), label: Text(context.tr('vd.contact_add'))),
      ]),
      if (items.isEmpty) Text(context.tr('vd.contacts_empty')),
      for (final c in items)
        ListTile(
          key: Key('vd-contact-${c['full_name']}'),
          dense: true,
          contentPadding: EdgeInsets.zero,
          leading: Icon(c['is_primary'] == true ? Icons.star : Icons.person_outline, size: 20),
          title: Text('${c['full_name']}${c['position'] != null ? ' · ${c['position']}' : ''}'),
          subtitle: Text([context.tr('vd.role.${c['role']}'), if (c['is_primary'] == true) context.tr('vd.primary'), c['department'], c['email'], c['phone'], c['note']]
              .whereType<String>().join(' · ')),
          trailing: manage
              ? Row(mainAxisSize: MainAxisSize.min, children: [
                  IconButton(tooltip: context.tr('vd.contact_edit'), icon: const Icon(Icons.edit_outlined, size: 18), onPressed: () => _edit(context, c)),
                  IconButton(tooltip: context.tr('vd.contact_delete'), icon: const Icon(Icons.delete_outline, size: 18), onPressed: () => _delete(context, c)),
                ])
              : null,
        ),
    ]);
  }
}

class VendorSignatoriesSection extends StatelessWidget {
  const VendorSignatoriesSection({super.key, required this.vendor, required this.api, required this.manage, required this.onChanged});
  final Map<String, dynamic> vendor;
  final ApiClient api;
  final bool manage;
  final Future<void> Function(Future<dynamic> Function() call) onChanged;

  Future<void> _add(BuildContext context) async {
    final v = await showFormDialog(context, title: context.tr('vd.sig_add'), note: context.tr('vd.sig_note'), fields: [
      FieldSpec('full_name', context.tr('vd.full_name'), required: true, maxLength: 200),
      FieldSpec('position', context.tr('vd.position'), maxLength: 200),
      FieldSpec('authority_type', context.tr('vd.authority'), type: FieldType.select, required: true, initial: 'POWER_OF_ATTORNEY',
          options: [for (final a in authorityTypes) (a, context.tr('vd.auth.$a'))]),
      FieldSpec('authorization_no', context.tr('vd.auth_no'), maxLength: 100),
      FieldSpec('authorized_by', context.tr('vd.auth_by'), maxLength: 200),
      FieldSpec('scope', context.tr('vd.scope'), type: FieldType.multiline, maxLength: 2000),
      FieldSpec('max_amount_vnd', context.tr('vd.limit'), type: FieldType.money, hint: context.tr('vd.no_limit')),
      FieldSpec('valid_from', context.tr('vd.valid_from'), type: FieldType.date, required: true, initial: isoDate(DateTime.now())),
      FieldSpec('valid_to', context.tr('vd.valid_to'), type: FieldType.date),
    ]);
    if (v == null) return;
    await onChanged(() => api.post('/vendors/${vendor['id']}/signatories', signatoryBody(v)));
  }

  Future<void> _revoke(BuildContext context, Map s) async {
    final reason = await askComment(context, title: context.tr('vd.sig_revoke'), label: context.tr('vd.sig_reason'), required: true);
    if (reason == null) return;
    await onChanged(() => api.patch('/vendors/${vendor['id']}/signatories/${s['id']}', {'version': s['version'], 'status': 'REVOKED', 'revoked_reason': reason}));
  }

  @override
  Widget build(BuildContext context) {
    final items = ((vendor['signatories'] as List?) ?? const []).cast<Map>();
    final lang = context.lang;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Row(children: [
        Expanded(child: Text(context.tr('vd.signatories'), style: const TextStyle(fontWeight: FontWeight.w700))),
        if (manage) TextButton.icon(key: const Key('vd-sig-add'), onPressed: () => _add(context), icon: const Icon(Icons.add, size: 18), label: Text(context.tr('vd.sig_add'))),
      ]),
      if (items.isEmpty) Text(context.tr('vd.sig_empty')),
      for (final s in items)
        ListTile(
          key: Key('vd-sig-${s['full_name']}'),
          dense: true,
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.draw_outlined, size: 20),
          title: Text('${s['full_name']}${s['position'] != null ? ' · ${s['position']}' : ''}'),
          subtitle: Text([
            context.tr('vd.auth.${s['authority_type']}'),
            s['authorization_no'],
            '${formatDate(s['valid_from'] as String?)} - ${s['valid_to'] != null ? formatDate(s['valid_to'] as String?) : '…'}',
            '${context.tr('vd.limit')}: ${s['max_amount_vnd'] != null ? formatMoney('${s['max_amount_vnd']}', 'VND', lang) : context.tr('vd.no_limit')}',
            s['scope'], s['revoked_reason'],
          ].whereType<String>().join(' · ')),
          trailing: Wrap(spacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Tag(signatoryStateText(context, s), status: statusForState(s['state'])),
            if (manage && s['status'] == 'ACTIVE')
              IconButton(key: Key('vd-sig-revoke-${s['full_name']}'), tooltip: context.tr('vd.sig_revoke'), icon: const Icon(Icons.block, size: 18), onPressed: () => _revoke(context, s)),
          ]),
        ),
    ]);
  }
}

// ---------------------------------------------------------------------------
// Lịch sử quan hệ
// ---------------------------------------------------------------------------

class VendorHistoryDialog extends StatefulWidget {
  const VendorHistoryDialog({super.key, required this.vendorId});
  final String vendorId;

  @override
  State<VendorHistoryDialog> createState() => _VendorHistoryDialogState();
}

class _VendorHistoryDialogState extends State<VendorHistoryDialog> {
  Map<String, dynamic>? _h;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await context.read<AppState>().api.get('/vendors/${widget.vendorId}/history') as Map;
      if (mounted) setState(() => _h = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final h = _h;
    final lang = context.lang;
    String money(Object? v) => v == null ? context.tr('common.masked') : formatMoney('$v', 'VND', lang);
    String date(Object? v) => v == null ? '—' : formatDate('$v');
    final s = (h?['summary'] as Map?) ?? const {};
    final events = ((h?['events'] as List?) ?? const []).cast<Map>();
    return AlertDialog(
      title: Text(h == null ? context.tr('vh.title') : '${context.tr('vh.title')} · ${h['vendor']['code']}'),
      content: SizedBox(
        width: 820,
        child: h == null
            ? SizedBox(height: 140, child: LoadingOrError(error: _error, onRetry: _load))
            : SingleChildScrollView(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(context.tr('vh.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
                  const SizedBox(height: 8),
                  InfoRow(context.tr('vh.first'), Text(date(s['first_evidence_date']), key: const Key('vh-first'))),
                  InfoRow(context.tr('vd.rel_since'), Text(date(s['relationship_since']), key: const Key('vh-since'))),
                  InfoRow(context.tr('vh.last'), Text(date(s['last_evidence_date']))),
                  InfoRow(context.tr('vh.rfx'), Text('${s['rfx_invited']} / ${s['rfx_quoted']} / ${s['rfx_awarded']}', key: const Key('vh-rfx'))),
                  if (s['win_rate_pct'] != null) InfoRow(context.tr('vh.win_rate'), Text('${s['win_rate_pct']}%')),
                  InfoRow(context.tr('vh.ttms'), Text('${s['ttms_approved']}')),
                  InfoRow(context.tr('vh.contracts'), Text('${s['contracts']} (${s['contracts_active']})', key: const Key('vh-contracts'))),
                  InfoRow(context.tr('vh.contract_value'), Text(money(s['contract_value_vnd']), key: const Key('vh-value'))),
                  InfoRow(context.tr('vh.paid'), Text(money(s['paid_vnd']), key: const Key('vh-paid'))),
                  InfoRow(context.tr('vh.deliveries'), Text('${s['deliveries']} / ${s['acceptances']}')),
                  const Divider(),
                  Text(context.tr('vh.events'), style: const TextStyle(fontWeight: FontWeight.w700)),
                  if (events.isEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text(context.tr('vh.empty'))),
                  for (final (i, e) in events.indexed)
                    ListTile(
                      key: Key('vh-ev-$i'),
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: SizedBox(width: 92, child: Text(date(e['event_date']), style: const TextStyle(fontWeight: FontWeight.w600))),
                      title: Text('${context.tr('vh.kind.${e['kind']}')} · ${e['ref_code']}'),
                      subtitle: Text([e['title'], if (e['amount_vnd'] != null) money(e['amount_vnd'])].whereType<String>().join(' · ')),
                    ),
                ]),
              ),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.close')))],
    );
  }
}

/// Lịch sử quan hệ Vendor (Menu 08): tóm tắt từng NCC, chọn để xem dòng thời gian.
class VendorRelationshipsScreen extends StatefulWidget {
  const VendorRelationshipsScreen({super.key});

  @override
  State<VendorRelationshipsScreen> createState() => _VendorRelationshipsScreenState();
}

class _VendorRelationshipsScreenState extends State<VendorRelationshipsScreen> {
  List<Map<String, dynamic>>? _items;
  Object? _error;
  final _q = TextEditingController();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await context.read<AppState>().api.get('/vendors/relationships', query: {if (_q.text.trim().isNotEmpty) 'q': _q.text.trim(), 'page_size': '200'}) as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text(context.tr('vh.list_title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
      const SizedBox(height: 4),
      Text(context.tr('vh.list_hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      const SizedBox(height: 12),
      SizedBox(
        width: 320,
        child: TextField(key: const Key('vr-search'), controller: _q, decoration: InputDecoration(prefixIcon: const Icon(Icons.search), labelText: context.tr('vendor.search')), onSubmitted: (_) => _load()),
      ),
      const SizedBox(height: 12),
      if (_items!.isEmpty) Text(context.tr('common.empty')),
      for (final v in _items!)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            key: Key('vr-${v['code']}'),
            title: Text('${v['code']} · ${v['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
            subtitle: Text([
              '${context.tr('vh.first')}: ${v['first_evidence_date'] != null ? formatDate('${v['first_evidence_date']}') : '—'}',
              if (v['relationship_since'] != null) '${context.tr('vd.rel_since')}: ${formatDate('${v['relationship_since']}')}',
              '${context.tr('vh.rfx')}: ${v['rfx_invited']} / - / ${v['rfx_awarded']}',
              '${context.tr('vh.contracts')}: ${v['contracts']} (${v['contracts_active']})',
              if (v['average_score'] != null) '${context.tr('vh.score')}: ${v['average_score']}/100',
            ].join(' · ')),
            trailing: Tag(context.label(v['status'] as String), status: v['status'] == 'ACTIVE' ? 'ACTIVE' : 'CANCELLED'),
            onTap: () => showDialog<void>(context: context, builder: (_) => VendorHistoryDialog(vendorId: v['id'] as String)),
          ),
        ),
    ]);
  }
}

// ---------------------------------------------------------------------------
// Sổ người ký / uỷ quyền (Menu 08 › Contacts & Authorization)
// ---------------------------------------------------------------------------

class VendorSignatoriesScreen extends StatefulWidget {
  const VendorSignatoriesScreen({super.key});

  @override
  State<VendorSignatoriesScreen> createState() => _VendorSignatoriesScreenState();
}

class _VendorSignatoriesScreenState extends State<VendorSignatoriesScreen> {
  List<Map<String, dynamic>>? _items;
  Object? _error;
  final _q = TextEditingController();
  String _state = '';
  bool _expiring = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await context.read<AppState>().api.get('/vendors/signatories', query: {
        if (_q.text.trim().isNotEmpty) 'q': _q.text.trim(),
        if (_state.isNotEmpty) 'state': _state,
        if (_expiring) 'expiring_within_days': '30',
        'page_size': '200',
      }) as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final lang = context.lang;
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text(context.tr('vs.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
      const SizedBox(height: 4),
      Text(context.tr('vs.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      const SizedBox(height: 12),
      Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        SizedBox(
          width: 280,
          child: TextField(key: const Key('vs-search'), controller: _q, decoration: InputDecoration(prefixIcon: const Icon(Icons.search), labelText: context.tr('vendor.search')), onSubmitted: (_) => _load()),
        ),
        SizedBox(
          width: 220,
          child: DropdownButtonFormField<String>(
            key: const Key('vs-state'),
            initialValue: _state,
            isExpanded: true,
            decoration: InputDecoration(labelText: context.tr('vs.state')),
            items: [DropdownMenuItem(value: '', child: Text(context.tr('common.all'))), for (final s in signatoryStates) DropdownMenuItem(value: s, child: Text(context.tr('vd.state.$s')))],
            onChanged: (v) {
              _state = v ?? '';
              _load();
            },
          ),
        ),
        FilterChip(key: const Key('vs-expiring'), label: Text(context.tr('vs.expiring')), selected: _expiring, onSelected: (v) {
          _expiring = v;
          _load();
        }),
      ]),
      const SizedBox(height: 12),
      if (_items!.isEmpty) Text(context.tr('vs.empty')),
      for (final s in _items!)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            key: Key('vs-${s['vendor_code']}-${s['full_name']}'),
            title: Text('${s['full_name']}${s['position'] != null ? ' · ${s['position']}' : ''}', style: const TextStyle(fontWeight: FontWeight.w600)),
            subtitle: Text([
              '${s['vendor_code']} · ${s['vendor_name']}',
              context.tr('vd.auth.${s['authority_type']}'),
              s['authorization_no'],
              '${formatDate(s['valid_from'] as String?)} - ${s['valid_to'] != null ? formatDate(s['valid_to'] as String?) : '…'}',
              '${context.tr('vd.limit')}: ${s['max_amount_vnd'] != null ? formatMoney('${s['max_amount_vnd']}', 'VND', lang) : context.tr('vd.no_limit')}',
            ].whereType<String>().join(' · ')),
            trailing: Tag(signatoryStateText(context, s), status: statusForState(s['state'])),
          ),
        ),
    ]);
  }
}

// ---------------------------------------------------------------------------
// Loại NCC (Menu 08 › Loại nhà cung cấp)
// ---------------------------------------------------------------------------

class VendorTypesScreen extends StatefulWidget {
  const VendorTypesScreen({super.key});

  @override
  State<VendorTypesScreen> createState() => _VendorTypesScreenState();
}

class _VendorTypesScreenState extends State<VendorTypesScreen> {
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
      final r = await _api.get('/vendors/types', query: {'include_inactive': 'true'}) as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<dynamic> Function() call) async {
    try {
      await call();
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _edit([Map? t]) async {
    final v = await showFormDialog(context, title: context.tr(t == null ? 'vt.add' : 'common.edit'), fields: [
      if (t == null) FieldSpec('code', context.tr('vt.code'), required: true, maxLength: 30),
      FieldSpec('name_vi', context.tr('vt.name_vi'), required: true, initial: t?['name_vi'] as String?, maxLength: 200),
      FieldSpec('name_en', context.tr('vt.name_en'), required: true, initial: t?['name_en'] as String?, maxLength: 200),
      FieldSpec('sort_order', context.tr('vt.sort'), type: FieldType.number, initial: '${t?['sort_order'] ?? 100}'),
    ]);
    if (v == null) return;
    final body = <String, dynamic>{'name_vi': v['name_vi'], 'name_en': v['name_en'], if (v['sort_order'] != null) 'sort_order': int.parse(v['sort_order']!.split('.').first)};
    if (t == null) {
      await _run(() => _api.post('/vendors/types', {'code': v['code']!.toUpperCase(), ...body}));
    } else {
      await _run(() => _api.patch('/vendors/types/${t['code']}', body));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final manage = context.watch<AppState>().user!.can('master.manage');
    final lang = context.lang;
    return ListView(padding: const EdgeInsets.all(16), children: [
      Wrap(spacing: 12, crossAxisAlignment: WrapCrossAlignment.center, children: [
        Text(context.tr('vt.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        if (manage) FilledButton.icon(key: const Key('vt-add'), onPressed: _edit, icon: const Icon(Icons.add), label: Text(context.tr('vt.add'))),
      ]),
      const SizedBox(height: 12),
      for (final t in _items!)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            key: Key('vt-${t['code']}'),
            title: Text('${t['code']} · ${lang == 'vi' ? t['name_vi'] : t['name_en']}'),
            subtitle: Text('${context.tr('vt.count', {'n': t['vendor_count'] ?? 0})} · ${context.tr('vt.sort')}: ${t['sort_order']}'),
            onTap: manage ? () => _edit(t) : null,
            trailing: manage
                ? Switch(key: Key('vt-active-${t['code']}'), value: t['is_active'] == true, onChanged: (v) => _run(() => _api.patch('/vendors/types/${t['code']}', {'is_active': v})))
                : Tag(context.tr(t['is_active'] == true ? 'vt.active' : 'common.no'), status: t['is_active'] == true ? 'ACTIVE' : 'CANCELLED'),
          ),
        ),
    ]);
  }
}

// ---------------------------------------------------------------------------
// Kho tài liệu tập trung (Menu 13)
// ---------------------------------------------------------------------------

class DocumentLibraryScreen extends StatefulWidget {
  const DocumentLibraryScreen({super.key});

  @override
  State<DocumentLibraryScreen> createState() => _DocumentLibraryScreenState();
}

class _DocumentLibraryScreenState extends State<DocumentLibraryScreen> {
  List<Map<String, dynamic>>? _items;
  int _total = 0;
  Object? _error;
  final _q = TextEditingController();
  String _entity = '';
  String _kind = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await context.read<AppState>().api.get('/documents/library', query: {
        if (_q.text.trim().isNotEmpty) 'q': _q.text.trim(),
        if (_entity.isNotEmpty) 'entity': _entity,
        if (_kind.isNotEmpty) 'doc_kind': _kind,
        'page_size': '200',
      }) as Map;
      if (mounted) {
        setState(() {
          _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
          _total = (r['total'] as num?)?.toInt() ?? _items!.length;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _download(Map<String, dynamic> d) async {
    try {
      final bytes = await context.read<AppState>().api.getBytes('/documents/${d['id']}/download');
      final saved = await saveBytesFile(d['filename'] as String, bytes, mime: d['mime_type'] as String);
      if (mounted) showSnack(context, saved == null ? context.tr('doc.downloaded') : '${context.tr('doc.saved_to')} $saved');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final kinds = _entity.isEmpty ? documentKinds.values.expand((k) => k).toSet().toList() : documentKinds[_entity]!;
    return ListView(padding: const EdgeInsets.all(16), children: [
      Text(context.tr('dl.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
      const SizedBox(height: 4),
      Text(context.tr('dl.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
      const SizedBox(height: 12),
      Wrap(spacing: 12, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
        SizedBox(
          width: 300,
          child: TextField(key: const Key('dl-search'), controller: _q, decoration: InputDecoration(prefixIcon: const Icon(Icons.search), labelText: context.tr('dl.search')), onSubmitted: (_) => _load()),
        ),
        SizedBox(
          width: 200,
          child: DropdownButtonFormField<String>(
            key: const Key('dl-entity'),
            initialValue: _entity,
            isExpanded: true,
            decoration: InputDecoration(labelText: context.tr('dl.entity')),
            items: [DropdownMenuItem(value: '', child: Text(context.tr('common.all'))), for (final e in documentKinds.keys) DropdownMenuItem(value: e, child: Text(context.tr('dl.entity.$e')))],
            onChanged: (v) {
              _entity = v ?? '';
              _kind = '';
              _load();
            },
          ),
        ),
        SizedBox(
          width: 220,
          child: DropdownButtonFormField<String>(
            key: ValueKey('dl-kind-$_entity'),
            initialValue: _kind,
            isExpanded: true,
            decoration: InputDecoration(labelText: context.tr('dl.kind')),
            items: [DropdownMenuItem(value: '', child: Text(context.tr('common.all'))), for (final k in kinds) DropdownMenuItem(value: k, child: Text(context.label(k)))],
            onChanged: (v) {
              _kind = v ?? '';
              _load();
            },
          ),
        ),
        Text(context.tr('dl.total', {'n': _total}), key: const Key('dl-total')),
      ]),
      const SizedBox(height: 12),
      if (_items!.isEmpty) Text(context.tr('dl.empty')),
      for (final d in _items!)
        Card(
          margin: const EdgeInsets.only(bottom: 8),
          child: ListTile(
            key: Key('dl-${d['filename']}'),
            leading: Icon(d['mime_type'] == 'application/pdf' ? Icons.picture_as_pdf_outlined : Icons.insert_drive_file_outlined),
            title: Text('${d['filename']}', style: const TextStyle(fontWeight: FontWeight.w600)),
            subtitle: Text([
              '${context.tr('dl.entity.${d['entity']}')} ${d['ref_code'] ?? ''}${d['ref_title'] != null ? ' · ${d['ref_title']}' : ''}',
              context.label(d['doc_kind'] as String?),
              formatDateTime(d['uploaded_at'] as String?),
              d['uploaded_by_name'],
              if (d['is_confidential'] == true) context.tr('dl.confidential'),
            ].whereType<String>().join(' · ')),
            trailing: IconButton(key: Key('dl-download-${d['filename']}'), tooltip: context.tr('doc.download'), icon: const Icon(Icons.download), onPressed: () => _download(d)),
          ),
        ),
    ]);
  }
}
