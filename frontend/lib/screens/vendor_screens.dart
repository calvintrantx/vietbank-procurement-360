import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';
import 'vendor_mn6_screens.dart';

const _statuses = ['ACTIVE', 'INACTIVE', 'BLACKLISTED'];
const _ddTypes = ['LEGAL', 'FINANCIAL', 'TAX', 'REFERENCE', 'SECURITY', 'OTHER'];
const _ddResults = ['PASS', 'CONDITIONAL', 'FAIL'];
const _criteria = ['quality', 'delivery', 'price', 'service', 'compliance'];

/// Nhà cung cấp: danh sách, thêm, thẩm định (Due Diligence), chấm điểm (Scorecard), đưa vào danh sách đen.
class VendorsScreen extends StatefulWidget {
  const VendorsScreen({super.key});

  @override
  State<VendorsScreen> createState() => _VendorsScreenState();
}

class _VendorsScreenState extends State<VendorsScreen> {
  List<Map<String, dynamic>>? _items;
  Object? _error;
  final _q = TextEditingController();
  String _status = '';

  ApiClient get _api => context.read<AppState>().api;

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
      final r = await _api.get('/vendors', query: {if (_q.text.trim().isNotEmpty) 'q': _q.text.trim(), if (_status.isNotEmpty) 'status': _status, 'page_size': '100'}) as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _create() async {
    List<(String, String)> types;
    try {
      types = await loadVendorTypeOptions(context, _api);
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      return;
    }
    if (!mounted) return;
    final v = await showFormDialog(context, title: context.tr('vendor.add'), fields: [
      FieldSpec('name', context.tr('vendor.name'), required: true, maxLength: 300),
      FieldSpec('tax_code', context.tr('vendor.tax_code'), hint: '0312345678'),
      FieldSpec('vendor_type', context.tr('vendor.type'), type: FieldType.select, initial: types.any((t) => t.$1 == 'OTHER') ? 'OTHER' : null, required: true, options: types),
      FieldSpec('short_name', context.tr('vd.short_name'), maxLength: 100),
      FieldSpec('legal_representative', context.tr('vd.legal_rep'), maxLength: 200),
      FieldSpec('address', context.tr('vd.address'), maxLength: 500),
      FieldSpec('contact_name', context.tr('vendor.contact')),
      FieldSpec('email', 'Email'),
      FieldSpec('phone', context.tr('vendor.phone')),
      FieldSpec('relationship_since', context.tr('vd.rel_since'), type: FieldType.date),
    ]);
    if (v == null || !mounted) return;
    try {
      await _api.post('/vendors', v);
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final manage = context.watch<AppState>().user!.can('vendor.manage');
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(
          spacing: 12,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Text(context.tr('nav.vendors'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
            if (manage) FilledButton.icon(key: const Key('vendor-add'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('vendor.add'))),
          ],
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 12,
          runSpacing: 8,
          children: [
            SizedBox(
              width: 280,
              child: TextField(key: const Key('vendor-search'), controller: _q, decoration: InputDecoration(prefixIcon: const Icon(Icons.search), labelText: context.tr('vendor.search')), onSubmitted: (_) => _load()),
            ),
            SizedBox(
              width: 200,
              child: DropdownButtonFormField<String>(
                initialValue: _status,
                isExpanded: true,
                decoration: InputDecoration(labelText: context.tr('pr.status')),
                items: [DropdownMenuItem(value: '', child: Text(context.tr('common.all'))), for (final s in _statuses) DropdownMenuItem(value: s, child: Text(context.label(s)))],
                onChanged: (v) {
                  _status = v ?? '';
                  _load();
                },
              ),
            ),
          ],
        ),
        const SizedBox(height: 12),
        if (_items!.isEmpty) Text(context.tr('common.empty')),
        for (final v in _items!)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: ListTile(
              key: Key('vendor-${v['code']}'),
              title: Text('${v['code']} · ${v['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
              subtitle: Text([vendorTypeName(context, v), v['tax_code'], v['contact_name'], v['email']].whereType<String>().join(' · ')),
              trailing: Tag(context.label(v['status'] as String), status: v['status'] == 'ACTIVE' ? 'ACTIVE' : 'CANCELLED'),
              onTap: () async {
                await showDialog<void>(context: context, builder: (_) => VendorDetailDialog(id: v['id'] as String, api: _api, manage: manage));
                if (mounted) _load();
              },
            ),
          ),
      ],
    );
  }
}

class VendorDetailDialog extends StatefulWidget {
  const VendorDetailDialog({super.key, required this.id, required this.api, required this.manage});
  final String id;
  final ApiClient api;
  final bool manage;

  @override
  State<VendorDetailDialog> createState() => _VendorDetailDialogState();
}

class _VendorDetailDialogState extends State<VendorDetailDialog> {
  Map<String, dynamic>? _v;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await widget.api.get('/vendors/${widget.id}') as Map;
      if (mounted) setState(() => _v = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _do(Future<void> Function() fn) async {
    try {
      await fn();
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _call(Future<dynamic> Function() call) => _do(() async => call());

  Future<void> _editProfile() async {
    final v0 = _v!;
    List<(String, String)> types;
    try {
      types = await loadVendorTypeOptions(context, widget.api);
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      return;
    }
    if (!mounted) return;
    if (!types.any((t) => t.$1 == v0['vendor_type'])) types = [(v0['vendor_type'] as String, vendorTypeName(context, v0)), ...types];
    String? s(Object? x) => x?.toString();
    final v = await showFormDialog(context, title: context.tr('vd.edit'), fields: [
      FieldSpec('name', context.tr('vendor.name'), required: true, initial: s(v0['name']), maxLength: 300),
      FieldSpec('vendor_type', context.tr('vendor.type'), type: FieldType.select, required: true, initial: s(v0['vendor_type']), options: types),
      FieldSpec('tax_code', context.tr('vendor.tax_code'), initial: s(v0['tax_code'])),
      FieldSpec('short_name', context.tr('vd.short_name'), initial: s(v0['short_name']), maxLength: 100),
      FieldSpec('legal_representative', context.tr('vd.legal_rep'), initial: s(v0['legal_representative']), maxLength: 200),
      FieldSpec('address', context.tr('vd.address'), initial: s(v0['address']), maxLength: 500),
      FieldSpec('website', context.tr('vd.website'), initial: s(v0['website']), maxLength: 200),
      FieldSpec('contact_name', context.tr('vendor.contact'), initial: s(v0['contact_name'])),
      FieldSpec('email', 'Email', initial: s(v0['email'])),
      FieldSpec('phone', context.tr('vendor.phone'), initial: s(v0['phone'])),
      FieldSpec('relationship_since', context.tr('vd.rel_since'), type: FieldType.date, initial: s(v0['relationship_since'])),
      FieldSpec('relationship_note', context.tr('vd.rel_note'), type: FieldType.multiline, initial: s(v0['relationship_note']), maxLength: 1000),
    ]);
    if (v == null) return;
    await _call(() => widget.api.patch('/vendors/${widget.id}', vendorProfileBody(v, (v0['version'] as num?)?.toInt() ?? 1)));
  }

  Future<void> _addDd() async {
    final v = await showFormDialog(context, title: context.tr('vendor.dd_add'), fields: [
      FieldSpec('check_type', context.tr('vendor.dd_type'), type: FieldType.select, required: true, initial: 'LEGAL', options: [for (final t in _ddTypes) (t, context.label(t))]),
      FieldSpec('result', context.tr('vendor.dd_result'), type: FieldType.select, required: true, initial: 'PASS', options: [for (final t in _ddResults) (t, context.label(t))]),
      FieldSpec('valid_until', context.tr('vendor.valid_until'), type: FieldType.date),
      FieldSpec('notes', context.tr('common.note'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await _do(() async => widget.api.post('/vendors/${widget.id}/due-diligence', v));
  }

  Future<void> _addScore() async {
    final v = await showFormDialog(context, title: context.tr('vendor.score_add'), note: context.tr('vendor.score_note'), fields: [
      FieldSpec('period', context.tr('vendor.period'), required: true, hint: '2026-Q4'),
      for (final c in _criteria) FieldSpec(c, context.tr('vendor.crit.$c'), type: FieldType.select, required: true, initial: '3', options: [for (var i = 1; i <= 5; i++) ('$i', '$i')]),
      FieldSpec('comment', context.tr('common.note'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null) return;
    await _do(() async => widget.api.post('/vendors/${widget.id}/scorecards', {
      'period': v['period'],
      for (final c in _criteria) c: int.parse(v[c]!),
      if (v['comment'] != null) 'comment': v['comment'],
    }));
  }

  /// Duyệt / tạm ngưng ngành hàng của NCC (REQ-MN-018): điều kiện mời vào RFx của ngành hàng đó và các ngành con.
  Future<void> _setCategory([Map? current]) async {
    final cats = context.read<AppState>().masterList('categories');
    final v = await showFormDialog(context, title: context.tr('vendor.cat_set'), note: context.tr('vendor.cat_note'), fields: [
      FieldSpec('category_id', context.tr('vendor.category'), type: FieldType.select, required: true, initial: current?['category_id'] as String?,
          options: masterOptions(cats, context.lang)),
      FieldSpec('status', context.tr('pr.status'), type: FieldType.select, required: true, initial: (current?['status'] as String?) ?? 'APPROVED',
          options: [for (final s in const ['APPROVED', 'SUSPENDED']) (s, context.tr('vendor.cat.$s'))]),
      FieldSpec('valid_until', context.tr('vendor.valid_until'), type: FieldType.date, initial: current?['valid_until'] as String?),
      FieldSpec('note', context.tr('common.note'), type: FieldType.multiline, maxLength: 1000),
    ]);
    if (v == null) return;
    await _do(() async => widget.api.put('/vendors/${widget.id}/categories/${v['category_id']}', {
      'status': v['status'],
      if (v['valid_until'] != null) 'valid_until': v['valid_until'],
      if (v['note'] != null) 'note': v['note'],
    }));
  }

  Future<void> _changeStatus() async {
    final v = await showFormDialog(context, title: context.tr('vendor.change_status'), note: context.tr('vendor.status_note'), fields: [
      FieldSpec('status', context.tr('pr.status'), type: FieldType.select, required: true, initial: _v!['status'] as String, options: [for (final s in _statuses) (s, context.label(s))]),
      FieldSpec('status_reason', context.tr('common.reason'), type: FieldType.multiline, required: true, maxLength: 1000),
    ]);
    if (v == null) return;
    await _do(() async => widget.api.patch('/vendors/${widget.id}', v));
  }

  @override
  Widget build(BuildContext context) {
    final v = _v;
    return AlertDialog(
      title: Text(v == null ? '…' : '${v['code']} · ${v['name']}'),
      content: SizedBox(
        width: 760,
        child: v == null
            ? SizedBox(height: 120, child: LoadingOrError(error: _error, onRetry: _load))
            : SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text([vendorTypeName(context, v), v['tax_code'], v['contact_name'], v['email'], v['phone']].whereType<String>().join(' · ')),
                    const SizedBox(height: 8),
                    Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                      Tag(context.label(v['status'] as String), status: v['status'] == 'ACTIVE' ? 'ACTIVE' : 'CANCELLED'),
                      if (widget.manage) TextButton(key: const Key('vendor-status'), onPressed: _changeStatus, child: Text(context.tr('vendor.change_status'))),
                      if (widget.manage) TextButton.icon(key: const Key('vd-edit'), onPressed: _editProfile, icon: const Icon(Icons.edit_outlined, size: 18), label: Text(context.tr('vd.edit'))),
                      OutlinedButton.icon(
                        key: const Key('vd-history'),
                        onPressed: () => showDialog<void>(context: context, builder: (_) => VendorHistoryDialog(vendorId: widget.id)),
                        icon: const Icon(Icons.history, size: 18),
                        label: Text(context.tr('vh.open')),
                      ),
                    ]),
                    if (v['short_name'] != null) InfoRow(context.tr('vd.short_name'), Text('${v['short_name']}')),
                    if (v['legal_representative'] != null) InfoRow(context.tr('vd.legal_rep'), Text('${v['legal_representative']}')),
                    if (v['address'] != null) InfoRow(context.tr('vd.address'), Text('${v['address']}')),
                    if (v['website'] != null) InfoRow(context.tr('vd.website'), Text('${v['website']}')),
                    if (v['relationship_since'] != null) InfoRow(context.tr('vd.rel_since'), Text(formatDate('${v['relationship_since']}'), key: const Key('vd-rel-since'))),
                    if (v['relationship_note'] != null) InfoRow(context.tr('vd.rel_note'), Text('${v['relationship_note']}')),
                    const Divider(),
                    VendorContactsSection(vendor: v, api: widget.api, manage: widget.manage, onChanged: _call),
                    const Divider(),
                    VendorSignatoriesSection(vendor: v, api: widget.api, manage: widget.manage, onChanged: _call),
                    const Divider(),
                    Row(children: [
                      Expanded(child: Text(context.tr('vendor.categories'), style: const TextStyle(fontWeight: FontWeight.w700))),
                      if (widget.manage) TextButton.icon(key: const Key('vendor-cat-add'), onPressed: _setCategory, icon: const Icon(Icons.add, size: 18), label: Text(context.tr('vendor.cat_set'))),
                    ]),
                    if (((v['categories'] as List?) ?? const []).isEmpty) Text(context.tr('vendor.cat_empty')),
                    for (final c in ((v['categories'] as List?) ?? const []).cast<Map>())
                      ListTile(
                        key: Key('vendor-cat-${c['category_code']}'),
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(c['is_effective'] == true ? Icons.verified_outlined : Icons.block, size: 20),
                        title: Text('${c['category_code']} · ${c['category_name']}'),
                        subtitle: Text([
                          context.tr(c['is_effective'] == true ? 'vendor.cat.effective' : 'vendor.cat.${c['status']}'),
                          if (c['valid_until'] != null) '${context.tr('vendor.valid_until')}: ${formatDate(c['valid_until'] as String)}',
                          c['note'], c['approved_by_name'],
                        ].whereType<String>().join(' · ')),
                        onTap: widget.manage ? () => _setCategory(c) : null,
                      ),
                    const Divider(),
                    Row(children: [
                      Expanded(child: Text(context.tr('vendor.dd'), style: const TextStyle(fontWeight: FontWeight.w700))),
                      if (widget.manage) TextButton.icon(key: const Key('vendor-dd-add'), onPressed: _addDd, icon: const Icon(Icons.add, size: 18), label: Text(context.tr('vendor.dd_add'))),
                    ]),
                    if ((v['due_diligence'] as List).isEmpty) Text(context.tr('common.empty')),
                    for (final d in (v['due_diligence'] as List).cast<Map>())
                      ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        leading: Icon(d['result'] == 'PASS' ? Icons.check_circle : d['result'] == 'FAIL' ? Icons.cancel : Icons.warning_amber, size: 20),
                        title: Text('${context.label(d['check_type'] as String)} · ${context.label(d['result'] as String)}'),
                        subtitle: Text([d['valid_until'] != null ? '${context.tr('vendor.valid_until')}: ${formatDate(d['valid_until'] as String)}' : null, d['notes'], d['checked_by_name'], formatDateTime(d['checked_at'] as String?)].whereType<String>().join(' · ')),
                      ),
                    const Divider(),
                    Row(children: [
                      Expanded(
                        child: Text(
                          '${context.tr('vendor.scorecard')}${v['average_score'] != null ? ' · ${context.tr('vendor.avg')}: ${v['average_score']}/100' : ''}',
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                      ),
                      if (widget.manage) TextButton.icon(key: const Key('vendor-score-add'), onPressed: _addScore, icon: const Icon(Icons.add, size: 18), label: Text(context.tr('vendor.score_add'))),
                    ]),
                    if ((v['scorecards'] as List).isEmpty) Text(context.tr('common.empty')),
                    for (final s in (v['scorecards'] as List).cast<Map>())
                      ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        title: Text('${s['period']} · ${s['total_score']}/100'),
                        subtitle: Text([for (final c in _criteria) '${context.tr('vendor.crit.$c')} ${s[c]}', s['comment'], s['evaluated_by_name']].whereType<String>().join(' · ')),
                      ),
                  ],
                ),
              ),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.close')))],
    );
  }
}
