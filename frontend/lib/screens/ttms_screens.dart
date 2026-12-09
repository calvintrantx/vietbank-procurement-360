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

const _ttmsStatuses = ['DRAFT', 'INTERNAL_REVIEW', 'RETURNED', 'INTERNAL_APPROVED', 'COMMITTEE_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED'];

/// Danh sách TTMS / PO. Một TTMS có thể gộp dòng hàng của nhiều PR và PR con, hoặc cả gói theo ngân sách PR.
class TtmsListScreen extends StatefulWidget {
  const TtmsListScreen({super.key, this.openId});

  /// Mở sẵn hồ sơ khi vào từ drill-down của Dashboard / Báo cáo (`?open=<id>`).
  final String? openId;

  @override
  State<TtmsListScreen> createState() => _TtmsListScreenState();
}

class _TtmsListScreenState extends State<TtmsListScreen> {
  String? _status;
  bool _pendingMine = false;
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
      final r = await _api.get('/ttms', query: {'page_size': 100, if (_status != null) 'status': _status, if (_pendingMine) 'pending_my_approval': 'true', if (_search.text.trim().isNotEmpty) 'q': _search.text.trim()}) as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _create() async {
    final id = await showDialog<String>(context: context, builder: (_) => const _TtmsEditor());
    if (id != null) {
      await _load();
      if (mounted) await _open(id);
    }
  }

  Future<void> _open(String id) async {
    await showDialog<void>(context: context, builder: (_) => _TtmsDialog(id: id));
    await _load();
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
              Text(context.tr('nav.ttms'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              DropdownButton<String?>(
                value: _status,
                hint: Text(context.tr('common.status')),
                items: [DropdownMenuItem(value: null, child: Text(context.tr('common.all'))), for (final s in _ttmsStatuses) DropdownMenuItem(value: s, child: Text(context.tr('ttms.st.$s')))],
                onChanged: (v) {
                  setState(() => _status = v);
                  _load();
                },
              ),
              FilterChip(
                label: Text(context.tr('ttms.pending_mine')),
                selected: _pendingMine,
                onSelected: (v) {
                  setState(() => _pendingMine = v);
                  _load();
                },
              ),
              SizedBox(
                width: 240,
                child: TextField(controller: _search, decoration: InputDecoration(isDense: true, prefixIcon: const Icon(Icons.search), hintText: context.tr('common.search')), onSubmitted: (_) => _load()),
              ),
              if (user.can('ttms.create')) FilledButton.icon(key: const Key('ttms-create'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('ttms.create'))),
            ],
          ),
          const SizedBox(height: 8),
          Text(context.tr('ttms.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 12),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('ttms.empty'))),
          for (final t in _items!)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                key: Key('ttms-${t['code']}'),
                onTap: () => _open(t['id'] as String),
                title: Text('${t['code']} · ${t['title']}', maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text('${formatMoney('${t['total_vnd']}', 'VND', lang)}  ·  ${t['prepared_by_name']}  ·  ${formatDate('${t['created_at']}')}'),
                trailing: Tag(context.tr('ttms.st.${t['status']}'), status: '${t['status']}'),
              ),
            ),
        ],
      ),
    );
  }
}

class _TtmsDialog extends StatefulWidget {
  const _TtmsDialog({required this.id});
  final String id;

  @override
  State<_TtmsDialog> createState() => _TtmsDialogState();
}

class _TtmsDialogState extends State<_TtmsDialog> {
  Map<String, dynamic>? _t;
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
      final r = await _api.get('/ttms/${widget.id}') as Map;
      if (mounted) setState(() => _t = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<dynamic> Function() call) async {
    setState(() => _busy = true);
    try {
      final r = await call() as Map;
      if (!mounted) return;
      setState(() => _t = r.cast<String, dynamic>());
      showSnack(context, context.tr('common.saved'));
    } catch (e) {
      // Hộp thoại TTMS che snackbar: báo lỗi bằng hộp thoại riêng để người duyệt đọc được (vd. thiếu bản PDF đã ký).
      if (mounted) await showErrorDialog(context, e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _action(String a) async {
    final t = _t!;
    final v = t['version'];
    switch (a) {
      case 'submit':
        return _run(() => _api.post('/ttms/${widget.id}/submit', {'version': v}));
      case 'cancel':
        final reason = await askComment(context, title: context.tr('ttms.act.cancel'), required: true);
        if (reason == null) return;
        return _run(() => _api.post('/ttms/${widget.id}/cancel', {'version': v, 'reason': reason}));
      case 'edit':
        final id = await showDialog<String>(context: context, builder: (_) => _TtmsEditor(existing: t));
        if (id != null) await _load();
        return;
      default:
        final needComment = a != 'approve';
        final c = await askComment(context, title: context.tr('ttms.act.$a'), required: needComment);
        if (c == null) return;
        return _run(() => _api.post('/ttms/${widget.id}/decision', {'action': a, 'version': v, if (c.isNotEmpty) 'comment': c}));
    }
  }

  /// In tờ trình (PDF) theo mẫu TTMS đang hiệu lực trong Administration Studio hoặc mẫu chọn (Phase MN-4b).
  Future<void> _document() async {
    try {
      String? code;
      final tpl = ((await _api.get('/rfqs/document-templates', query: {'scope': 'TTMS'}) as Map)['items'] as List).cast<Map>();
      if (tpl.isNotEmpty && mounted) {
        final v = await showFormDialog(context, title: context.tr('ttms.document'), fields: [
          FieldSpec('template_code', context.tr('rfx.template'), type: FieldType.select, initial: '',
              options: [('', context.tr('rfx.template_default')), for (final x in tpl) ('${x['code']}', '${x['code']} · ${x['name']} (v${x['version_no']})')]),
        ]);
        if (v == null) return;
        code = (v['template_code'] ?? '').isEmpty ? null : v['template_code'];
      }
      final bytes = await _api.getBytes('/ttms/${widget.id}/document${code != null ? '?template_code=$code' : ''}');
      final path = await saveBytesFile('TTMS_${_t!['code']}.pdf', bytes);
      if (mounted) showSnack(context, path ?? context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  /// Phiếu trình ký TTMS (stamp tên + giờ duyệt từng bước, ô ký tay), DEF-003.
  Future<void> _approvalSheet() async {
    try {
      final bytes = await _api.getBytes('/ttms/${widget.id}/approval-sheet');
      final name = 'phieu-trinh-ky-${(_t!['code'] as String).replaceAll(RegExp(r'[^A-Za-z0-9-]'), '_')}.pdf';
      final path = await saveBytesFile(name, bytes);
      if (mounted) showSnack(context, path == null ? context.tr('sheet.saved') : context.tr('sheet.saved_to', {'path': path}));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _comment() async {
    final c = await askComment(context, title: context.tr('ttms.comment'), required: true);
    if (c == null) return;
    await _run(() => _api.post('/ttms/${widget.id}/comments', {'body': c}));
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.read<AppState>().locale.languageCode;
    final t = _t;
    String m(Object? v, [String cur = 'VND']) => formatMoney('$v', cur, lang);
    return AlertDialog(
      title: Text(t == null ? context.tr('nav.ttms') : '${t['code']} · ${t['title']}'),
      content: SizedBox(
        width: 820,
        child: t == null
            ? SizedBox(height: 160, child: LoadingOrError(error: _error, onRetry: _load))
            : SingleChildScrollView(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    InfoRow(context.tr('common.status'), Align(alignment: Alignment.centerLeft, child: Tag(context.tr('ttms.st.${t['status']}'), status: '${t['status']}'))),
                    InfoRow(context.tr('ttms.total'), Text(m(t['total_vnd']), style: const TextStyle(fontWeight: FontWeight.w700))),
                    InfoRow(context.tr('ttms.prepared_by'), Text('${t['prepared_by_name']}')),
                    if (t['committee_required'] == true) InfoRow(context.tr('ttms.committee'), Text(context.tr('common.yes'))),
                    if (t['cancel_reason'] != null) InfoRow(context.tr('ttms.cancel_reason'), Text('${t['cancel_reason']}')),
                    const Divider(),
                    Text(context.tr('ttms.lines'), style: const TextStyle(fontWeight: FontWeight.w700)),
                    SingleChildScrollView(
                      scrollDirection: Axis.horizontal,
                      child: DataTable(
                        columnSpacing: 20,
                        columns: [for (final k in const ['ttms.col.pr', 'ttms.col.item', 'ttms.col.vendor', 'ttms.col.qty', 'ttms.col.price', 'ttms.col.vat', 'ttms.col.total']) DataColumn(label: Text(context.tr(k)))],
                        rows: [
                          for (final l in t['lines'] as List)
                            DataRow(cells: [
                              DataCell(Text('${l['pr_code']}')),
                              DataCell(Text('${l['item_name']}')),
                              DataCell(Text('${l['vendor_code'] ?? ''} ${l['vendor_name'] ?? ''}')),
                              DataCell(Text('${l['quantity']} ${l['uom']}')),
                              DataCell(Text(m(l['unit_price'], '${l['currency']}'))),
                              DataCell(Text('${l['vat_rate']}%')),
                              DataCell(Text(m(l['total_vnd']))),
                            ]),
                        ],
                      ),
                    ),
                    if ((t['approvals'] as List).isNotEmpty) ...[
                      const Divider(),
                      Text(context.tr('ttms.approvals'), style: const TextStyle(fontWeight: FontWeight.w700)),
                      for (final a in t['approvals'] as List)
                        Text('${a['stage']} · ${a['seat'] ?? (a['level_name'] != null ? '${a['level_name']} (${a['required_role_code']})' : a['required_role_code'])} · ${a['status']}${a['decided_by_name'] != null ? ' · ${a['decided_by_name']}' : ''}${a['comment'] != null ? ' · ${a['comment']}' : ''}'),
                    ],
                    if ((t['comments'] as List).isNotEmpty) ...[
                      const Divider(),
                      Text(context.tr('ttms.comments'), style: const TextStyle(fontWeight: FontWeight.w700)),
                      for (final c in t['comments'] as List) Text('${c['author_name']}: ${c['body']}'),
                    ],
                    const Divider(),
                    DocumentsPanel(entity: 'ttms', entityId: widget.id, canUpload: t['can_update'] == true),
                  ],
                ),
              ),
      ),
      actions: [
        if (t != null && !_busy) ...[
          TextButton(onPressed: _comment, child: Text(context.tr('ttms.comment'))),
          if ((t['approvals'] as List? ?? const []).isNotEmpty)
            TextButton.icon(key: const Key('ttms-approval-sheet'), onPressed: _approvalSheet, icon: const Icon(Icons.print_outlined, size: 18), label: Text(context.tr('sheet.print'))),
          TextButton.icon(key: const Key('ttms-document'), onPressed: _document, icon: const Icon(Icons.picture_as_pdf_outlined, size: 18), label: Text(context.tr('ttms.document'))),
          for (final a in (t['allowed_actions'] as List).cast<String>()) FilledButton.tonal(key: Key('ttms-act-$a'), onPressed: () => _action(a), child: Text(context.tr('ttms.act.$a'))),
        ],
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.close'))),
      ],
    );
  }
}

/// Soạn TTMS: chọn dòng hàng từ nhiều PR / PR con, hoặc cả gói của PR (trọn gói, không cần đơn giá từng hạng mục).
class _TtmsEditor extends StatefulWidget {
  const _TtmsEditor({this.existing});
  final Map<String, dynamic>? existing;

  @override
  State<_TtmsEditor> createState() => _TtmsEditorState();
}

class _EditorLine {
  _EditorLine({this.prLineId, this.prId, required this.label, required this.vendorId, required this.quantity, required this.unitPrice, required this.vat});
  final String? prLineId;
  final String? prId;
  final String label;
  final String vendorId;
  final String quantity;
  final String unitPrice;
  final String vat;

  Map<String, dynamic> toJson() => {if (prLineId != null) 'pr_line_id': prLineId else 'pr_id': prId, 'vendor_id': vendorId, 'quantity': quantity, 'unit_price': unitPrice, 'vat_rate': vat};
}

class _TtmsEditorState extends State<_TtmsEditor> {
  final _title = TextEditingController();
  final _desc = TextEditingController();
  final List<_EditorLine> _lines = [];
  bool _busy = false;
  String? _err;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    if (e != null) {
      _title.text = '${e['title']}';
      _desc.text = '${e['description'] ?? ''}';
      for (final l in e['lines'] as List) {
        _lines.add(_EditorLine(
          prLineId: l['pr_line_id'] as String,
          label: '${l['pr_code']} · ${l['item_name']}',
          vendorId: l['vendor_id'] as String,
          quantity: '${l['quantity']}',
          unitPrice: '${l['unit_price']}',
          vat: '${l['vat_rate']}',
        ));
      }
    }
  }

  @override
  void dispose() {
    _title.dispose();
    _desc.dispose();
    super.dispose();
  }

  Future<void> _addLine() async {
    final l = await showDialog<_EditorLine>(context: context, builder: (_) => const _AddLineDialog());
    if (l != null) setState(() => _lines.add(l));
  }

  Future<void> _save() async {
    if (_title.text.trim().length < 3) {
      setState(() => _err = context.tr('ttms.err.title'));
      return;
    }
    if (_lines.isEmpty) {
      setState(() => _err = context.tr('ttms.err.lines'));
      return;
    }
    setState(() {
      _busy = true;
      _err = null;
    });
    try {
      final body = {'title': _title.text.trim(), 'description': _desc.text.trim().isEmpty ? null : _desc.text.trim(), 'lines': [for (final l in _lines) l.toJson()]};
      final e = widget.existing;
      final r = e == null ? await _api.post('/ttms', body) as Map : await _api.patch('/ttms/${e['id']}', {'version': e['version'], ...body}) as Map;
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
    final lang = context.read<AppState>().locale.languageCode;
    double total = 0;
    for (final l in _lines) {
      total += (double.tryParse(l.quantity) ?? 0) * (double.tryParse(l.unitPrice) ?? 0) * (1 + (double.tryParse(l.vat) ?? 0) / 100);
    }
    return AlertDialog(
      title: Text(widget.existing == null ? context.tr('ttms.create') : context.tr('ttms.act.edit')),
      content: SizedBox(
        width: 640,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TextField(key: const Key('ttms-title'), controller: _title, maxLength: 300, decoration: InputDecoration(labelText: '${context.tr('ttms.title')} *', counterText: '')),
              const SizedBox(height: 8),
              TextField(controller: _desc, minLines: 2, maxLines: 4, decoration: InputDecoration(labelText: context.tr('ttms.description'))),
              const SizedBox(height: 12),
              Row(children: [
                Expanded(child: Text(context.tr('ttms.lines'), style: const TextStyle(fontWeight: FontWeight.w700))),
                OutlinedButton.icon(key: const Key('ttms-add-line'), onPressed: _addLine, icon: const Icon(Icons.add), label: Text(context.tr('ttms.add_line'))),
              ]),
              if (_lines.isEmpty) Padding(padding: const EdgeInsets.all(12), child: Text(context.tr('ttms.err.lines'))),
              for (var i = 0; i < _lines.length; i++)
                ListTile(
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  title: Text(_lines[i].label),
                  subtitle: Text('${_lines[i].quantity} × ${formatMoney(_lines[i].unitPrice, 'VND', lang)}  ·  VAT ${_lines[i].vat}%'),
                  trailing: IconButton(icon: const Icon(Icons.delete_outline), onPressed: () => setState(() => _lines.removeAt(i))),
                ),
              const Divider(),
              Text('${context.tr('ttms.total')}: ${formatMoney(total.round().toString(), 'VND', lang)}', style: const TextStyle(fontWeight: FontWeight.w700)),
              if (_err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_err!, style: const TextStyle(color: Colors.redAccent))),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: _busy ? null : () => Navigator.of(context).pop(), child: Text(context.tr('common.cancel'))),
        FilledButton(key: const Key('ttms-save'), onPressed: _busy ? null : _save, child: Text(context.tr('common.save'))),
      ],
    );
  }
}

class _AddLineDialog extends StatefulWidget {
  const _AddLineDialog();

  @override
  State<_AddLineDialog> createState() => _AddLineDialogState();
}

class _AddLineDialogState extends State<_AddLineDialog> {
  final _q = TextEditingController();
  final _qty = TextEditingController(text: '1');
  final _price = TextEditingController();
  final _vat = TextEditingController(text: '10');
  List<Map<String, dynamic>> _prs = [];
  List<Map<String, dynamic>> _vendors = [];
  Map<String, dynamic>? _pr;
  List<Map<String, dynamic>> _prLines = [];
  String _lineId = 'PACKAGE';
  String? _vendorId;
  String? _err;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _search();
    // NCC được giao dịch: ACTIVE và CONDITIONAL (MN-6b, cùng quy tắc với backend vendorCanTransact).
    Future.wait([
      for (final st in const ['ACTIVE', 'CONDITIONAL']) _api.get('/vendors', query: {'status': st, 'page_size': 200}),
    ]).then((rs) {
      final byId = <String, Map<String, dynamic>>{};
      for (final r in rs) {
        for (final e in ((r as Map)['items'] as List)) {
          final v = (e as Map).cast<String, dynamic>();
          byId.putIfAbsent(v['id'] as String, () => v);
        }
      }
      if (mounted) setState(() => _vendors = byId.values.toList());
    }).catchError((Object e) {
      if (mounted) setState(() => _err = context.errorText(e));
    });
  }

  @override
  void dispose() {
    _q.dispose();
    _qty.dispose();
    _price.dispose();
    _vat.dispose();
    super.dispose();
  }

  Future<void> _search() async {
    try {
      final r = await _api.get('/prs', query: {'page_size': 20, 'active': 'true', if (_q.text.trim().isNotEmpty) 'q': _q.text.trim()}) as Map;
      if (mounted) setState(() => _prs = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _err = context.errorText(e));
    }
  }

  Future<void> _pick(Map<String, dynamic> p) async {
    try {
      final d = await _api.get('/prs/${p['id']}') as Map;
      final lines = ((d['lines'] as List?) ?? []).map((e) => (e as Map).cast<String, dynamic>()).toList();
      if (!mounted) return;
      setState(() {
        _pr = p;
        _prLines = lines;
        _lineId = lines.isEmpty ? 'PACKAGE' : lines.first['id'] as String;
        _fillDefaults();
      });
    } catch (e) {
      if (mounted) setState(() => _err = context.errorText(e));
    }
  }

  void _fillDefaults() {
    if (_lineId == 'PACKAGE') {
      _qty.text = '1';
      _price.text = '${_pr?['budget_amount'] ?? ''}';
    } else {
      final l = _prLines.firstWhere((x) => x['id'] == _lineId);
      _qty.text = '${l['qty_available'] ?? l['quantity']}';
      _price.text = '${l['est_unit_price'] ?? ''}';
    }
  }

  void _ok() {
    final qty = _qty.text.trim();
    final price = _price.text.trim();
    if (_pr == null || _vendorId == null || double.tryParse(qty) == null || double.tryParse(price) == null) {
      setState(() => _err = context.tr('common.invalid'));
      return;
    }
    final isPackage = _lineId == 'PACKAGE';
    final line = isPackage ? null : _prLines.firstWhere((x) => x['id'] == _lineId);
    Navigator.of(context).pop(_EditorLine(
      prLineId: isPackage ? null : _lineId,
      prId: isPackage ? _pr!['id'] as String : null,
      label: isPackage ? '${_pr!['code']} · ${context.tr('ttms.package_line')}' : '${_pr!['code']} · ${line!['item_name']}',
      vendorId: _vendorId!,
      quantity: qty,
      unitPrice: price,
      vat: _vat.text.trim().isEmpty ? '0' : _vat.text.trim(),
    ));
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.tr('ttms.add_line')),
      content: SizedBox(
        width: 560,
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TextField(controller: _q, decoration: InputDecoration(labelText: context.tr('ttms.find_pr'), suffixIcon: IconButton(icon: const Icon(Icons.search), onPressed: _search)), onSubmitted: (_) => _search()),
              const SizedBox(height: 8),
              if (_pr == null)
                for (final p in _prs.take(8))
                  ListTile(dense: true, contentPadding: EdgeInsets.zero, key: Key('pick-pr-${p['code']}'), title: Text('${p['code']} · ${p['title']}', maxLines: 1, overflow: TextOverflow.ellipsis), subtitle: Text('${p['package_type'] ?? ''}'), onTap: () => _pick(p)),
              if (_pr != null) ...[
                Row(children: [
                  Expanded(child: Text('${_pr!['code']} · ${_pr!['title']}', style: const TextStyle(fontWeight: FontWeight.w600))),
                  TextButton(onPressed: () => setState(() => _pr = null), child: Text(context.tr('common.back'))),
                ]),
                DropdownButtonFormField<String>(
                  key: const Key('ttms-line-pick'),
                  initialValue: _lineId,
                  isExpanded: true,
                  decoration: InputDecoration(labelText: context.tr('ttms.what')),
                  items: [
                    DropdownMenuItem(value: 'PACKAGE', child: Text(context.tr('ttms.package_line'))),
                    for (final l in _prLines) DropdownMenuItem(value: l['id'] as String, child: Text('${l['line_no']}. ${l['item_name']} (${l['qty_available'] ?? l['quantity']} ${l['uom']})', overflow: TextOverflow.ellipsis)),
                  ],
                  onChanged: (v) => setState(() {
                    _lineId = v ?? 'PACKAGE';
                    _fillDefaults();
                  }),
                ),
                const SizedBox(height: 8),
                DropdownButtonFormField<String>(
                  key: const Key('ttms-vendor'),
                  initialValue: _vendorId,
                  isExpanded: true,
                  decoration: InputDecoration(labelText: '${context.tr('ttms.col.vendor')} *'),
                  items: [for (final v in _vendors) DropdownMenuItem(value: v['id'] as String, child: Text('${v['code']} · ${v['name']}', overflow: TextOverflow.ellipsis))],
                  onChanged: (v) => setState(() => _vendorId = v),
                ),
                Row(children: [
                  Expanded(child: TextField(key: const Key('ttms-qty'), controller: _qty, decoration: InputDecoration(labelText: context.tr('ttms.col.qty')))),
                  const SizedBox(width: 8),
                  Expanded(flex: 2, child: TextField(key: const Key('ttms-price'), controller: _price, decoration: InputDecoration(labelText: _lineId == 'PACKAGE' ? context.tr('ttms.package_value') : context.tr('ttms.col.price')))),
                  const SizedBox(width: 8),
                  Expanded(child: TextField(controller: _vat, decoration: const InputDecoration(labelText: 'VAT %'))),
                ]),
              ],
              if (_err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_err!, style: const TextStyle(color: Colors.redAccent))),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.cancel'))),
        FilledButton(key: const Key('ttms-line-ok'), onPressed: _ok, child: Text(context.tr('common.ok'))),
      ],
    );
  }
}
