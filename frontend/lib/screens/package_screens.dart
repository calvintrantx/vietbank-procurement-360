import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

const _modes = ['ITEMIZED', 'LUMP_SUM', 'MIXED'];

/// Danh mục Gói mua sắm (Hàng hoá, Thiết bị hạ tầng, Tư vấn, Dịch vụ, Dự án, Sự kiện...). Admin tuỳ chỉnh.
class PackageTypesScreen extends StatefulWidget {
  const PackageTypesScreen({super.key});

  @override
  State<PackageTypesScreen> createState() => _PackageTypesScreenState();
}

class _PackageTypesScreenState extends State<PackageTypesScreen> {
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
      final r = await _api.get('/master/package-types') as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  List<FieldSpec> _fields(Map<String, dynamic>? p, {required bool inUse}) => [
    if (p == null) FieldSpec('code', context.tr('pkg.code'), required: true, maxLength: 30, hint: 'EVENT_PACKAGE'),
    FieldSpec('name_vi', context.tr('pkg.name_vi'), required: true, initial: p?['name_vi'] as String?, maxLength: 200),
    FieldSpec('name_en', context.tr('pkg.name_en'), required: true, initial: p?['name_en'] as String?, maxLength: 200),
    if (!inUse) FieldSpec('pricing_mode', context.tr('pkg.mode'), type: FieldType.select, required: true, initial: (p?['pricing_mode'] as String?) ?? 'MIXED', options: [for (final m in _modes) (m, context.tr('pkg.mode.$m'))]),
    FieldSpec('sort_order', context.tr('pkg.sort'), type: FieldType.number, initial: p?['sort_order']?.toString()),
    FieldSpec('description', context.tr('pkg.description'), type: FieldType.multiline, initial: p?['description'] as String?, maxLength: 2000),
  ];

  Map<String, dynamic> _body(Map<String, String> v) => {...v, if (v['sort_order'] != null) 'sort_order': int.tryParse(v['sort_order']!)};

  Future<void> _save(Map<String, dynamic>? p) async {
    final inUse = p != null && ((p['pr_count'] as num?) ?? 0) > 0;
    final v = await showFormDialog(context, title: p == null ? context.tr('pkg.create') : context.tr('pkg.edit'), fields: _fields(p, inUse: inUse), note: inUse ? context.tr('pkg.in_use_note') : null);
    if (v == null || !mounted) return;
    try {
      if (p == null) {
        await _api.post('/master/package-types', _body(v));
      } else {
        await _api.patch('/master/package-types/${p['code']}', _body(v));
      }
      await _refresh();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _toggle(Map<String, dynamic> p) async {
    try {
      await _api.patch('/master/package-types/${p['code']}', {'is_active': !(p['is_active'] == true)});
      await _refresh();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _refresh() async {
    await context.read<AppState>().loadMaster();
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final user = context.watch<AppState>().user!;
    final manage = user.can('master.manage');
    final isVi = context.read<AppState>().isVi;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Wrap(
          spacing: 12,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Text(context.tr('nav.packages'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
            if (manage) FilledButton.icon(key: const Key('pkg-create'), onPressed: () => _save(null), icon: const Icon(Icons.add), label: Text(context.tr('pkg.create'))),
          ],
        ),
        const SizedBox(height: 8),
        Text(context.tr('pkg.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: 12),
        for (final p in _items!)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: ListTile(
              key: Key('pkg-${p['code']}'),
              title: Text(isVi ? '${p['name_vi']}' : '${p['name_en']}', style: TextStyle(fontWeight: FontWeight.w600, decoration: p['is_active'] == true ? null : TextDecoration.lineThrough)),
              subtitle: Text('${p['code']} · ${context.tr('pkg.mode.${p['pricing_mode']}')} · ${context.tr('pkg.pr_count', {'n': p['pr_count'] ?? 0})}${p['description'] != null ? '\n${p['description']}' : ''}'),
              isThreeLine: p['description'] != null,
              trailing: manage
                  ? Row(mainAxisSize: MainAxisSize.min, children: [
                      IconButton(tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined), onPressed: () => _save(p)),
                      Switch(value: p['is_active'] == true, onChanged: (_) => _toggle(p)),
                    ])
                  : Tag(p['is_active'] == true ? context.tr('pkg.active') : context.tr('pkg.inactive'), status: p['is_active'] == true ? 'ACTIVE' : 'CANCELLED'),
            ),
          ),
      ],
    );
  }
}
