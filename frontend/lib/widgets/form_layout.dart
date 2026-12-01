import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';

/// Bố cục form động dùng chung: chia trường theo nhóm (khai báo trong bộ trường) và độ rộng (full / half).
/// Dùng cho khối Thông tin bổ sung (PR/Task), hộp thoại nhập liệu và bản xem trước theo vai trò trong Studio.

/// Một nhóm trường để hiển thị. [key] null là các trường không thuộc nhóm nào.
class FieldSection {
  const FieldSection({required this.key, required this.title, required this.collapsed, required this.fields});
  final String? key;
  final String? title;
  final bool collapsed;
  final List<Map<String, dynamic>> fields;
}

/// Chia [fields] (đã sắp xếp) theo [groups]: trường không nhóm đứng đầu, sau đó các nhóm theo thứ tự khai báo.
/// Trường có `group` chưa khai báo (bộ trường cũ) được gom thành nhóm lấy chính mã nhóm làm tiêu đề. Nhóm rỗng bị bỏ.
List<FieldSection> groupFields(BuildContext context, List groups, List<Map<String, dynamic>> fields) {
  final en = context.read<AppState>().locale.languageCode == 'en';
  final declared = <String, Map>{for (final g in groups) if (g is Map && g['key'] is String) g['key'] as String: g};
  final buckets = <String?, List<Map<String, dynamic>>>{null: []};
  for (final k in declared.keys) {
    buckets[k] = [];
  }
  for (final f in fields) {
    final raw = f['group'];
    final String? g = (raw is String && raw.isNotEmpty) ? raw : null;
    buckets.putIfAbsent(g, () => []).add(f);
  }
  return [
    for (final e in buckets.entries)
      if (e.value.isNotEmpty)
        FieldSection(
          key: e.key,
          title: e.key == null ? null : _groupTitle(declared[e.key], e.key!, en),
          collapsed: declared[e.key]?['collapsed'] == true,
          fields: e.value,
        ),
  ];
}

String _groupTitle(Map? g, String key, bool en) {
  final label = en ? (g?['label_en'] ?? g?['label_vi']) : g?['label_vi'];
  return '${label ?? key}';
}

/// Xếp các ô theo độ rộng: `half` chiếm nửa hàng khi đủ chỗ (từ 480 px), còn lại chiếm cả hàng.
class FieldGrid extends StatelessWidget {
  const FieldGrid({super.key, required this.fields, required this.itemBuilder, this.spacing = 16, this.runSpacing = 10});
  final List<Map<String, dynamic>> fields;
  final Widget Function(Map<String, dynamic> field) itemBuilder;
  final double spacing;
  final double runSpacing;

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, c) {
      final full = c.maxWidth.isFinite ? c.maxWidth : 600.0;
      final twoCols = full >= 480;
      final half = (full - spacing) / 2;
      return Wrap(spacing: spacing, runSpacing: runSpacing, children: [
        for (final f in fields) SizedBox(width: twoCols && f['width'] == 'half' ? half : full, child: itemBuilder(f)),
      ]);
    });
  }
}

/// Các nhóm trường xếp dọc, mỗi nhóm có tiêu đề. Nhóm `collapsed` thu gọn khi [allowCollapse].
class FieldSections extends StatelessWidget {
  const FieldSections({super.key, required this.sections, required this.itemBuilder, this.allowCollapse = false, this.keyPrefix = 'cf'});
  final List<FieldSection> sections;
  final Widget Function(Map<String, dynamic> field) itemBuilder;
  final bool allowCollapse;
  final String keyPrefix;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final (i, s) in sections.indexed)
        if (s.title == null)
          Padding(padding: const EdgeInsets.only(bottom: 8), child: FieldGrid(fields: s.fields, itemBuilder: itemBuilder))
        else if (allowCollapse)
          Theme(
            data: theme.copyWith(dividerColor: Colors.transparent),
            child: ExpansionTile(
              key: Key('$keyPrefix-group-${s.key}'),
              initiallyExpanded: !s.collapsed,
              tilePadding: EdgeInsets.zero,
              childrenPadding: const EdgeInsets.only(bottom: 8),
              title: Text(s.title!, style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w600)),
              children: [FieldGrid(fields: s.fields, itemBuilder: itemBuilder)],
            ),
          )
        else
          Padding(
            padding: EdgeInsets.only(top: i == 0 ? 0 : 8, bottom: 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(s.title!, key: Key('$keyPrefix-group-${s.key}'), style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w600)),
              const Divider(height: 12),
              FieldGrid(fields: s.fields, itemBuilder: itemBuilder),
            ]),
          ),
    ]);
  }
}
