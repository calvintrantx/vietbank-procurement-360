import 'package:material_ui/material_ui.dart';

import '../core/format.dart';
import '../core/i18n.dart';
import '../core/theme.dart';

enum FieldType { text, multiline, money, number, date, select }

/// Mô tả một trường của hộp thoại nhập liệu chung.
class FieldSpec {
  const FieldSpec(this.key, this.label, {this.type = FieldType.text, this.required = false, this.initial, this.options = const [], this.maxLength = 300, this.hint});
  final String key;
  final String label;
  final FieldType type;
  final bool required;
  final String? initial;

  /// Chỉ dùng cho [FieldType.select]: (giá trị, nhãn).
  final List<(String, String)> options;
  final int maxLength;
  final String? hint;
}

final RegExp _moneyRe = RegExp(r'^[0-9]{1,18}(\.[0-9]{1,2})?$');
final RegExp _numberRe = RegExp(r'^[0-9]{1,15}(\.[0-9]{1,3})?$');

/// Hộp thoại nhập liệu chung. Trả về giá trị chuỗi theo khoá; trường trống không được đưa vào kết quả.
Future<Map<String, String>?> showFormDialog(BuildContext context, {required String title, required List<FieldSpec> fields, String? submitLabel, String? note}) {
  return showDialog<Map<String, String>>(
    context: context,
    builder: (_) => _FormDialog(title: title, fields: fields, submitLabel: submitLabel, note: note),
  );
}

class _FormDialog extends StatefulWidget {
  const _FormDialog({required this.title, required this.fields, this.submitLabel, this.note});
  final String title;
  final List<FieldSpec> fields;
  final String? submitLabel;
  final String? note;

  @override
  State<_FormDialog> createState() => _FormDialogState();
}

class _FormDialogState extends State<_FormDialog> {
  final _formKey = GlobalKey<FormState>();
  late final Map<String, TextEditingController> _ctl = {for (final f in widget.fields) f.key: TextEditingController(text: f.initial ?? '')};
  late final Map<String, String?> _sel = {for (final f in widget.fields.where((f) => f.type == FieldType.select)) f.key: f.initial};

  @override
  void dispose() {
    for (final c in _ctl.values) {
      c.dispose();
    }
    super.dispose();
  }

  String? _validate(FieldSpec f, String? v) {
    final s = (v ?? '').trim();
    if (s.isEmpty) return f.required ? context.tr('common.required') : null;
    if (f.type == FieldType.money && !_moneyRe.hasMatch(s)) return context.tr('common.invalid');
    if (f.type == FieldType.number && !_numberRe.hasMatch(s)) return context.tr('common.invalid');
    if (f.type == FieldType.date && DateTime.tryParse(s) == null) return context.tr('common.invalid');
    return null;
  }

  Future<void> _pickDate(FieldSpec f) async {
    final now = DateTime.now();
    final d = await showDatePicker(
      context: context,
      initialDate: DateTime.tryParse(_ctl[f.key]!.text) ?? now,
      firstDate: DateTime(now.year - 5),
      lastDate: DateTime(now.year + 10),
    );
    if (d != null) setState(() => _ctl[f.key]!.text = isoDate(d));
  }

  void _submit() {
    if (!_formKey.currentState!.validate()) return;
    final out = <String, String>{};
    for (final f in widget.fields) {
      final v = (f.type == FieldType.select ? _sel[f.key] : _ctl[f.key]!.text.trim()) ?? '';
      if (v.isNotEmpty) out[f.key] = v;
    }
    Navigator.of(context).pop(out);
  }

  Widget _field(FieldSpec f) {
    final label = f.required ? '${f.label} *' : f.label;
    switch (f.type) {
      case FieldType.select:
        return DropdownButtonFormField<String>(
          initialValue: _sel[f.key],
          isExpanded: true,
          decoration: InputDecoration(labelText: label),
          items: [for (final o in f.options) DropdownMenuItem(value: o.$1, child: Text(o.$2, overflow: TextOverflow.ellipsis))],
          validator: (v) => _validate(f, v),
          onChanged: (v) => setState(() => _sel[f.key] = v),
        );
      case FieldType.date:
        return TextFormField(
          controller: _ctl[f.key],
          readOnly: true,
          decoration: InputDecoration(labelText: label, suffixIcon: const Icon(Icons.calendar_today_outlined, size: 18)),
          validator: (v) => _validate(f, v),
          onTap: () => _pickDate(f),
        );
      case FieldType.money:
      case FieldType.number:
        return TextFormField(
          controller: _ctl[f.key],
          keyboardType: const TextInputType.numberWithOptions(decimal: true),
          decoration: InputDecoration(labelText: label, hintText: f.hint),
          validator: (v) => _validate(f, v),
        );
      case FieldType.multiline:
        return TextFormField(
          controller: _ctl[f.key],
          minLines: 2,
          maxLines: 5,
          maxLength: f.maxLength,
          decoration: InputDecoration(labelText: label),
          validator: (v) => _validate(f, v),
        );
      case FieldType.text:
        return TextFormField(
          controller: _ctl[f.key],
          maxLength: f.maxLength,
          decoration: InputDecoration(labelText: label, hintText: f.hint, counterText: ''),
          validator: (v) => _validate(f, v),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(widget.title),
      content: SizedBox(
        width: 460,
        child: Form(
          key: _formKey,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (widget.note != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(widget.note!, style: Theme.of(context).textTheme.bodySmall)),
                for (final f in widget.fields) Padding(padding: const EdgeInsets.only(bottom: 10), child: _field(f)),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.cancel'))),
        FilledButton(onPressed: _submit, child: Text(widget.submitLabel ?? context.tr('common.save'))),
      ],
    );
  }
}

/// Hàng "nhãn: giá trị" dùng trong màn hình chi tiết.
class InfoRow extends StatelessWidget {
  const InfoRow(this.label, this.value, {super.key});
  final String label;
  final Widget value;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(width: 150, child: Text(label, style: TextStyle(color: scheme.onSurfaceVariant))),
          Expanded(child: value),
        ],
      ),
    );
  }
}

/// Màu cho trạng thái của kế hoạch, TTMS, hợp đồng, thanh toán.
Color tagColor(String status) => switch (status) {
  'APPROVED' || 'ACTIVE' || 'PAID' || 'COMPLETED' || 'INTERNAL_APPROVED' || 'CLOSED' => BrandColors.success,
  'SUBMITTED' || 'UNIT_REVIEW' || 'INTERNAL_REVIEW' || 'COMMITTEE_REVIEW' || 'REQUESTED' || 'UNDER_REVIEW' || 'SUBMITTED_TO_FINANCE' => BrandColors.info,
  'RETURNED' || 'DEFERRED' || 'ON_HOLD' || 'CARRIED_FORWARD' => BrandColors.warning,
  'REJECTED' || 'CANCELLED' || 'TERMINATED' => BrandColors.danger,
  _ => BrandColors.neutral,
};

/// Nhãn trạng thái dạng chip với văn bản đã dịch.
class Tag extends StatelessWidget {
  const Tag(this.text, {super.key, required this.status});
  final String text;
  final String status;

  @override
  Widget build(BuildContext context) {
    final c = tagColor(status);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
      decoration: BoxDecoration(color: c.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(20), border: Border.all(color: c.withValues(alpha: 0.4))),
      child: Text(text, style: TextStyle(color: c, fontSize: 12, fontWeight: FontWeight.w600)),
    );
  }
}

/// Danh sách (giá trị, nhãn) từ danh mục master (mã + tên Việt / Anh).
List<(String, String)> masterOptions(List<dynamic> rows, String lang, {String valueKey = 'id'}) => [
  for (final r in rows)
    ((r as Map)[valueKey].toString(), '${r['code'] != null && valueKey == 'id' ? '${r['code']} · ' : ''}${(lang == 'vi' ? r['name_vi'] : (r['name_en'] ?? r['name_vi'])) ?? r['name'] ?? ''}'),
];
