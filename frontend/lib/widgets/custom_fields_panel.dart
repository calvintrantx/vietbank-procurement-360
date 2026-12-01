import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import 'common.dart';
import 'form_layout.dart';

/// Form động: hiển thị và nhập Custom Field (cấu hình trong Administration Studio) cho một bản ghi PR / Task.
/// - Danh sách trường và quyền xem / sửa từng trường do server trả (đã lọc theo quyền người dùng).
/// - Trường tính toán (CALCULATED / FORMULA) chỉ hiển thị, server tự tính lại khi lưu.
/// - Lưu kèm `version` (khoá lạc quan); server kiểm tra phạm vi bản ghi, bắt buộc / điều kiện, định dạng.
/// Không có bộ trường hiệu lực (hoặc không xem được bản ghi) thì panel không hiển thị gì.
class CustomFieldsPanel extends StatefulWidget {
  const CustomFieldsPanel({super.key, required this.entity, required this.entityId});
  final String entity;
  final String entityId;

  @override
  State<CustomFieldsPanel> createState() => _CustomFieldsPanelState();
}

const _computed = {'CALCULATED', 'FORMULA'};
const _formTypes = {'TEXT', 'LONG_TEXT', 'NUMBER', 'CURRENCY', 'PERCENTAGE', 'DATE', 'DATETIME', 'DROPDOWN', 'RADIO', 'MULTI_SELECT', 'CHECKBOX'};

class _CustomFieldsPanelState extends State<CustomFieldsPanel> {
  Map<String, dynamic>? _data;
  bool _failed = false;

  ApiClient get _api => context.read<AppState>().api;
  String get _path => '/config/custom-data/${widget.entity}/${widget.entityId}';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await _api.get(_path) as Map;
      if (mounted) setState(() { _data = r.cast<String, dynamic>(); _failed = false; });
    } catch (_) {
      // Panel phụ: lỗi tải (vd. chưa có quyền, chưa cấu hình) không chặn màn hình chi tiết.
      if (mounted) setState(() => _failed = true);
    }
  }

  List<Map<String, dynamic>> get _fields =>
      ((_data?['fields'] as List?) ?? []).map((e) => (e as Map).cast<String, dynamic>()).where((f) => f['deprecated'] != true).toList()
        ..sort((a, b) => ((a['order'] as num?) ?? 0).compareTo((b['order'] as num?) ?? 0));

  Future<void> _edit() async {
    final values = ((_data!['data'] as Map?) ?? {}).cast<String, dynamic>();
    final saved = await showDialog<bool>(context: context, builder: (_) => _CustomFieldsDialog(fields: _fields, values: values, onSave: _put, groups: (_data!['groups'] as List?) ?? const []));
    if (saved == true && mounted) {
      showSnack(context, context.tr('cf.saved'));
      await _load();
    }
  }

  /// Gửi thay đổi. Có [error] thì hộp thoại giữ nguyên dữ liệu đã nhập và hiện lỗi;
  /// xung đột phiên bản thì đóng hộp thoại (saved = false) và tải lại dữ liệu mới nhất.
  Future<SaveOutcome> _put(Map<String, dynamic> changes) async {
    try {
      await _api.put(_path, {'data': changes, 'version': _data!['version'] ?? 0});
      return (saved: true, error: null);
    } on ApiException catch (e) {
      if (!mounted) return (saved: false, error: null);
      if (e.code == 'VERSION_CONFLICT') {
        showSnack(context, context.tr('cf.conflict'), error: true);
        await _load();
        return (saved: false, error: null);
      }
      final details = e.details is List ? (e.details as List).whereType<Map>().map((d) => '${_labelOf(d['field'])}: ${d['message']}').join('\n') : '';
      return (saved: false, error: details.isEmpty ? context.errorText(e) : '${context.errorText(e)}\n$details');
    } catch (e) {
      return (saved: false, error: mounted ? context.errorText(e) : '$e');
    }
  }

  String _labelOf(Object? key) {
    final k = '$key'.split('[').first;
    final f = _fields.where((x) => x['key'] == k).firstOrNull;
    return f == null ? '$key' : fieldLabel(context, f);
  }

  @override
  Widget build(BuildContext context) {
    if (_failed || _data == null) return const SizedBox.shrink();
    final fields = _fields;
    if (fields.isEmpty) return const SizedBox.shrink();
    final values = ((_data!['data'] as Map?) ?? {}).cast<String, dynamic>();
    final canEdit = fields.any((f) => f['editable'] == true && !_computed.contains(f['type']) && _formTypes.contains(f['type']));
    // Trường có điều kiện hiển thị mà đang trống: server không lưu giá trị khi điều kiện sai, nên ẩn khỏi phần xem.
    final shown = fields.where((f) => values[f['key']] != null || f['visible_if'] == null).toList();
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: SectionCard(
        title: context.tr('cf.title'),
        trailing: canEdit ? TextButton.icon(key: const Key('cf-edit'), onPressed: _edit, icon: const Icon(Icons.edit_outlined, size: 18), label: Text(context.tr('common.edit'))) : null,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          FieldSections(
            sections: groupFields(context, (_data!['groups'] as List?) ?? const [], shown),
            allowCollapse: true,
            itemBuilder: (f) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(fieldLabel(context, f), style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Theme.of(context).colorScheme.onSurfaceVariant)),
              const SizedBox(height: 2),
              Text(displayValue(context, f, values[f['key']]), key: Key('cf-value-${f['key']}')),
            ]),
          ),
        ]),
      ),
    );
  }
}

String fieldLabel(BuildContext context, Map<String, dynamic> f) {
  final en = context.read<AppState>().locale.languageCode == 'en';
  return '${(en ? f['label_en'] : null) ?? f['label_vi'] ?? f['key']}';
}

String _optionLabel(BuildContext context, Map<String, dynamic> f, Object? value) {
  final en = context.read<AppState>().locale.languageCode == 'en';
  for (final o in (f['options'] as List?) ?? const []) {
    if (o is Map && o['value'] == value) return '${(en ? o['label_en'] : null) ?? o['label_vi'] ?? value}';
  }
  return '$value';
}

/// Số có phân tách hàng nghìn theo ngôn ngữ; giữ nguyên chuỗi nếu không phải số.
String _num(Object v, String lang) {
  final n = num.tryParse('$v');
  return n == null ? '$v' : NumberFormat.decimalPattern(lang == 'vi' ? 'vi_VN' : 'en_US').format(n);
}

/// Giá trị hiển thị theo loại trường.
String displayValue(BuildContext context, Map<String, dynamic> f, Object? v) {
  if (v == null || (v is String && v.isEmpty) || (v is List && v.isEmpty)) return '—';
  final lang = context.read<AppState>().locale.languageCode;
  switch (f['type']) {
    case 'CURRENCY':
      return formatMoney('$v', 'VND', lang);
    case 'PERCENTAGE':
      return '${_num(v, lang)}%';
    case 'NUMBER':
    case 'CALCULATED':
    case 'FORMULA':
      return _num(v, lang);
    case 'DATE':
      return formatDate('$v');
    case 'DATETIME':
      return formatDateTime('$v');
    case 'CHECKBOX':
      return v == true ? context.tr('cf.yes') : context.tr('cf.no');
    case 'DROPDOWN':
    case 'RADIO':
      return _optionLabel(context, f, v);
    case 'MULTI_SELECT':
      return (v as List).map((x) => _optionLabel(context, f, x)).join(', ');
    case 'ATTACHMENT':
      return context.tr('cf.files', {'n': (v as List).length});
    case 'DYNAMIC_TABLE':
      return context.tr('cf.rows', {'n': (v as List).length});
    default:
      return '$v';
  }
}

typedef SaveOutcome = ({bool saved, String? error});

/// Hộp thoại nhập Custom Field. Chỉ gửi các trường sửa được và có thay đổi.
class _CustomFieldsDialog extends StatefulWidget {
  const _CustomFieldsDialog({required this.fields, required this.values, required this.onSave, this.groups = const []});
  final List<Map<String, dynamic>> fields;
  final List groups;
  final Map<String, dynamic> values;
  final Future<SaveOutcome> Function(Map<String, dynamic> changes) onSave;

  @override
  State<_CustomFieldsDialog> createState() => _CustomFieldsDialogState();
}

class _CustomFieldsDialogState extends State<_CustomFieldsDialog> {
  final _form = GlobalKey<FormState>();
  bool _busy = false;
  String? _error;
  late final Map<String, Object?> _v = {...widget.values};
  late final Map<String, TextEditingController> _ctl = {
    for (final f in widget.fields)
      if (const {'TEXT', 'LONG_TEXT', 'NUMBER', 'CURRENCY', 'PERCENTAGE'}.contains(f['type'])) '${f['key']}': TextEditingController(text: widget.values[f['key']]?.toString() ?? ''),
  };

  static final _num = RegExp(r'^-?\d{1,18}(\.\d{1,6})?$');

  @override
  void dispose() {
    for (final c in _ctl.values) {
      c.dispose();
    }
    super.dispose();
  }

  bool _editable(Map<String, dynamic> f) => f['editable'] == true && f['read_only'] != true && !_computed.contains(f['type']) && _formTypes.contains(f['type']);

  Widget _input(Map<String, dynamic> f) {
    final key = '${f['key']}';
    final label = '${fieldLabel(context, f)}${f['required'] == true ? ' *' : ''}${f['visible_if'] != null ? ' (${context.tr('cf.conditional')})' : ''}';
    final help = context.read<AppState>().locale.languageCode == 'en' ? (f['help_en'] ?? f['help_vi']) : f['help_vi'];
    if (!_editable(f)) {
      return InputDecorator(
        decoration: InputDecoration(labelText: label, helperText: _computed.contains(f['type']) ? context.tr('cf.computed') : (_formTypes.contains(f['type']) ? null : context.tr('cf.not_in_form'))),
        child: Text(displayValue(context, f, _v[key])),
      );
    }
    final fieldKey = Key('cf-input-$key');
    switch (f['type']) {
      case 'TEXT':
      case 'LONG_TEXT':
        final max = ((f['validation'] as Map?)?['max_length'] as num?)?.toInt() ?? (f['type'] == 'TEXT' ? 500 : 10000);
        return TextFormField(
          key: fieldKey,
          controller: _ctl[key],
          maxLength: max,
          minLines: f['type'] == 'LONG_TEXT' ? 2 : 1,
          maxLines: f['type'] == 'LONG_TEXT' ? 6 : 1,
          decoration: InputDecoration(labelText: label, helperText: help as String?, counterText: ''),
        );
      case 'NUMBER':
      case 'CURRENCY':
      case 'PERCENTAGE':
        return TextFormField(
          key: fieldKey,
          controller: _ctl[key],
          keyboardType: const TextInputType.numberWithOptions(decimal: true, signed: true),
          decoration: InputDecoration(labelText: label, helperText: help as String?, suffixText: f['type'] == 'CURRENCY' ? 'VND' : (f['type'] == 'PERCENTAGE' ? '%' : null)),
          validator: (s) => (s ?? '').trim().isEmpty || _num.hasMatch(s!.trim().replaceAll(',', '')) ? null : context.tr('common.invalid'),
        );
      case 'DATE':
      case 'DATETIME':
        final cur = _v[key] as String?;
        return InputDecorator(
          decoration: InputDecoration(labelText: label, helperText: help as String?),
          child: Row(children: [
            Expanded(child: Text(cur == null ? '—' : (f['type'] == 'DATE' ? formatDate(cur) : formatDateTime(cur)))),
            IconButton(
              key: fieldKey,
              icon: const Icon(Icons.calendar_today_outlined, size: 18),
              onPressed: () async {
                final now = DateTime.now();
                final d = await showDatePicker(context: context, initialDate: DateTime.tryParse(cur ?? '') ?? now, firstDate: DateTime(now.year - 10), lastDate: DateTime(now.year + 10));
                if (d != null) setState(() => _v[key] = f['type'] == 'DATE' ? isoDate(d) : DateTime(d.year, d.month, d.day).toUtc().toIso8601String());
              },
            ),
            if (cur != null) IconButton(icon: const Icon(Icons.clear, size: 18), onPressed: () => setState(() => _v[key] = null)),
          ]),
        );
      case 'CHECKBOX':
        return SwitchListTile(key: fieldKey, contentPadding: EdgeInsets.zero, title: Text(label), value: _v[key] == true, onChanged: (b) => setState(() => _v[key] = b));
      case 'DROPDOWN':
      case 'RADIO':
        final opts = [for (final o in (f['options'] as List?) ?? const []) if (o is Map && o['active'] != false) o];
        return DropdownButtonFormField<String>(
          key: fieldKey,
          initialValue: opts.any((o) => o['value'] == _v[key]) ? _v[key] as String : null,
          isExpanded: true,
          decoration: InputDecoration(labelText: label, helperText: help as String?),
          items: [for (final o in opts) DropdownMenuItem(value: '${o['value']}', child: Text(_optionLabel(context, f, o['value'])))],
          onChanged: (s) => setState(() => _v[key] = s),
        );
      case 'MULTI_SELECT':
        final sel = ((_v[key] as List?) ?? const []).map((e) => '$e').toSet();
        final opts = [for (final o in (f['options'] as List?) ?? const []) if (o is Map && o['active'] != false) o];
        return InputDecorator(
          decoration: InputDecoration(labelText: label, helperText: help as String?),
          child: Wrap(spacing: 6, runSpacing: 6, children: [
            for (final o in opts)
              FilterChip(
                key: Key('cf-opt-$key-${o['value']}'),
                label: Text(_optionLabel(context, f, o['value'])),
                selected: sel.contains(o['value']),
                onSelected: (b) => setState(() {
                  final next = {...sel};
                  b ? next.add('${o['value']}') : next.remove('${o['value']}');
                  _v[key] = [for (final x in opts) if (next.contains(x['value'])) '${x['value']}'];
                }),
              ),
          ]),
        );
    }
    return const SizedBox.shrink();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    final out = <String, dynamic>{};
    for (final f in widget.fields.where(_editable)) {
      final key = '${f['key']}';
      Object? v = _v[key];
      if (_ctl.containsKey(key)) {
        final s = _ctl[key]!.text.trim();
        v = s.isEmpty ? null : (const {'NUMBER', 'CURRENCY', 'PERCENTAGE'}.contains(f['type']) ? s.replaceAll(',', '') : s);
      }
      if (v is List && v.isEmpty) v = null;
      final before = widget.values[key];
      if ('${v ?? ''}' != '${before ?? ''}') out[key] = v;
    }
    if (out.isEmpty) {
      Navigator.of(context).pop(false);
      return;
    }
    setState(() { _busy = true; _error = null; });
    final r = await widget.onSave(out);
    if (!mounted) return;
    if (r.error == null) {
      Navigator.of(context).pop(r.saved);
    } else {
      setState(() { _busy = false; _error = r.error; });
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.tr('cf.title')),
      content: SizedBox(
        width: 640,
        child: Form(
          key: _form,
          child: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Text(_error!, key: const Key('cf-error'), style: TextStyle(color: Theme.of(context).colorScheme.error)),
                ),
              FieldSections(sections: groupFields(context, widget.groups, widget.fields), itemBuilder: _input),
            ]),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.cancel'))),
        FilledButton(key: const Key('cf-save'), onPressed: _busy ? null : _submit, child: Text(context.tr('common.save'))),
      ],
    );
  }
}
