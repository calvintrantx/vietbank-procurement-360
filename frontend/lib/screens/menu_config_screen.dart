import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';
import '../widgets/nav_icons.dart';

const _none = '__none__';

/// Cấu hình Menu / Submenu (REQ-MN-002): tên vi/en, icon, quyền, Show/Hide, thứ tự.
/// 8 menu bắt buộc đầu tiên bị khoá vị trí và không ẩn được; mục "Chưa triển khai" không hiện với người dùng.
class MenuConfigScreen extends StatefulWidget {
  const MenuConfigScreen({super.key});

  @override
  State<MenuConfigScreen> createState() => _MenuConfigScreenState();
}

class _MenuConfigScreenState extends State<MenuConfigScreen> {
  List<Map<String, dynamic>>? _items;
  List<String> _icons = const [];
  List<Map<String, dynamic>> _perms = const [];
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
      final r = await _api.get('/navigation/config') as Map;
      if (!mounted) return;
      setState(() {
        _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _icons = (r['icons'] as List).cast<String>();
        _perms = (r['permissions'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _afterChange() async {
    await _load();
    if (mounted) await context.read<AppState>().loadNavigation();
  }

  List<Map<String, dynamic>> _children(String? parent) =>
      (_items ?? []).where((m) => m['parent_code'] == parent).toList()..sort((a, b) => (a['sort_order'] as int).compareTo(b['sort_order'] as int));

  Future<void> _edit(Map<String, dynamic> m) async {
    final v = await showFormDialog(
      context,
      title: '${context.tr('navcfg.edit')} · ${m['code']}',
      note: m['is_locked'] == true ? context.tr('navcfg.locked_note') : null,
      fields: [
        FieldSpec('label_vi', context.tr('navcfg.label_vi'), required: true, initial: m['label_vi'] as String?, maxLength: 120),
        FieldSpec('label_en', context.tr('navcfg.label_en'), required: true, initial: m['label_en'] as String?, maxLength: 120),
        FieldSpec('icon', context.tr('navcfg.icon'), type: FieldType.select, required: true, initial: m['icon'] as String?, options: [for (final i in _icons) (i, i)]),
        FieldSpec(
          'permission',
          context.tr('navcfg.permission'),
          type: FieldType.select,
          required: true,
          initial: (m['permission'] as String?) ?? _none,
          options: [
            (_none, context.tr('navcfg.no_permission')),
            // Quyền kết hợp "a|b" (có một trong các quyền) do migration đặt: giữ làm một lựa chọn để không mất khi sửa tên / icon.
            if (m['permission'] is String && !_perms.any((p) => p['code'] == m['permission'])) (m['permission'] as String, m['permission'] as String),
            for (final p in _perms) (p['code'] as String, '${p['code']}'),
          ],
        ),
      ],
    );
    if (v == null || !mounted) return;
    try {
      await _api.patch('/navigation/config/${m['code']}', {
        'version': m['version'],
        'label_vi': v['label_vi'],
        'label_en': v['label_en'],
        'icon': v['icon'],
        'permission': v['permission'] == _none ? null : v['permission'],
      });
      await _afterChange();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _toggle(Map<String, dynamic> m, bool visible) async {
    try {
      await _api.patch('/navigation/config/${m['code']}', {'version': m['version'], 'is_visible': visible});
      await _afterChange();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  /// Đổi chỗ với mục liền kề (chỉ trong các mục không khoá cùng cha).
  Future<void> _move(Map<String, dynamic> m, int delta) async {
    final parent = m['parent_code'] as String?;
    final codes = _children(parent).where((x) => x['is_locked'] != true).map((x) => x['code'] as String).toList();
    final i = codes.indexOf(m['code'] as String);
    final j = i + delta;
    if (i < 0 || j < 0 || j >= codes.length) return;
    final t = codes[i];
    codes[i] = codes[j];
    codes[j] = t;
    try {
      await _api.post('/navigation/config/reorder', {'parent_code': parent, 'codes': codes});
      await _afterChange();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Widget _row(Map<String, dynamic> m, {required bool child, required int index, required int count}) {
    final state = context.read<AppState>();
    final locked = m['is_locked'] == true;
    final planned = m['availability'] == 'PLANNED';
    final visible = m['is_visible'] == true;
    final tags = <Widget>[
      if (locked) Tag(context.tr('navcfg.locked'), status: 'APPROVAL'),
      if (planned) Tag('${context.tr('navcfg.planned')}${m['planned_phase'] != null ? ' · ${m['planned_phase']}' : ''}', status: 'ON_HOLD'),
      if (!visible) Tag(context.tr('navcfg.hidden'), status: 'CANCELLED'),
    ];
    return ListTile(
      key: Key('navcfg-${m['code']}'),
      contentPadding: EdgeInsets.only(left: child ? 40 : 12, right: 8),
      leading: child ? Icon(navIcon(m['icon'] as String?), size: 18) : CircleAvatar(radius: 14, child: Text('${m['sort_order']}', style: const TextStyle(fontSize: 11))),
      title: Wrap(
        spacing: 8,
        runSpacing: 4,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          if (!child) Icon(navIcon(m['icon'] as String?), size: 20),
          Text(state.localLabel(m), style: TextStyle(fontWeight: child ? FontWeight.w500 : FontWeight.w700)),
          ...tags,
        ],
      ),
      subtitle: Text('${m['code']} · ${m['route'] ?? '-'} · ${m['permission'] ?? context.tr('navcfg.no_permission')}', style: const TextStyle(fontSize: 12)),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (!locked) IconButton(tooltip: context.tr('navcfg.up'), icon: const Icon(Icons.keyboard_arrow_up), onPressed: index > 0 ? () => _move(m, -1) : null),
          if (!locked) IconButton(tooltip: context.tr('navcfg.down'), icon: const Icon(Icons.keyboard_arrow_down), onPressed: index < count - 1 ? () => _move(m, 1) : null),
          IconButton(key: Key('navcfg-edit-${m['code']}'), tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined), onPressed: () => _edit(m)),
          Tooltip(
            message: locked ? context.tr('navcfg.locked_note') : context.tr('navcfg.visible'),
            child: Switch(value: visible, onChanged: locked ? null : (v) => _toggle(m, v)),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final tops = _children(null);
    final unlockedTops = tops.where((x) => x['is_locked'] != true).toList();
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(context.tr('navcfg.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 6),
        Text(context.tr('navcfg.hint'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
        const SizedBox(height: 12),
        for (final t in tops)
          Card(
            margin: const EdgeInsets.only(bottom: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                _row(t, child: false, index: unlockedTops.indexOf(t), count: unlockedTops.length),
                for (final (i, c) in _children(t['code'] as String).indexed)
                  _row(c, child: true, index: i, count: _children(t['code'] as String).length),
              ],
            ),
          ),
      ],
    );
  }
}
