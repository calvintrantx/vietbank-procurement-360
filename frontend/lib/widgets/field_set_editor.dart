import 'package:material_ui/material_ui.dart';

import '../core/i18n.dart';

/// Trình soạn bộ Custom Field dạng bảng (thay cho sửa JSON) dùng trong Administration Studio.
/// Chỉnh các thuộc tính thường dùng: mã, nhãn, loại, bắt buộc, lựa chọn, công thức, điều kiện hiển thị, nhóm, độ rộng,
/// thứ tự (kéo-thả hoặc nút lên / xuống).
/// Thuộc tính nâng cao khác của trường (validation, quyền xem / sửa, cột bảng động...) được giữ nguyên.
/// Kiểm tra đầy đủ (trùng mã, vòng công thức, biểu thức an toàn) vẫn do server thực hiện khi lưu / Kiểm tra.
const fieldTypes = [
  'TEXT', 'LONG_TEXT', 'NUMBER', 'CURRENCY', 'PERCENTAGE', 'DATE', 'DATETIME', 'DROPDOWN', 'MULTI_SELECT', 'CHECKBOX', 'RADIO',
  'ATTACHMENT', 'LOOKUP', 'CALCULATED', 'FORMULA', 'DYNAMIC_TABLE',
];
const _optionTypes = {'DROPDOWN', 'MULTI_SELECT', 'RADIO'};
const _formulaTypes = {'CALCULATED', 'FORMULA'};
final _keyRe = RegExp(r'^[a-z][a-z0-9_]{1,49}$');
const fieldWidths = ['full', 'half'];

/// Mở trình soạn; trả về payload mới ({entity, fields}) hoặc null khi huỷ.
Future<Map<String, dynamic>?> editFieldSet(BuildContext context, Map<String, dynamic> payload) =>
    showDialog<Map<String, dynamic>>(context: context, builder: (_) => FieldSetEditor(payload: payload));

class FieldSetEditor extends StatefulWidget {
  const FieldSetEditor({super.key, required this.payload});
  final Map<String, dynamic> payload;

  @override
  State<FieldSetEditor> createState() => _FieldSetEditorState();
}

/// Một dòng đang soạn: giữ bản gốc để không làm mất thuộc tính nâng cao.
class _Row {
  _Row(this.original)
      : key = TextEditingController(text: '${original['key'] ?? ''}'),
        labelVi = TextEditingController(text: '${original['label_vi'] ?? ''}'),
        labelEn = TextEditingController(text: '${original['label_en'] ?? ''}'),
        options = TextEditingController(text: _optionsToText(original['options'])),
        formula = TextEditingController(text: '${original['formula'] ?? ''}'),
        visibleIf = TextEditingController(text: '${original['visible_if'] ?? ''}'),
        type = fieldTypes.contains(original['type']) ? original['type'] as String : 'TEXT',
        required = original['required'] == true,
        group = original['group'] is String && (original['group'] as String).isNotEmpty ? original['group'] as String : null,
        width = original['width'] == 'half' ? 'half' : 'full';

  final Map<String, dynamic> original;
  final TextEditingController key, labelVi, labelEn, options, formula, visibleIf;
  String type;
  bool required;
  String? group;
  String width;

  void dispose() {
    for (final c in [key, labelVi, labelEn, options, formula, visibleIf]) {
      c.dispose();
    }
  }

  static String _optionsToText(Object? opts) => [
    for (final o in (opts as List?) ?? const [])
      if (o is Map) o['label_vi'] != null && o['label_vi'] != o['value'] ? '${o['value']}=${o['label_vi']}' : '${o['value']}',
  ].join('\n');

  /// "GIA_TRI=Nhãn" mỗi dòng; giữ label_en / active của lựa chọn cũ cùng giá trị.
  List<Map<String, dynamic>> parsedOptions() {
    final old = {for (final o in (original['options'] as List?) ?? const []) if (o is Map) '${o['value']}': o.cast<String, dynamic>()};
    return [
      for (final line in options.text.split('\n').map((l) => l.trim()).where((l) => l.isNotEmpty))
        () {
          final i = line.indexOf('=');
          final value = (i < 0 ? line : line.substring(0, i)).trim();
          final label = (i < 0 ? line : line.substring(i + 1)).trim();
          return {...?old[value], 'value': value, 'label_vi': label.isEmpty ? value : label};
        }(),
    ];
  }

  Map<String, dynamic> toJson(int order, Set<String> groupKeys) {
    final out = <String, dynamic>{...original, 'key': key.text.trim(), 'label_vi': labelVi.text.trim(), 'type': type, 'order': order};
    group != null && groupKeys.contains(group) ? out['group'] = group : out.remove('group');
    width == 'half' ? out['width'] = 'half' : out.remove('width');
    final en = labelEn.text.trim();
    en.isEmpty ? out.remove('label_en') : out['label_en'] = en;
    required ? out['required'] = true : out.remove('required');
    if (_optionTypes.contains(type)) {
      out['options'] = parsedOptions();
    } else {
      out.remove('options');
    }
    final fx = formula.text.trim();
    _formulaTypes.contains(type) && fx.isNotEmpty ? out['formula'] = fx : out.remove('formula');
    final vis = visibleIf.text.trim();
    vis.isEmpty ? out.remove('visible_if') : out['visible_if'] = vis;
    return out;
  }
}

class _FieldSetEditorState extends State<FieldSetEditor> {
  final _form = GlobalKey<FormState>();
  late final List<_Row> _rows = [
    for (final f in (widget.payload['fields'] as List?) ?? const []) if (f is Map) _Row(f.cast<String, dynamic>()),
  ];

  /// Nhóm đã khai báo (giữ label_en / collapsed khi sửa). Bộ trường cũ chưa khai báo groups: lấy từ `group` của các trường.
  late final Map<String, Map<String, dynamic>> _oldGroups = {
    for (final g in (widget.payload['groups'] as List?) ?? const []) if (g is Map && g['key'] is String) g['key'] as String: g.cast<String, dynamic>(),
  };
  late final TextEditingController _groups = TextEditingController(
    text: _oldGroups.isNotEmpty
        ? _oldGroups.values.map((g) => '${g['key']}=${g['label_vi'] ?? g['key']}').join('\n')
        : {for (final r in _rows) if (r.group != null && _keyRe.hasMatch(r.group!)) r.group!}.map((k) => '$k=$k').join('\n'),
  );

  /// "ma_nhom=Nhãn nhóm" mỗi dòng.
  List<Map<String, dynamic>> _parsedGroups() => [
    for (final line in _groups.text.split('\n').map((l) => l.trim()).where((l) => l.isNotEmpty))
      () {
        final i = line.indexOf('=');
        final key = (i < 0 ? line : line.substring(0, i)).trim();
        final label = (i < 0 ? line : line.substring(i + 1)).trim();
        return {...?_oldGroups[key], 'key': key, 'label_vi': label.isEmpty ? key : label};
      }(),
  ];

  String? _groupsError(String? _) {
    final keys = _parsedGroups().map((g) => g['key'] as String).toList();
    if (keys.any((k) => !_keyRe.hasMatch(k))) return context.tr('fse.groups_invalid');
    if (keys.toSet().length != keys.length) return context.tr('fse.groups_dup');
    return null;
  }

  @override
  void dispose() {
    for (final r in _rows) {
      r.dispose();
    }
    _groups.dispose();
    super.dispose();
  }

  void _reorder(int from, int to) {
    if (from == to) return;
    setState(() => _rows.insert(to, _rows.removeAt(from)));
  }

  void _add() => setState(() => _rows.add(_Row({'key': '', 'label_vi': '', 'type': 'TEXT'})));

  void _move(int i, int d) {
    final j = i + d;
    if (j < 0 || j >= _rows.length) return;
    setState(() {
      final r = _rows.removeAt(i);
      _rows.insert(j, r);
    });
  }

  void _remove(int i) {
    final r = _rows.removeAt(i);
    setState(() {});
    // Giải phóng controller sau khi khung hình mới đã gỡ ô nhập khỏi cây widget.
    WidgetsBinding.instance.addPostFrameCallback((_) => r.dispose());
  }

  void _save() {
    if (!_form.currentState!.validate()) return;
    final groups = _parsedGroups();
    final keys = {for (final g in groups) g['key'] as String};
    final out = <String, dynamic>{
      ...widget.payload,
      'fields': [for (var i = 0; i < _rows.length; i++) _rows[i].toJson((i + 1) * 10, keys)],
    };
    groups.isEmpty ? out.remove('groups') : out['groups'] = groups;
    Navigator.of(context).pop(out);
  }

  Widget _rowCard(int i, List<Map<String, dynamic>> groups) {
    final r = _rows[i];
    final groupKeys = {for (final g in groups) g['key'] as String};
    return Card(
      key: ObjectKey(r),
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            ReorderableDragStartListener(
              index: i,
              child: Tooltip(message: context.tr('fse.drag'), child: Icon(Icons.drag_indicator, key: Key('fse-drag-$i'), size: 20)),
            ),
            const SizedBox(width: 4),
            Text('#${i + 1}', style: const TextStyle(fontWeight: FontWeight.w700)),
            const Spacer(),
            IconButton(tooltip: context.tr('fse.up'), icon: const Icon(Icons.arrow_upward, size: 18), onPressed: i == 0 ? null : () => _move(i, -1)),
            IconButton(tooltip: context.tr('fse.down'), icon: const Icon(Icons.arrow_downward, size: 18), onPressed: i == _rows.length - 1 ? null : () => _move(i, 1)),
            IconButton(key: Key('fse-remove-$i'), tooltip: context.tr('fse.remove'), icon: const Icon(Icons.delete_outline, size: 18), onPressed: () => _remove(i)),
          ]),
          Wrap(spacing: 12, runSpacing: 8, children: [
            SizedBox(
              width: 180,
              child: TextFormField(
                key: Key('fse-key-$i'),
                controller: r.key,
                decoration: InputDecoration(labelText: '${context.tr('fse.key')} *', helperText: 'vd. cost_center'),
                validator: (v) {
                  final s = (v ?? '').trim();
                  if (!_keyRe.hasMatch(s)) return context.tr('fse.key_invalid');
                  if (_rows.where((x) => x.key.text.trim() == s).length > 1) return context.tr('fse.key_dup');
                  return null;
                },
              ),
            ),
            SizedBox(
              width: 220,
              child: TextFormField(key: Key('fse-label-$i'), controller: r.labelVi, maxLength: 150, decoration: InputDecoration(labelText: '${context.tr('fse.label_vi')} *', counterText: ''), validator: (v) => (v ?? '').trim().isEmpty ? context.tr('common.required') : null),
            ),
            SizedBox(width: 220, child: TextFormField(controller: r.labelEn, maxLength: 150, decoration: InputDecoration(labelText: context.tr('fse.label_en'), counterText: ''))),
            SizedBox(
              width: 180,
              child: DropdownButtonFormField<String>(
                key: Key('fse-type-$i'),
                initialValue: r.type,
                isExpanded: true,
                decoration: InputDecoration(labelText: context.tr('fse.type')),
                items: [for (final t in fieldTypes) DropdownMenuItem(value: t, child: Text(context.tr('fse.t.$t'), overflow: TextOverflow.ellipsis))],
                onChanged: (t) => setState(() => r.type = t ?? r.type),
              ),
            ),
            SizedBox(
              width: 180,
              child: DropdownButtonFormField<String?>(
                key: Key('fse-group-$i'),
                initialValue: groupKeys.contains(r.group) ? r.group : null,
                isExpanded: true,
                decoration: InputDecoration(labelText: context.tr('fse.group')),
                items: [
                  DropdownMenuItem<String?>(value: null, child: Text(context.tr('fse.no_group'))),
                  for (final g in groups) DropdownMenuItem<String?>(value: g['key'] as String, child: Text('${g['label_vi']}', overflow: TextOverflow.ellipsis)),
                ],
                onChanged: (g) => setState(() => r.group = g),
              ),
            ),
            SizedBox(
              width: 150,
              child: DropdownButtonFormField<String>(
                key: Key('fse-width-$i'),
                initialValue: r.width,
                isExpanded: true,
                decoration: InputDecoration(labelText: context.tr('fse.width')),
                items: [for (final w in fieldWidths) DropdownMenuItem(value: w, child: Text(context.tr('fse.w.$w')))],
                onChanged: (w) => setState(() => r.width = w ?? r.width),
              ),
            ),
            if (!_formulaTypes.contains(r.type))
              SizedBox(width: 160, child: CheckboxListTile(key: Key('fse-required-$i'), contentPadding: EdgeInsets.zero, controlAffinity: ListTileControlAffinity.leading, title: Text(context.tr('fse.required')), value: r.required, onChanged: (b) => setState(() => r.required = b == true))),
          ]),
          if (_optionTypes.contains(r.type))
            TextFormField(
              key: Key('fse-options-$i'),
              controller: r.options,
              minLines: 2,
              maxLines: 6,
              decoration: InputDecoration(labelText: '${context.tr('fse.options')} *', helperText: context.tr('fse.options_help')),
              validator: (v) => (v ?? '').trim().isEmpty ? context.tr('common.required') : null,
            ),
          if (_formulaTypes.contains(r.type))
            TextFormField(
              key: Key('fse-formula-$i'),
              controller: r.formula,
              style: const TextStyle(fontFamily: 'monospace'),
              decoration: InputDecoration(labelText: '${context.tr('fse.formula')} *', helperText: context.tr('fse.formula_help')),
              validator: (v) => (v ?? '').trim().isEmpty ? context.tr('common.required') : null,
            ),
          TextFormField(controller: r.visibleIf, style: const TextStyle(fontFamily: 'monospace'), decoration: InputDecoration(labelText: context.tr('fse.visible_if'), helperText: context.tr('fse.visible_if_help'))),
        ]),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final groups = _parsedGroups().where((g) => _keyRe.hasMatch(g['key'] as String)).toList();
    return AlertDialog(
      title: Text('${context.tr('fse.title')} · ${widget.payload['entity'] ?? ''}'),
      content: SizedBox(
        width: 900,
        height: 600,
        child: Form(
          key: _form,
          child: ReorderableListView.builder(
            buildDefaultDragHandles: false,
            onReorderItem: _reorder,
            header: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(context.tr('fse.hint'), style: Theme.of(context).textTheme.bodySmall),
              const SizedBox(height: 8),
              TextFormField(
                key: const Key('fse-groups'),
                controller: _groups,
                minLines: 1,
                maxLines: 5,
                decoration: InputDecoration(labelText: context.tr('fse.groups'), helperText: context.tr('fse.groups_help')),
                validator: _groupsError,
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 12),
            ]),
            footer: Align(alignment: Alignment.centerLeft, child: OutlinedButton.icon(key: const Key('fse-add'), onPressed: _add, icon: const Icon(Icons.add), label: Text(context.tr('fse.add')))),
            itemCount: _rows.length,
            itemBuilder: (_, i) => _rowCard(i, groups),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.cancel'))),
        FilledButton(key: const Key('fse-save'), onPressed: _save, child: Text(context.tr('common.save'))),
      ],
    );
  }
}
