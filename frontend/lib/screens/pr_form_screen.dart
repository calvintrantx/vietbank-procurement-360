import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';

/// Form tạo/cập nhật PR: dropdown, autocomplete người dùng, date picker, validation phía client (server vẫn kiểm tra lại).
class PrFormScreen extends StatefulWidget {
  const PrFormScreen({super.key, this.id});
  final String? id;

  @override
  State<PrFormScreen> createState() => _PrFormScreenState();
}

class _PrFormScreenState extends State<PrFormScreen> {
  final _form = GlobalKey<FormState>();
  final _title = TextEditingController();
  final _desc = TextEditingController();
  final _budget = TextEditingController();
  final _delayReason = TextEditingController();
  String _type = 'it';
  String _expense = 'OPEX';
  String _priority = 'normal';
  String _currency = 'VND';
  String? _packageType, _categoryId, _departmentId, _projectId, _picId, _backupId, _delayResp;
  DateTime? _deadline, _received;
  int _progress = 0;
  bool _confidential = false;
  Map<String, dynamic>? _orig;
  List<Map<String, dynamic>> _users = [];
  bool _loading = true, _saving = false;
  Object? _error;

  bool get _isEdit => widget.id != null;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    for (final c in [_title, _desc, _budget, _delayReason]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _load() async {
    final state = context.read<AppState>();
    try {
      if (state.user!.can('user.read')) {
        final u = await state.api.get('/users') as Map;
        _users = (u['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      }
      if (_isEdit) {
        final p = (await state.api.get('/prs/${widget.id}') as Map).cast<String, dynamic>();
        _orig = p;
        _title.text = p['title'] as String;
        _desc.text = (p['description'] ?? '') as String;
        _budget.text = (p['budget_amount'] ?? '') as String;
        _delayReason.text = (p['delay_reason'] ?? '') as String;
        _type = p['pr_type'] as String;
        _expense = p['expense_type'] as String;
        _priority = p['priority'] as String;
        _currency = p['currency'] as String;
        _categoryId = p['category_id'] as String?;
        _packageType = p['package_type'] as String?;
        _departmentId = p['department_id'] as String?;
        _projectId = p['project_id'] as String?;
        _picId = p['pic_id'] as String?;
        _backupId = p['backup_pic_id'] as String?;
        _delayResp = p['delay_responsibility'] as String?;
        _deadline = p['deadline'] == null ? null : DateTime.parse(p['deadline'] as String);
        _received = p['received_date'] == null ? null : DateTime.parse(p['received_date'] as String);
        _progress = p['progress'] as int;
        _confidential = p['is_confidential'] == true;
      } else {
        _departmentId = state.user!.json['departmentId'] as String?;
        if (state.user!.roles.contains('PURCHASER')) _picId = state.user!.id;
      }
      setState(() => _loading = false);
    } catch (e) {
      setState(() => _error = e);
    }
  }

  Map<String, dynamic> _payload() {
    final body = <String, dynamic>{
      'title': _title.text.trim(),
      'description': _desc.text.trim().isEmpty ? null : _desc.text.trim(),
      'pr_type': _type,
      'expense_type': _expense,
      'priority': _priority,
      'category_id': _categoryId,
      'package_type': _packageType,
      'project_id': _projectId,
      'deadline': _deadline == null ? null : isoDate(_deadline!),
      'received_date': _received == null ? null : isoDate(_received!),
      'is_confidential': _confidential,
      'pic_id': _picId,
      'backup_pic_id': _backupId,
    };
    if (_departmentId != null) body['department_id'] = _departmentId;
    final masked = _orig != null && (_orig!['masked_fields'] as List).contains('budget_amount');
    if (!masked) {
      body['budget_amount'] = _budget.text.trim().isEmpty ? '0' : _budget.text.trim().replaceAll(',', '');
      body['currency'] = _currency;
    }
    if (_isEdit) {
      body['progress'] = _progress;
      body['delay_reason'] = _delayReason.text.trim().isEmpty ? null : _delayReason.text.trim();
      body['delay_responsibility'] = _delayResp;
      body['version'] = _orig!['version'];
      // Chỉ gửi trường thực sự thay đổi để tránh vướng quyền ở trường không sửa
      body.removeWhere((k, v) => k != 'version' && _orig!.containsKey(k) && _same(_orig![k], v));
    }
    return body;
  }

  bool _same(dynamic a, dynamic b) {
    if (a == null && b == null) return true;
    if (a is String && b is String && num.tryParse(a) != null && num.tryParse(b) != null) return num.parse(a) == num.parse(b);
    return a == b;
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    final api = context.read<AppState>().api;
    final body = _payload();
    if (_isEdit && body.containsKey('deadline') && _orig!['deadline'] != null) {
      final reason = await askComment(context, title: context.tr('pr.deadline_reason'), required: true, label: context.tr('common.reason'));
      if (reason == null) return;
      body['deadline_change_reason'] = reason;
    }
    setState(() => _saving = true);
    try {
      final res = _isEdit ? await api.patch('/prs/${widget.id}', body) : await api.post('/prs', body);
      if (!mounted) return;
      showSnack(context, context.tr('common.saved'));
      context.go('/prs/${(res as Map)['id']}');
    } on ApiException catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return LoadingOrError(error: _error, onRetry: _load);
    final state = context.watch<AppState>();
    final masked = _orig != null && (_orig!['masked_fields'] as List).contains('budget_amount');
    final financialLocked =
        _orig != null && ['APPROVAL', 'CONTRACTING', 'DELIVERY', 'ACCEPTANCE', 'PAYMENT', 'CLOSED', 'CANCELLED'].contains(_orig!['status']);
    final canAssign = _orig == null ? state.user!.can('pr.assign') : _orig!['can_assign'] == true;
    final enums = (state.master?['enums'] as Map?) ?? const {};

    Widget dd<T>(String label, T? value, List<DropdownMenuItem<T>> items, void Function(T?)? onChanged, {bool required = false}) =>
        SizedBox(
          width: 300,
          child: DropdownButtonFormField<T>(
            initialValue: value,
            isExpanded: true,
            decoration: InputDecoration(labelText: label + (required ? ' *' : '')),
            items: items,
            onChanged: onChanged,
            validator: required ? (v) => v == null ? context.tr('common.required') : null : null,
          ),
        );

    Widget userPicker(String label, String? value, void Function(String?) onChanged, {bool enabled = true}) => SizedBox(
      width: 300,
      child: DropdownButtonFormField<String?>(
        initialValue: _users.any((u) => u['id'] == value) ? value : null,
        isExpanded: true,
        decoration: InputDecoration(labelText: label),
        items: [
          const DropdownMenuItem<String?>(value: null, child: Text('—')),
          for (final u in _users)
            DropdownMenuItem<String?>(
              value: u['id'] as String,
              child: Text('${u['full_name']} (${u['username']})', overflow: TextOverflow.ellipsis),
            ),
        ],
        onChanged: enabled ? onChanged : null,
      ),
    );

    Widget datePicker(String label, DateTime? value, void Function(DateTime?) onChanged, {bool required = false}) => SizedBox(
      width: 300,
      child: FormField<DateTime>(
        initialValue: value,
        validator: required ? (_) => value == null ? context.tr('common.required') : null : null,
        builder: (f) => InkWell(
          onTap: () async {
            final picked = await showDatePicker(
              context: context,
              initialDate: value ?? DateTime.now(),
              firstDate: DateTime(2020),
              lastDate: DateTime(2035),
            );
            if (picked != null) onChanged(picked);
          },
          child: InputDecorator(
            decoration: InputDecoration(
              labelText: label + (required ? ' *' : ''),
              errorText: f.errorText,
              suffixIcon: const Icon(Icons.calendar_today, size: 18),
            ),
            child: Text(value == null ? '—' : formatDate(isoDate(value))),
          ),
        ),
      ),
    );

    return Form(
      key: _form,
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Row(
            children: [
              IconButton(onPressed: () => context.go(_isEdit ? '/prs/${widget.id}' : '/prs'), icon: const Icon(Icons.arrow_back)),
              Text(
                _isEdit ? '${context.tr('pr.edit')} · ${_orig!['code']}' : context.tr('pr.new'),
                style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
              ),
            ],
          ),
          const SizedBox(height: 16),
          SectionCard(
            title: context.tr('nav.prs'),
            child: Wrap(
              spacing: 16,
              runSpacing: 16,
              children: [
                SizedBox(
                  width: 616,
                  child: TextFormField(
                    controller: _title,
                    maxLength: 300,
                    decoration: InputDecoration(labelText: '${context.tr('pr.title')} *'),
                    validator: (v) => (v == null || v.trim().length < 3) ? context.tr('common.required') : null,
                  ),
                ),
                dd<String>(
                  context.tr('pr.type'),
                  _type,
                  [
                    for (final t in (enums['pr_types'] as List? ?? const ['goods', 'services', 'it', 'construction', 'other']))
                      DropdownMenuItem(value: t as String, child: Text(context.label(t))),
                  ],
                  (v) => setState(() => _type = v!),
                  required: true,
                ),
                dd<String>(
                  context.tr('pr.expense'),
                  _expense,
                  const [DropdownMenuItem(value: 'CAPEX', child: Text('CAPEX')), DropdownMenuItem(value: 'OPEX', child: Text('OPEX'))],
                  (v) => setState(() => _expense = v!),
                  required: true,
                ),
                dd<String>(
                  context.tr('pr.priority'),
                  _priority,
                  [
                    for (final p in const ['low', 'normal', 'high', 'critical']) DropdownMenuItem(value: p, child: Text(context.label(p))),
                  ],
                  (v) => setState(() => _priority = v!),
                  required: true,
                ),
                dd<String>(context.tr('pr.category'), _categoryId, [
                  for (final c in state.masterList('categories'))
                    DropdownMenuItem(value: c['id'] as String, child: Text(state.localName(c))),
                ], (v) => setState(() => _categoryId = v)),
                dd<String?>(context.tr('pr.package_type'), _packageType, [
                  DropdownMenuItem<String?>(value: null, child: Text(context.tr('pr.package_none'))),
                  for (final c in state.masterList('package_types'))
                    DropdownMenuItem<String?>(value: c['code'] as String, child: Text(state.localName(c), overflow: TextOverflow.ellipsis)),
                ], (v) => setState(() => _packageType = v)),
                dd<String>(
                  context.tr('pr.department'),
                  _departmentId,
                  [
                    for (final d in state.masterList('departments'))
                      DropdownMenuItem(
                        value: d['id'] as String,
                        child: Text(state.localName(d), overflow: TextOverflow.ellipsis),
                      ),
                  ],
                  (v) => setState(() => _departmentId = v),
                  required: true,
                ),
                dd<String?>(context.tr('pr.project'), _projectId, [
                  const DropdownMenuItem<String?>(value: null, child: Text('—')),
                  for (final p in state.masterList('projects'))
                    DropdownMenuItem<String?>(
                      value: p['id'] as String,
                      child: Text('${p['code']} · ${p['name']}', overflow: TextOverflow.ellipsis),
                    ),
                ], (v) => setState(() => _projectId = v)),
                if (!masked) ...[
                  SizedBox(
                    width: 300,
                    child: TextFormField(
                      controller: _budget,
                      enabled: !financialLocked,
                      keyboardType: const TextInputType.numberWithOptions(decimal: true),
                      decoration: InputDecoration(
                        labelText: context.tr('pr.budget'),
                        helperText: financialLocked ? context.tr('pr.budget_locked') : null,
                      ),
                      validator: (v) {
                        final s = (v ?? '').trim().replaceAll(',', '');
                        if (s.isEmpty) return null;
                        return RegExp(r'^\d{1,18}(\.\d{1,2})?$').hasMatch(s) ? null : context.tr('common.required');
                      },
                    ),
                  ),
                  dd<String>(context.tr('pr.currency'), _currency, [
                    for (final c in state.masterList('currencies'))
                      DropdownMenuItem(value: c['code'] as String, child: Text('${c['code']} · ${c['name']}')),
                  ], financialLocked ? null : (v) => setState(() => _currency = v!)),
                ],
                datePicker(context.tr('pr.received'), _received, (d) => setState(() => _received = d)),
                datePicker(context.tr('pr.deadline'), _deadline, (d) => setState(() => _deadline = d)),
                userPicker(context.tr('pr.pic'), _picId, (v) => setState(() => _picId = v), enabled: canAssign),
                userPicker(context.tr('pr.backup_pic'), _backupId, (v) => setState(() => _backupId = v), enabled: canAssign),
                SizedBox(
                  width: 616,
                  child: TextFormField(
                    controller: _desc,
                    maxLines: 3,
                    maxLength: 5000,
                    decoration: InputDecoration(labelText: context.tr('pr.description')),
                  ),
                ),
                SizedBox(
                  width: 300,
                  child: SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    value: _confidential,
                    title: Text(context.tr('pr.confidential')),
                    onChanged: canAssign || !_isEdit ? (v) => setState(() => _confidential = v) : null,
                  ),
                ),
              ],
            ),
          ),
          if (_isEdit) ...[
            const SizedBox(height: 12),
            SectionCard(
              title: context.tr('pr.progress'),
              child: Wrap(
                spacing: 16,
                runSpacing: 16,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  SizedBox(
                    width: 300,
                    child: Row(
                      children: [
                        Expanded(
                          child: Slider(
                            value: _progress.toDouble(),
                            min: 0,
                            max: 100,
                            divisions: 20,
                            label: '$_progress%',
                            onChanged: (v) => setState(() => _progress = v.round()),
                          ),
                        ),
                        Text('$_progress%'),
                      ],
                    ),
                  ),
                  dd<String?>(context.tr('pr.delay_resp'), _delayResp, [
                    const DropdownMenuItem<String?>(value: null, child: Text('—')),
                    for (final r in const ['procurement', 'requestor', 'bda', 'it', 'finance', 'approval', 'vendor', 'other'])
                      DropdownMenuItem<String?>(value: r, child: Text(context.label(r))),
                  ], (v) => setState(() => _delayResp = v)),
                  SizedBox(
                    width: 616,
                    child: TextFormField(
                      controller: _delayReason,
                      maxLines: 2,
                      maxLength: 2000,
                      decoration: InputDecoration(labelText: context.tr('pr.delay_reason')),
                    ),
                  ),
                ],
              ),
            ),
          ],
          const SizedBox(height: 16),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              TextButton(onPressed: () => context.go(_isEdit ? '/prs/${widget.id}' : '/prs'), child: Text(context.tr('common.cancel'))),
              const SizedBox(width: 8),
              FilledButton.icon(
                onPressed: _saving ? null : _save,
                icon: _saving
                    ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                    : const Icon(Icons.save_outlined),
                label: Text(context.tr('common.save')),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
