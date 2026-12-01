import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/file_saver.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

typedef PickedFile = ({String name, Uint8List bytes});

/// Excel Template & Import kế hoạch năm (REQ-MN-009): tải mẫu, tải file lên, xem trước, bỏ qua dòng, xác nhận, đối chiếu; Mapping Profile.
class PlanImportScreen extends StatefulWidget {
  const PlanImportScreen({super.key});

  /// Cho phép test thay hộp chọn file.
  static Future<PickedFile?> Function()? pickOverride;

  @override
  State<PlanImportScreen> createState() => _PlanImportScreenState();
}

class _PlanImportScreenState extends State<PlanImportScreen> {
  int _year = DateTime.now().year + 1;
  List<Map<String, dynamic>>? _batches;
  List<Map<String, dynamic>>? _profiles;
  Map<String, dynamic>? _master;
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
      final r = await Future.wait([
        _api.get('/plan-imports', query: {'year': _year}),
        _api.get('/plan-imports/profiles'),
        if (_master == null) _api.get('/master/all'),
      ]);
      if (!mounted) return;
      List<Map<String, dynamic>> items(dynamic m) => ((m as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      setState(() {
        _batches = items(r[0]);
        _profiles = items(r[1]);
        if (r.length > 2) _master = (r[2] as Map).cast<String, dynamic>();
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _downloadTemplate() async {
    final lang = context.read<AppState>().locale.languageCode;
    try {
      final bytes = await _api.getBytes('/plan-imports/template?year=$_year&lang=$lang');
      final path = await saveBytesFile('Vietbank_Annual_Procurement_Planning_Template_$_year.xlsx', bytes,
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      if (mounted) showSnack(context, path ?? context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<PickedFile?> _pick() async {
    if (PlanImportScreen.pickOverride != null) return PlanImportScreen.pickOverride!();
    final picked = await FilePicker.pickFiles(type: FileType.custom, allowedExtensions: const ['xlsx']);
    if (picked.isEmpty) return null;
    return (name: picked.first.name, bytes: await picked.first.readAsBytes());
  }

  Future<void> _upload() async {
    final file = await _pick();
    if (file == null || !mounted) return;
    final lang = context.read<AppState>().locale.languageCode;
    final depts = masterOptions(_master!['departments'] as List, lang);
    final form = await showFormDialog(context, title: context.tr('imp.upload'), note: file.name, fields: [
      FieldSpec('mode', context.tr('imp.mode'), type: FieldType.select, required: true, initial: 'STANDARD',
          options: [('STANDARD', context.tr('imp.mode.STANDARD')), ('INTELLIGENT', context.tr('imp.mode.INTELLIGENT'))]),
      FieldSpec('department_id', context.tr('imp.default_dept'), type: FieldType.select, options: depts),
      FieldSpec('profile_id', context.tr('imp.profile'), type: FieldType.select,
          options: [for (final p in _profiles!) ('${p['id']}', '${p['name']}')]),
    ]);
    if (form == null || !mounted) return;
    try {
      final fields = <String, String>{'fiscal_year': '$_year', 'mode': '${form['mode']}'};
      for (final k in const ['department_id', 'profile_id']) {
        final v = form[k];
        if (v != null && v.isNotEmpty) fields[k] = v;
      }
      final b = await _api.upload('/plan-imports', fields, file.name, file.bytes);
      if (!mounted) return;
      await _load();
      if (mounted) await _open((b as Map).cast<String, dynamic>());
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _open(Map<String, dynamic> b) async {
    await showDialog<void>(context: context, builder: (_) => ImportBatchDialog(id: b['id'] as String, initial: b['rows'] != null ? b : null));
    await _load();
  }

  Future<void> _createProfile() async {
    final v = await showFormDialog(context, title: context.tr('imp.profile.create'), fields: [
      FieldSpec('name', context.tr('imp.profile.name'), required: true, maxLength: 120),
      FieldSpec('sheet', context.tr('imp.profile.sheet'), maxLength: 64),
      FieldSpec('header_row', context.tr('imp.profile.header_row'), type: FieldType.number),
      FieldSpec('columns', context.tr('imp.profile.columns'), type: FieldType.multiline, maxLength: 2000),
    ]);
    if (v == null || !mounted) return;
    final columns = parseColumnSpec(v['columns'] ?? '');
    if (columns == null) {
      showSnack(context, context.tr('imp.profile.bad_columns'), error: true);
      return;
    }
    final pk = <String, dynamic>{
      if ((v['sheet'] ?? '').isNotEmpty) 'sheet': v['sheet'],
      if (int.tryParse(v['header_row'] ?? '') != null) 'header_row': int.parse(v['header_row']!),
      if (columns.isNotEmpty) 'columns': columns,
    };
    try {
      await _api.post('/plan-imports/profiles', {'name': v['name'], 'config': {'packages': pk}});
      if (mounted) showSnack(context, context.tr('common.saved'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _deleteProfile(Map<String, dynamic> p) async {
    if (!await confirmDialog(context, '${context.tr('common.delete')}: ${p['name']}?')) return;
    try {
      await _api.delete('/plan-imports/profiles/${p['id']}?version=${p['version']}');
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_batches == null || _master == null) return LoadingOrError(error: _error, onRetry: _load);
    final state = context.watch<AppState>();
    final canCreate = state.user!.can('plan.create');
    final years = [for (var y = DateTime.now().year - 1; y <= DateTime.now().year + 3; y++) y];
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
              Text(context.tr('imp.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              DropdownButton<int>(
                key: const Key('imp-year'),
                value: _year,
                items: [for (final y in years) DropdownMenuItem(value: y, child: Text('$y'))],
                onChanged: (v) {
                  if (v == null) return;
                  setState(() => _year = v);
                  _load();
                },
              ),
              if (canCreate) OutlinedButton.icon(key: const Key('imp-template'), onPressed: _downloadTemplate, icon: const Icon(Icons.download_outlined), label: Text(context.tr('imp.template'))),
              if (canCreate) FilledButton.icon(key: const Key('imp-upload'), onPressed: _upload, icon: const Icon(Icons.upload_file), label: Text(context.tr('imp.upload'))),
            ],
          ),
          const SizedBox(height: 4),
          Text(context.tr('imp.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 12),
          SectionCard(
            title: context.tr('imp.history'),
            child: _batches!.isEmpty
                ? Text(context.tr('imp.empty'))
                : Column(children: [
                    for (final b in _batches!)
                      ListTile(
                        key: Key('imp-${b['code']}'),
                        contentPadding: EdgeInsets.zero,
                        onTap: () => _open(b),
                        leading: const Icon(Icons.table_view_outlined),
                        title: Text('${b['code']} · ${b['file_name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                        subtitle: Text('${context.tr('imp.mode.${b['mode']}')} · ${b['created_by_name']} · ${formatDateTime('${b['created_at']}')}'),
                        trailing: Tag(context.tr('imp.st.${b['status']}'), status: '${b['status']}'),
                      ),
                  ]),
          ),
          const SizedBox(height: 12),
          SectionCard(
            title: context.tr('imp.profiles'),
            trailing: canCreate ? IconButton(key: const Key('imp-profile-create'), tooltip: context.tr('imp.profile.create'), onPressed: _createProfile, icon: const Icon(Icons.add)) : null,
            child: _profiles!.isEmpty
                ? Text(context.tr('imp.profile.empty'))
                : Column(children: [
                    for (final p in _profiles!)
                      ListTile(
                        key: Key('imp-profile-${p['name']}'),
                        contentPadding: EdgeInsets.zero,
                        title: Text('${p['name']}'),
                        subtitle: Text(describeProfile(p['config'])),
                        trailing: p['created_by'] == state.user!.id
                            ? IconButton(tooltip: context.tr('common.delete'), onPressed: () => _deleteProfile(p), icon: const Icon(Icons.delete_outline))
                            : null,
                      ),
                  ]),
          ),
        ],
      ),
    );
  }
}

/// "name=B; proposed_amount=E" -> {name: B, proposed_amount: E}. Trả null nếu sai cú pháp.
Map<String, String>? parseColumnSpec(String s) {
  final out = <String, String>{};
  for (final part in s.split(RegExp(r'[;\n]'))) {
    final t = part.trim();
    if (t.isEmpty) continue;
    final i = t.indexOf('=');
    if (i <= 0 || i == t.length - 1) return null;
    out[t.substring(0, i).trim()] = t.substring(i + 1).trim();
  }
  return out;
}

String describeProfile(dynamic config) {
  final pk = (config is Map ? config['packages'] : null) as Map?;
  if (pk == null) return '';
  final cols = (pk['columns'] as Map?)?.entries.map((e) => '${e.key}=${e.value}').join('; ') ?? '';
  return [if (pk['sheet'] != null) '"${pk['sheet']}"', if (pk['header_row'] != null) '#${pk['header_row']}', cols].where((x) => x.isNotEmpty).join(' · ');
}

/// Chi tiết lô import: xem trước, review từng dòng, xác nhận, đối chiếu.
class ImportBatchDialog extends StatefulWidget {
  const ImportBatchDialog({super.key, required this.id, this.initial});
  final String id;
  final Map<String, dynamic>? initial;

  @override
  State<ImportBatchDialog> createState() => _ImportBatchDialogState();
}

class _ImportBatchDialogState extends State<ImportBatchDialog> {
  Map<String, dynamic>? _b;
  Object? _error;
  bool _busy = false;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _b = widget.initial;
    if (_b == null) _load();
  }

  Future<void> _load() async {
    try {
      final b = await _api.get('/plan-imports/${widget.id}');
      if (mounted) setState(() => _b = (b as Map).cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<dynamic> Function() f, {String? ok}) async {
    setState(() => _busy = true);
    try {
      final r = await f();
      if (!mounted) return;
      if (r is Map) setState(() => _b = r.cast<String, dynamic>());
      if (ok != null) showSnack(context, ok);
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _confirm() async {
    final n = (_b!['summary'] as Map)['packages']['to_import'];
    if (!await confirmDialog(context, context.tr('imp.confirm_q', {'n': n}))) return;
    if (!mounted) return;
    await _run(() => _api.post('/plan-imports/${widget.id}/confirm', {'version': _b!['version']}), ok: context.tr('imp.created', {'n': n}));
  }

  Future<void> _source() async {
    try {
      final bytes = await _api.getBytes('/plan-imports/${widget.id}/source');
      final path = await saveBytesFile('${_b!['file_name']}', bytes, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      if (mounted) showSnack(context, path ?? context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final b = _b;
    return Dialog(
      insetPadding: const EdgeInsets.all(16),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 1100),
        child: b == null
            ? SizedBox(height: 240, child: LoadingOrError(error: _error, onRetry: _load))
            : _content(context, b),
      ),
    );
  }

  Widget _content(BuildContext context, Map<String, dynamic> b) {
    final lang = context.read<AppState>().locale.languageCode;
    final me = context.read<AppState>().user!.id;
    final s = (b['summary'] as Map).cast<String, dynamic>();
    final ex = (b['extraction'] as Map).cast<String, dynamic>();
    final open = b['status'] == 'VALIDATED' && b['created_by'] == me;
    final rows = (b['rows'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
    String money(Map? m) => (m == null || m.isEmpty) ? '0' : m.entries.map((e) => formatMoney('${e.value}', '${e.key}', lang)).join(' + ');
    final declared = s['declared_total_check'] as Map?;
    final rec = b['reconciliation'] as Map?;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 16, 8, 8),
          child: Row(children: [
            Expanded(child: Text('${b['code']} · ${b['file_name']}', style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
            Tag(context.tr('imp.st.${b['status']}'), status: '${b['status']}'),
            IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close)),
          ]),
        ),
        Flexible(
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.symmetric(horizontal: 20),
            children: [
              Wrap(spacing: 12, runSpacing: 12, children: [
                for (final t in const [('packages', 'imp.packages', Icons.inventory_2_outlined), ('lines', 'imp.lines', Icons.list_alt), ('payments', 'imp.payments', Icons.calendar_month_outlined)])
                  SizedBox(
                    width: 300,
                    child: KpiCard(
                      key: Key('imp-kpi-${t.$1}'),
                      label: context.tr('imp.n_rows', {'n': s[t.$1]['total'], 'e': s[t.$1]['errors'], 'i': s[t.$1]['to_import']}),
                      value: context.tr(t.$2),
                      icon: t.$3,
                      color: (s[t.$1]['blocking'] as num) > 0 ? Colors.red.shade700 : null,
                    ),
                  ),
              ]),
              const SizedBox(height: 12),
              _kv(context.tr('imp.total_packages'), money(s['package_totals'] as Map?), key: 'imp-total-packages'),
              _kv(context.tr('imp.total_lines'), money(s['line_totals'] as Map?)),
              _kv(context.tr('imp.total_payments'), formatMoney('${s['payment_total_vnd']}', 'VND', lang)),
              if (declared != null)
                ListTile(
                  key: const Key('imp-declared'),
                  contentPadding: EdgeInsets.zero,
                  leading: Icon(declared['match'] == true ? Icons.check_circle_outline : Icons.warning_amber, color: declared['match'] == true ? Colors.green : Colors.orange),
                  title: Text(context.tr(declared['match'] == true ? 'imp.declared_ok' : 'imp.declared_bad')),
                  subtitle: Text(context.tr('imp.declared', {'d': formatMoney('${declared['declared']}', 'VND', lang), 'c': declared['computed'] == null ? '-' : formatMoney('${declared['computed']}', 'VND', lang)})),
                ),
              for (final w in (ex['warnings'] as List? ?? const []))
                ListTile(contentPadding: EdgeInsets.zero, leading: const Icon(Icons.info_outline, color: Colors.orange), title: Text(context.errorText(ApiException(0, '${w['code']}', '${w['message']}')))),
              for (final m in ((ex['mappings'] as Map?) ?? const {}).entries)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Text(
                    '${context.tr(m.key == 'PACKAGE' ? 'imp.packages' : m.key == 'LINE' ? 'imp.lines' : 'imp.payments')} · ${context.tr('imp.mapping', {'s': m.value['sheet'], 'r': m.value['header_row']})}'
                    '${(m.value['unmapped_headers'] as List).isEmpty ? '' : '\n${context.tr('imp.unmapped', {'c': (m.value['unmapped_headers'] as List).join(', ')})}'}',
                    style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13),
                  ),
                ),
              if ((ex['skipped'] as List? ?? const []).isNotEmpty)
                Text(context.tr('imp.skipped', {'n': (ex['skipped'] as List).length}), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13)),
              if (rec != null) ...[
                const SizedBox(height: 12),
                SectionCard(
                  key: const Key('imp-reconcile'),
                  title: context.tr('imp.reconcile'),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    for (final k in const [('packages', 'imp.packages'), ('lines', 'imp.lines'), ('payments', 'imp.payments')])
                      Row(children: [
                        Icon(rec[k.$1]['match'] == true ? Icons.check_circle : Icons.error, color: rec[k.$1]['match'] == true ? Colors.green : Colors.red, size: 18),
                        const SizedBox(width: 8),
                        Expanded(child: Text('${context.tr(k.$2)}: ${rec[k.$1]['count_imported']} · ${context.tr(rec[k.$1]['match'] == true ? 'imp.match' : 'imp.mismatch')}')),
                      ]),
                  ]),
                ),
              ],
              const Divider(height: 24),
              for (final r in rows) _row(context, r, open, lang),
              const SizedBox(height: 12),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
          child: Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.end, children: [
            if (open && s['can_confirm'] != true) Text(context.tr('imp.cannot_confirm'), style: TextStyle(color: Colors.red.shade700)),
            TextButton.icon(key: const Key('imp-source'), onPressed: _source, icon: const Icon(Icons.download_outlined), label: Text(context.tr('imp.source'))),
            if (open)
              OutlinedButton(key: const Key('imp-cancel'), onPressed: _busy ? null : () => _run(() => _api.post('/plan-imports/${widget.id}/cancel', {'version': b['version']})), child: Text(context.tr('imp.cancel'))),
            if (open)
              FilledButton.icon(key: const Key('imp-confirm'), onPressed: _busy || s['can_confirm'] != true ? null : _confirm, icon: const Icon(Icons.check), label: Text(context.tr('imp.confirm'))),
          ]),
        ),
      ],
    );
  }

  Widget _kv(String k, String v, {String? key}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Row(children: [Expanded(child: Text(k)), Text(v, key: key == null ? null : Key(key), style: const TextStyle(fontWeight: FontWeight.w600))]),
      );

  Widget _row(BuildContext context, Map<String, dynamic> r, bool open, String lang) {
    final d = (r['data'] as Map).cast<String, dynamic>();
    final errors = (r['errors'] as List).cast<Map>();
    final warnings = (r['warnings'] as List).cast<Map>();
    final t = '${r['target']}';
    final skip = r['action'] == 'SKIP';
    final title = t == 'PACKAGE'
        ? '${d['package_ref'] ?? ''} · ${d['name'] ?? '-'}'
        : t == 'LINE'
            ? '${d['package_ref'] ?? ''} › ${d['description'] ?? '-'} · ${d['quantity'] ?? ''} ${d['uom'] ?? ''}'
            : '${d['package_ref'] ?? ''} › ${d['period'] ?? '-'}';
    final amount = t == 'PACKAGE' ? d['proposed_amount'] : t == 'LINE' ? d['line_total'] : d['amount_vnd'];
    final cur = t == 'PAYMENT' ? 'VND' : '${d['currency'] ?? 'VND'}';
    return Card(
      key: Key('imp-row-$t-${r['seq']}'),
      color: errors.isNotEmpty && !skip ? Colors.red.withValues(alpha: 0.05) : null,
      margin: const EdgeInsets.only(bottom: 6),
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Icon(t == 'PACKAGE' ? Icons.inventory_2_outlined : t == 'LINE' ? Icons.subdirectory_arrow_right : Icons.payments_outlined, size: 18),
            const SizedBox(width: 8),
            Expanded(
              child: Text(title, style: TextStyle(fontWeight: FontWeight.w600, decoration: skip ? TextDecoration.lineThrough : null)),
            ),
            if (amount != null) Text(formatMoney('$amount', cur, lang)),
            const SizedBox(width: 8),
            Text('${r['sheet']} · ${context.tr('imp.row', {'r': r['row_no']})}', style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
            if (open)
              Padding(
                padding: const EdgeInsets.only(left: 8),
                child: SegmentedButton<String>(
                  key: Key('imp-action-$t-${r['seq']}'),
                  showSelectedIcon: false,
                  segments: [ButtonSegment(value: 'CREATE', label: Text(context.tr('imp.keep'))), ButtonSegment(value: 'SKIP', label: Text(context.tr('imp.skip')))],
                  selected: {'${r['action']}'},
                  onSelectionChanged: _busy
                      ? null
                      : (v) => _run(() => _api.patch('/plan-imports/${widget.id}/rows/${r['id']}', {'action': v.first, 'version': _b!['version']})),
                ),
              ),
          ]),
          if (d['department_label'] != null) Text('${d['department_label']} · ${d['expense_type'] ?? ''}', style: const TextStyle(fontSize: 13)),
          if (r['duplicate_code'] != null) Text(context.tr('imp.duplicate', {'c': r['duplicate_code']}), style: TextStyle(color: Colors.orange.shade800, fontSize: 13)),
          for (final e in errors)
            Text('• ${e['cell'] ?? ''} ${e['field'] ?? ''}: ${e['message']}', style: TextStyle(color: Colors.red.shade700, fontSize: 13)),
          for (final w in warnings)
            Text('• ${w['cell'] ?? ''} ${w['message']}', style: TextStyle(color: Colors.orange.shade800, fontSize: 13)),
        ]),
      ),
    );
  }
}
