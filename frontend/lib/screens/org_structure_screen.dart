import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

const _root = '__root__';

/// Cơ cấu tổ chức động (REQ-MN-005): cây đơn vị nhiều cấp, loại đơn vị do Admin định nghĩa, ngày hiệu lực, lịch sử thay đổi.
class OrgStructureScreen extends StatefulWidget {
  const OrgStructureScreen({super.key});

  @override
  State<OrgStructureScreen> createState() => _OrgStructureScreenState();
}

class _OrgStructureScreenState extends State<OrgStructureScreen> {
  List<Map<String, dynamic>>? _units;
  List<Map<String, dynamic>> _types = const [];
  bool _includeInactive = false;
  String? _asOf;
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
      final rs = await Future.wait([
        _api.get('/org/units', query: {if (_asOf != null) 'as_of': _asOf, if (_asOf == null && _includeInactive) 'include_inactive': 'true'}),
        _api.get('/org/unit-types'),
      ]);
      if (!mounted) return;
      setState(() {
        _units = ((rs[0] as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _types = ((rs[1] as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _refresh() async {
    await _load();
    if (mounted) await context.read<AppState>().loadMaster();
  }

  Future<void> _run(Future<void> Function() fn) async {
    try {
      await fn();
      await _refresh();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  String _typeName(String? code) {
    final t = _types.where((x) => x['code'] == code).firstOrNull;
    return t == null ? (code ?? '') : context.read<AppState>().localName(t);
  }

  List<(String, String)> get _typeOptions => [for (final t in _types.where((t) => t['is_active'] == true)) (t['code'] as String, context.read<AppState>().localName(t))];

  /// Đơn vị cha hợp lệ cho [unit]: đang hoạt động và không nằm trong cây con của chính nó.
  List<(String, String)> _parentOptions(Map<String, dynamic>? unit) {
    final code = unit?['code'] as String?;
    return [
      (_root, context.tr('org.no_parent')),
      for (final u in (_units ?? []).where((u) => u['is_active'] == true))
        if (code == null || !(u['path'] as List).contains(code)) (u['id'] as String, '${'  ' * (u['depth'] as int)}${u['code']} · ${context.read<AppState>().localName(u)}'),
    ];
  }

  Future<void> _create({String? parentId}) async {
    final v = await showFormDialog(
      context,
      title: context.tr('org.create'),
      fields: [
        FieldSpec('code', context.tr('org.code'), required: true, maxLength: 30, hint: 'KHOI-CNTT'),
        FieldSpec('name_vi', context.tr('org.name_vi'), required: true, maxLength: 200),
        FieldSpec('name_en', context.tr('org.name_en'), required: true, maxLength: 200),
        FieldSpec('unit_type', context.tr('org.type'), type: FieldType.select, required: true, options: _typeOptions),
        FieldSpec('parent_id', context.tr('org.parent'), type: FieldType.select, required: true, initial: parentId ?? _root, options: _parentOptions(null)),
        FieldSpec('sort_order', context.tr('org.sort'), type: FieldType.number),
        FieldSpec('effective_from', context.tr('org.effective_from'), type: FieldType.date),
        FieldSpec('reason', context.tr('org.reason'), type: FieldType.multiline, maxLength: 2000),
      ],
    );
    if (v == null || !mounted) return;
    await _run(() => _api.post('/org/units', {
      ...v,
      'code': v['code']!.toUpperCase(),
      'parent_id': v['parent_id'] == _root ? null : v['parent_id'],
      if (v['sort_order'] != null) 'sort_order': int.tryParse(v['sort_order']!),
    }));
  }

  Future<void> _edit(Map<String, dynamic> u) async {
    final v = await showFormDialog(
      context,
      title: '${context.tr('org.edit')} · ${u['code']}',
      note: context.tr('org.edit_note'),
      fields: [
        FieldSpec('name_vi', context.tr('org.name_vi'), required: true, initial: u['name_vi'] as String?, maxLength: 200),
        FieldSpec('name_en', context.tr('org.name_en'), required: true, initial: u['name_en'] as String?, maxLength: 200),
        FieldSpec('unit_type', context.tr('org.type'), type: FieldType.select, required: true, initial: u['unit_type'] as String?, options: _typeOptions),
        FieldSpec('parent_id', context.tr('org.parent'), type: FieldType.select, required: true, initial: (u['parent_id'] as String?) ?? _root, options: _parentOptions(u)),
        FieldSpec('sort_order', context.tr('org.sort'), type: FieldType.number, initial: u['sort_order']?.toString()),
        FieldSpec('effective_date', context.tr('org.effective_date'), type: FieldType.date),
        FieldSpec('reason', context.tr('org.reason'), type: FieldType.multiline, maxLength: 2000),
      ],
    );
    if (v == null || !mounted) return;
    await _run(() => _api.patch('/org/units/${u['id']}', {
      'version': u['version'],
      'name_vi': v['name_vi'],
      'name_en': v['name_en'],
      'unit_type': v['unit_type'],
      'parent_id': v['parent_id'] == _root ? null : v['parent_id'],
      if (v['sort_order'] != null) 'sort_order': int.tryParse(v['sort_order']!),
      if (v['effective_date'] != null) 'effective_date': v['effective_date'],
      if (v['reason'] != null) 'reason': v['reason'],
    }));
  }

  Future<void> _setActive(Map<String, dynamic> u, bool active) async {
    final reason = await askComment(context, title: context.tr(active ? 'org.reactivate' : 'org.deactivate'), required: true, label: context.tr('org.reason'));
    if (reason == null || !mounted) return;
    await _run(() => _api.post('/org/units/${u['id']}/${active ? 'reactivate' : 'deactivate'}', {'version': u['version'], 'reason': reason}));
  }

  Future<void> _history(Map<String, dynamic> u) async {
    try {
      final r = await _api.get('/org/units/${u['id']}/history') as Map;
      if (!mounted) return;
      final items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text('${context.tr('org.history')} · ${u['code']}'),
          content: SizedBox(
            width: 560,
            child: items.isEmpty
                ? Text(context.tr('common.empty'))
                : ListView(
                    shrinkWrap: true,
                    children: [
                      for (final h in items)
                        ListTile(
                          dense: true,
                          title: Text('${context.tr('org.change.${h['change_type']}')} · ${context.tr('org.effective_date')}: ${h['effective_date']}'),
                          subtitle: Text('${h['old_values'] ?? '-'} › ${h['new_values']}\n${h['changed_by_name']} · ${h['changed_at']}${h['reason'] != null ? '\n${h['reason']}' : ''}'),
                          isThreeLine: true,
                        ),
                    ],
                  ),
          ),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(context.tr('common.close')))],
        ),
      );
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _pickAsOf() async {
    final d = await showDatePicker(context: context, initialDate: DateTime.now(), firstDate: DateTime(2000), lastDate: DateTime(2100));
    if (d == null) return;
    setState(() => _asOf = d.toIso8601String().substring(0, 10));
    await _load();
  }

  Future<void> _saveType(Map<String, dynamic>? t) async {
    final v = await showFormDialog(
      context,
      title: t == null ? context.tr('org.type_create') : '${context.tr('org.type_edit')} · ${t['code']}',
      fields: [
        if (t == null) FieldSpec('code', context.tr('org.code'), required: true, maxLength: 30, hint: 'TRANSACTION_OFFICE'),
        FieldSpec('name_vi', context.tr('org.name_vi'), required: true, initial: t?['name_vi'] as String?, maxLength: 200),
        FieldSpec('name_en', context.tr('org.name_en'), required: true, initial: t?['name_en'] as String?, maxLength: 200),
        FieldSpec('is_branch', context.tr('org.is_branch'), type: FieldType.select, required: true, initial: (t?['is_branch'] == true).toString(), options: [('false', context.tr('common.no')), ('true', context.tr('common.yes'))]),
        FieldSpec('sort_order', context.tr('org.sort'), type: FieldType.number, initial: t?['sort_order']?.toString()),
      ],
    );
    if (v == null || !mounted) return;
    final body = {...v, 'is_branch': v['is_branch'] == 'true', if (v['sort_order'] != null) 'sort_order': int.tryParse(v['sort_order']!)};
    if (t == null) {
      await _run(() => _api.post('/org/unit-types', {...body, 'code': v['code']!.toUpperCase()}));
    } else {
      await _run(() => _api.patch('/org/unit-types/${t['code']}', body));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_units == null) return LoadingOrError(error: _error, onRetry: _load);
    final state = context.watch<AppState>();
    final manage = state.user!.can('org.manage');
    final muted = TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 12);
    return DefaultTabController(
      length: 2,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Text(context.tr('org.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
          ),
          TabBar(isScrollable: true, tabs: [Tab(text: context.tr('org.units')), Tab(text: context.tr('org.types'))]),
          Expanded(
            child: TabBarView(
              children: [
                ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    Wrap(
                      spacing: 12,
                      runSpacing: 8,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        if (manage) FilledButton.icon(key: const Key('org-create'), onPressed: () => _create(), icon: const Icon(Icons.add), label: Text(context.tr('org.create'))),
                        FilterChip(
                          label: Text(context.tr('org.include_inactive')),
                          selected: _includeInactive,
                          onSelected: _asOf != null
                              ? null
                              : (v) {
                                  setState(() => _includeInactive = v);
                                  _load();
                                },
                        ),
                        if (_asOf == null)
                          OutlinedButton.icon(onPressed: _pickAsOf, icon: const Icon(Icons.event, size: 18), label: Text(context.tr('org.as_of')))
                        else
                          InputChip(
                            label: Text('${context.tr('org.as_of')}: $_asOf'),
                            onDeleted: () {
                              setState(() => _asOf = null);
                              _load();
                            },
                          ),
                        Text(context.tr('org.count', {'n': _units!.length}), style: muted),
                      ],
                    ),
                    const SizedBox(height: 6),
                    Text(context.tr('org.hint'), style: muted),
                    const SizedBox(height: 12),
                    Card(
                      child: Column(
                        children: [
                          for (final u in _units!)
                            ListTile(
                              key: Key('org-${u['code']}'),
                              dense: true,
                              contentPadding: EdgeInsets.only(left: 12.0 + 24.0 * (u['depth'] as int), right: 8),
                              leading: Icon((u['depth'] as int) == 0 ? Icons.account_tree_outlined : Icons.subdirectory_arrow_right, size: 20),
                              title: Wrap(
                                spacing: 8,
                                runSpacing: 4,
                                crossAxisAlignment: WrapCrossAlignment.center,
                                children: [
                                  Text(state.localName(u), style: TextStyle(fontWeight: FontWeight.w600, decoration: u['is_active'] == true ? null : TextDecoration.lineThrough)),
                                  Tag(_typeName(u['unit_type'] as String?), status: 'SUBMITTED'),
                                  if (u['is_active'] != true) Tag(context.tr('org.inactive'), status: 'CANCELLED'),
                                ],
                              ),
                              subtitle: Text(
                                '${u['code']} · ${context.tr('org.users', {'n': u['user_count'] ?? 0})} · ${context.tr('org.effective_from')}: ${u['effective_from']}${u['effective_to'] != null ? ' › ${u['effective_to']}' : ''}',
                                style: muted,
                              ),
                              trailing: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  IconButton(tooltip: context.tr('org.history'), icon: const Icon(Icons.history), onPressed: () => _history(u)),
                                  if (manage && u['is_active'] == true) ...[
                                    IconButton(tooltip: context.tr('org.add_child'), icon: const Icon(Icons.add_circle_outline), onPressed: () => _create(parentId: u['id'] as String)),
                                    IconButton(key: Key('org-edit-${u['code']}'), tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined), onPressed: () => _edit(u)),
                                    IconButton(tooltip: context.tr('org.deactivate'), icon: const Icon(Icons.block), onPressed: () => _setActive(u, false)),
                                  ],
                                  if (manage && u['is_active'] != true && _asOf == null)
                                    IconButton(tooltip: context.tr('org.reactivate'), icon: const Icon(Icons.restore), onPressed: () => _setActive(u, true)),
                                ],
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
                ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    if (manage)
                      Align(
                        alignment: Alignment.centerLeft,
                        child: FilledButton.icon(key: const Key('org-type-create'), onPressed: () => _saveType(null), icon: const Icon(Icons.add), label: Text(context.tr('org.type_create'))),
                      ),
                    const SizedBox(height: 12),
                    for (final t in _types)
                      Card(
                        margin: const EdgeInsets.only(bottom: 8),
                        child: ListTile(
                          title: Text(state.localName(t), style: TextStyle(fontWeight: FontWeight.w600, decoration: t['is_active'] == true ? null : TextDecoration.lineThrough)),
                          subtitle: Text('${t['code']} · ${context.tr('org.units_using', {'n': t['unit_count'] ?? 0})}${t['is_branch'] == true ? ' · ${context.tr('org.is_branch')}' : ''}', style: muted),
                          trailing: manage
                              ? Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    IconButton(tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined), onPressed: () => _saveType(t)),
                                    Switch(value: t['is_active'] == true, onChanged: (v) => _run(() => _api.patch('/org/unit-types/${t['code']}', {'is_active': v}))),
                                  ],
                                )
                              : null,
                        ),
                      ),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
