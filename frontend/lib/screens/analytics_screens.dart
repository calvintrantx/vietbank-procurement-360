import 'dart:math' as math;

import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/file_saver.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/charts.dart';
import '../widgets/common.dart';

/// Danh mục nguồn dữ liệu (GET /analytics/datasets) theo quyền người xem: chiều, chỉ số, định nghĩa, công thức, nguồn.
class AnalyticsCatalog {
  AnalyticsCatalog(Map<String, dynamic> j)
    : datasets = {
        for (final d in (j['items'] as List)) (d as Map)['key'] as String: d.cast<String, dynamic>(),
      },
      chartTypes = (j['chart_types'] as List).cast<String>(),
      grains = (j['grains'] as List).cast<String>();

  final Map<String, Map<String, dynamic>> datasets;
  final List<String> chartTypes;
  final List<String> grains;

  static Future<AnalyticsCatalog> load(ApiClient api) async => AnalyticsCatalog((await api.get('/analytics/datasets') as Map).cast<String, dynamic>());

  List<Map<String, dynamic>> dims(String ds) => ((datasets[ds]?['dimensions'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();
  List<Map<String, dynamic>> measures(String ds) => ((datasets[ds]?['measures'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();
  bool hasDim(String ds, String key) => dims(ds).any((d) => d['key'] == key);
}

String pickLabel(dynamic label, String lang) {
  if (label is List && label.length >= 2) return (lang == 'en' ? label[1] : label[0]).toString();
  return label?.toString() ?? '';
}

String dashName(Map<String, dynamic> d, String lang) => (lang == 'en' ? d['name_en'] : d['name_vi'])?.toString() ?? d['name_vi'].toString();

// =====================================================================================================================
// Danh sách dashboard
// =====================================================================================================================

class AnalyticsHomeScreen extends StatefulWidget {
  const AnalyticsHomeScreen({super.key});

  @override
  State<AnalyticsHomeScreen> createState() => _AnalyticsHomeScreenState();
}

class _AnalyticsHomeScreenState extends State<AnalyticsHomeScreen> {
  List<Map<String, dynamic>>? _items;
  Object? _error;
  String _q = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await context.read<AppState>().api.get('/analytics/dashboards') as Map;
      if (mounted) setState(() => _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _create() async {
    final name = await askText(context, title: context.tr('an.new_dashboard'), label: context.tr('an.dashboard_name'));
    if (name == null || !mounted) return;
    try {
      final d = await context.read<AppState>().api.post('/analytics/dashboards', {'name_vi': name, 'name_en': name}) as Map;
      if (mounted) context.go('/analytics/${d['id']}');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final q = _q.trim().toLowerCase();
    final list = _items!.where((d) => q.isEmpty || dashName(d, lang).toLowerCase().contains(q) || '${d['description'] ?? ''}'.toLowerCase().contains(q)).toList();
    final mine = list.where((d) => d['is_template'] != true).toList();
    final templates = list.where((d) => d['is_template'] == true).toList();
    final byCat = <String, List<Map<String, dynamic>>>{};
    for (final d in templates) {
      byCat.putIfAbsent('${d['category'] ?? 'other'}', () => []).add(d);
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(context.tr('nav.analytics'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(width: 16),
              SizedBox(
                width: 280,
                child: TextField(
                  key: const Key('an-search'),
                  decoration: InputDecoration(prefixIcon: const Icon(Icons.search, size: 20), hintText: context.tr('an.search')),
                  onChanged: (v) => setState(() => _q = v),
                ),
              ),
              FilledButton.icon(key: const Key('an-new'), onPressed: _create, icon: const Icon(Icons.add), label: Text(context.tr('an.new_dashboard'))),
              OutlinedButton.icon(
                onPressed: () => context.go('/analytics/reports'),
                icon: const Icon(Icons.summarize_outlined),
                label: Text(context.tr('an.reports')),
              ),
            ],
          ),
          const SizedBox(height: 8),
          Text(context.tr('an.intro'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13)),
          if (mine.isNotEmpty) ...[
            _SectionTitle(context.tr('an.my_dashboards')),
            _DashGrid(items: mine),
          ],
          for (final e in byCat.entries) ...[
            _SectionTitle(context.tr('an.cat.${e.key}')),
            _DashGrid(items: e.value),
          ],
          if (list.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('common.empty'))),
        ],
      ),
    );
  }
}

class _SectionTitle extends StatelessWidget {
  const _SectionTitle(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(0, 20, 0, 8),
    child: Text(text, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
  );
}

class _DashGrid extends StatelessWidget {
  const _DashGrid({required this.items});
  final List<Map<String, dynamic>> items;

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    return LayoutBuilder(
      builder: (context, c) {
        final cols = math.max(1, (c.maxWidth / 320).floor());
        final w = (c.maxWidth - (cols - 1) * 12) / cols;
        return Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            for (final d in items)
              SizedBox(
                width: w,
                height: 128,
                child: Card(
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    onTap: () => context.go('/analytics/${d['id']}'),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              Icon(
                                d['is_template'] == true ? Icons.insights_outlined : Icons.dashboard_customize_outlined,
                                size: 20,
                                color: Theme.of(context).colorScheme.primary,
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  dashName(d, lang),
                                  style: const TextStyle(fontWeight: FontWeight.w600),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                              if (d['is_shared'] == true) Tooltip(message: context.tr('an.shared'), child: const Icon(Icons.group_outlined, size: 16)),
                            ],
                          ),
                          const SizedBox(height: 6),
                          Expanded(
                            child: Text(
                              '${d['description'] ?? ''}',
                              style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant),
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                          Text(
                            context.tr('an.widget_count', {'n': d['accessible_widgets'] ?? 0, 'total': d['widget_count'] ?? 0}) +
                                (d['is_template'] == true || d['mine'] == true ? '' : ' · ${d['owner_name'] ?? ''}'),
                            style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.outline),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}

// =====================================================================================================================
// Xem dashboard
// =====================================================================================================================

class DashboardViewScreen extends StatefulWidget {
  const DashboardViewScreen({super.key, required this.id, this.backTo = '/analytics'});
  final String id;
  /// Nút quay lại (Package Dashboard quay về danh sách gói).
  final String backTo;

  @override
  State<DashboardViewScreen> createState() => _DashboardViewScreenState();
}

class _DashboardViewScreenState extends State<DashboardViewScreen> {
  Map<String, dynamic>? _dash;
  AnalyticsCatalog? _catalog;
  Map<String, Map<String, dynamic>> _data = {};
  String? _generatedAt;
  Object? _error;
  bool _loadingData = false;
  bool _editing = false;
  final List<Map<String, dynamic>> _filters = [];

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  List<Map<String, dynamic>> get _widgets => ((_dash?['widgets'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();

  bool get _canEdit {
    final d = _dash;
    if (d == null) return false;
    if (d['is_template'] == true) return context.read<AppState>().user?.can('dashboard.manage') ?? false;
    return d['mine'] == true;
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final res = await Future.wait([_api.get('/analytics/dashboards/${widget.id}'), AnalyticsCatalog.load(_api)]);
      if (!mounted) return;
      setState(() {
        _dash = (res[0] as Map).cast<String, dynamic>();
        _catalog = res[1] as AnalyticsCatalog;
        if (_filters.isEmpty) {
          _filters.addAll(((_dash!['filters'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()));
        }
      });
      await _loadData();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _loadData() async {
    setState(() => _loadingData = true);
    try {
      final r = await _api.post('/analytics/dashboards/${widget.id}/data', {'filters': _filters}) as Map;
      if (!mounted) return;
      setState(() {
        _data = {for (final w in (r['widgets'] as List)) (w as Map)['id'] as String: w.cast<String, dynamic>()};
        _generatedAt = r['generated_at'] as String?;
      });
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _loadingData = false);
    }
  }

  /// Bộ lọc chung chỉ áp vào widget có chiều tương ứng; bộ lọc trùng trường trong widget được thay thế (cùng quy tắc với máy chủ).
  List<Map<String, dynamic>> _effectiveFilters(Map<String, dynamic> query) {
    final ds = query['dataset'] as String;
    final global = _filters.where((f) => _catalog?.hasDim(ds, f['field'] as String) ?? false).toList();
    final own = ((query['filters'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).where((f) => !global.any((g) => g['field'] == f['field']));
    return [...own, ...global];
  }

  Future<void> _saveWidgets(List<Map<String, dynamic>> widgets, {String? okKey}) async {
    try {
      final d = await _api.patch('/analytics/dashboards/${widget.id}', {'widgets': widgets, 'version': _dash!['version']}) as Map;
      if (!mounted) return;
      setState(() {
        _dash = {
          ..._dash!,
          ...d.cast<String, dynamic>(),
          'widgets': [for (final w in (d['widgets'] as List)) {...(w as Map).cast<String, dynamic>(), 'accessible': true}],
        };
      });
      if (okKey != null) showSnack(context, context.tr(okKey));
      await _loadData();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      if (e is ApiException && e.code == 'VERSION_CONFLICT') await _load();
    }
  }

  Map<String, dynamic> _cleanWidget(Map<String, dynamic> w) => {for (final e in w.entries) if (e.key != 'accessible') e.key: e.value};

  Future<void> _addOrEditWidget([Map<String, dynamic>? existing]) async {
    final w = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => WidgetEditorDialog(catalog: _catalog!, existing: existing, existingIds: _widgets.map((e) => e['id'] as String).toSet()),
    );
    if (w == null) return;
    final list = _widgets.map(_cleanWidget).toList();
    if (existing == null) {
      final bottom = list.fold<int>(0, (a, e) => math.max(a, ((e['layout'] as Map)['y'] as int) + ((e['layout'] as Map)['h'] as int)));
      w['layout'] = {...(w['layout'] as Map), 'x': 0, 'y': math.min(bottom, 500)};
      list.add(w);
    } else {
      final i = list.indexWhere((e) => e['id'] == existing['id']);
      list[i] = {...w, 'layout': {...(existing['layout'] as Map), 'w': (w['layout'] as Map)['w'], 'h': (w['layout'] as Map)['h']}, if (existing['hidden'] == true) 'hidden': true};
      final l = list[i]['layout'] as Map;
      if ((l['x'] as int) + (l['w'] as int) > 12) l['x'] = 12 - (l['w'] as int);
    }
    await _saveWidgets(list, okKey: 'common.saved');
  }

  /// Sắp xếp / ẩn hiện / đổi kích thước (AT-MN-28, 29): bố cục mới được xếp lại trên lưới 12 cột theo thứ tự đã chọn.
  Future<void> _arrange() async {
    final ordered = _widgets..sort(compareLayout);
    final result = await showDialog<List<Map<String, dynamic>>>(context: context, builder: (_) => LayoutEditorDialog(widgets: ordered.map(_cleanWidget).toList()));
    if (result == null) return;
    await _saveWidgets(packLayout(result), okKey: 'common.saved');
  }

  Future<void> _setHidden(Map<String, dynamic> w, bool hidden) async {
    final list = (_widgets..sort(compareLayout)).map(_cleanWidget).map((e) => e['id'] == w['id'] ? withHidden(e, hidden) : e).toList();
    await _saveWidgets(list, okKey: 'common.saved');
  }

  Future<void> _removeWidget(Map<String, dynamic> w) async {
    final ok = await confirmDialog(context, context.tr('an.remove_widget_q', {'name': pickLabel([w['title_vi'], w['title_en']], context.lang)}));
    if (!ok) return;
    await _saveWidgets(_widgets.where((e) => e['id'] != w['id']).map(_cleanWidget).toList(), okKey: 'common.saved');
  }

  Future<void> _saveAsCopy() async {
    final name = await askText(
      context,
      title: context.tr('an.save_copy'),
      label: context.tr('an.dashboard_name'),
      initial: '${dashName(_dash!, context.lang)} (${context.tr('an.copy')})',
    );
    if (name == null || !mounted) return;
    try {
      final d = await _api.post('/analytics/dashboards', {'name_vi': name, 'name_en': name, 'from_id': widget.id, 'filters': _filters}) as Map;
      if (mounted) context.go('/analytics/${d['id']}');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _toggleShare() async {
    try {
      final d = await _api.patch('/analytics/dashboards/${widget.id}', {'is_shared': !(_dash!['is_shared'] == true), 'version': _dash!['version']}) as Map;
      if (!mounted) return;
      setState(() => _dash = {..._dash!, 'is_shared': d['is_shared'], 'version': d['version']});
      showSnack(context, context.tr(d['is_shared'] == true ? 'an.shared_on' : 'an.shared_off'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _saveFilters() async {
    try {
      final d = await _api.patch('/analytics/dashboards/${widget.id}', {'filters': _filters, 'version': _dash!['version']}) as Map;
      if (!mounted) return;
      setState(() => _dash = {..._dash!, 'filters': d['filters'], 'version': d['version']});
      showSnack(context, context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _rename() async {
    final name = await askText(context, title: context.tr('an.rename'), label: context.tr('an.dashboard_name'), initial: dashName(_dash!, context.lang));
    if (name == null || !mounted) return;
    try {
      final d = await _api.patch('/analytics/dashboards/${widget.id}', {'name_vi': name, 'name_en': name, 'version': _dash!['version']}) as Map;
      if (mounted) setState(() => _dash = {..._dash!, 'name_vi': d['name_vi'], 'name_en': d['name_en'], 'version': d['version']});
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _delete() async {
    final ok = await confirmDialog(context, context.tr('an.delete_q'));
    if (!ok || !mounted) return;
    try {
      await _api.delete('/analytics/dashboards/${widget.id}');
      if (mounted) context.go('/analytics');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _addFilter() async {
    final dsKeys = _widgets.map((w) => (w['query'] as Map)['dataset'] as String).toSet();
    final f = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => FilterDialog(catalog: _catalog!, datasets: dsKeys),
    );
    if (f == null) return;
    setState(() {
      _filters.removeWhere((e) => e['field'] == f['field']);
      _filters.add(f);
    });
    await _loadData();
  }

  String _filterLabel(Map<String, dynamic> f) {
    final lang = context.lang;
    String label = f['field'] as String;
    for (final ds in _catalog?.datasets.keys ?? const <String>[]) {
      final d = _catalog!.dims(ds).where((x) => x['key'] == f['field']);
      if (d.isNotEmpty) {
        label = pickLabel(d.first['label'], lang);
        break;
      }
    }
    final v = f['value'];
    final vs = v is List ? v.join(f['op'] == 'between' ? ' – ' : ', ') : '${v ?? ''}';
    return '$label ${context.tr('an.op.${f['op']}')} $vs';
  }

  @override
  Widget build(BuildContext context) {
    if (_dash == null || _catalog == null) return LoadingOrError(error: _error, onRetry: _load);
    final lang = context.lang;
    final d = _dash!;
    final user = context.watch<AppState>().user;
    // Khi xem: bỏ widget ẩn; khi sửa: vẫn hiện (mờ) để bật lại.
    final widgets = (_widgets..sort(compareLayout)).where((w) => _editing || w['hidden'] != true).toList();
    return RefreshIndicator(
      onRefresh: _loadData,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(
            children: [
              IconButton(tooltip: context.tr('common.back'), onPressed: () => context.go(widget.backTo), icon: const Icon(Icons.arrow_back)),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      dashName(d, lang),
                      style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
                      overflow: TextOverflow.ellipsis,
                    ),
                    if ('${d['description'] ?? ''}'.isNotEmpty)
                      Text('${d['description']}', style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant), maxLines: 2),
                  ],
                ),
              ),
              if (_loadingData) const Padding(padding: EdgeInsets.all(8), child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))),
              IconButton(key: const Key('an-refresh'), tooltip: context.tr('common.reload'), onPressed: _loadData, icon: const Icon(Icons.refresh)),
              IconButton(key: const Key('an-add-filter'), tooltip: context.tr('an.add_filter'), onPressed: _addFilter, icon: const Icon(Icons.filter_alt_outlined)),
              if (_canEdit)
                IconButton(
                  key: const Key('an-edit'),
                  tooltip: context.tr(_editing ? 'an.done_editing' : 'an.edit'),
                  onPressed: () => setState(() => _editing = !_editing),
                  icon: Icon(_editing ? Icons.check : Icons.edit_outlined),
                ),
              PopupMenuButton<String>(
                key: const Key('an-menu'),
                tooltip: context.tr('an.more_actions'),
                onSelected: (v) => switch (v) {
                  'copy' => _saveAsCopy(),
                  'share' => _toggleShare(),
                  'rename' => _rename(),
                  'filters' => _saveFilters(),
                  'delete' => _delete(),
                  _ => null,
                },
                itemBuilder: (_) => [
                  PopupMenuItem(value: 'copy', child: Text(context.tr('an.save_copy'))),
                  if (_canEdit) PopupMenuItem(value: 'filters', child: Text(context.tr('an.save_filters'))),
                  if (d['mine'] == true) ...[
                    PopupMenuItem(value: 'rename', child: Text(context.tr('an.rename'))),
                    PopupMenuItem(value: 'share', child: Text(context.tr(d['is_shared'] == true ? 'an.unshare' : 'an.share'))),
                    PopupMenuItem(value: 'delete', child: Text(context.tr('an.delete'))),
                  ],
                ],
              ),
            ],
          ),
          if (_filters.isNotEmpty || _generatedAt != null)
            Padding(
              padding: const EdgeInsets.only(top: 4, bottom: 8),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  for (final f in _filters)
                    InputChip(
                      label: Text(_filterLabel(f), style: const TextStyle(fontSize: 12)),
                      onDeleted: () {
                        setState(() => _filters.remove(f));
                        _loadData();
                      },
                    ),
                  if (_generatedAt != null)
                    Text(
                      context.tr('an.generated_at', {'t': formatDateTime(_generatedAt)}),
                      style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.outline),
                    ),
                ],
              ),
            ),
          if (_editing)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Wrap(spacing: 8, runSpacing: 8, children: [
                  FilledButton.icon(
                    key: const Key('an-add-widget'),
                    onPressed: () => _addOrEditWidget(),
                    icon: const Icon(Icons.add_chart),
                    label: Text(context.tr('an.add_widget')),
                  ),
                  OutlinedButton.icon(
                    key: const Key('an-layout'),
                    onPressed: _widgets.isEmpty ? null : _arrange,
                    icon: const Icon(Icons.view_quilt_outlined),
                    label: Text(context.tr('an.layout')),
                  ),
                ]),
              ),
            ),
          if (widgets.isEmpty)
            Padding(padding: const EdgeInsets.all(32), child: Center(child: Text(context.tr('an.no_widgets')))),
          LayoutBuilder(
            builder: (context, c) {
              final width = c.maxWidth;
              // 12 cột: màn hình rộng giữ nguyên; trung bình nhân đôi bề rộng; điện thoại 1 cột.
              int span(int w) => width >= 1100
                  ? w
                  : width >= 700
                  ? math.min(12, w * 2)
                  : 12;
              const gap = 12.0;
              return Wrap(
                spacing: gap,
                runSpacing: gap,
                children: [
                  for (final w in widgets)
                    Builder(
                      builder: (context) {
                        final l = w['layout'] as Map;
                        final s = span(l['w'] as int);
                        final ww = (width + gap) * s / 12 - gap;
                        return SizedBox(
                          width: ww,
                          height: (l['h'] as int) * 78.0 + ((l['h'] as int) - 1) * gap,
                          child: w['hidden'] == true
                              ? _HiddenWidgetCard(widgetDef: w, onShow: () => _setHidden(w, false))
                              : DashboardWidgetCard(
                            key: Key('an-w-${w['id']}'),
                            widgetDef: w,
                            data: _data[w['id']],
                            catalog: _catalog!,
                            filters: _effectiveFilters((w['query'] as Map).cast<String, dynamic>()),
                            canExport: user?.can('report.export') ?? false,
                            editing: _editing,
                            onEdit: () => _addOrEditWidget(w),
                            onRemove: () => _removeWidget(w),
                          ),
                        );
                      },
                    ),
                ],
              );
            },
          ),
        ],
      ),
    );
  }
}

/// Thứ tự hiển thị: theo hàng (y) rồi cột (x).
int compareLayout(Map a, Map b) {
  final la = a['layout'] as Map, lb = b['layout'] as Map;
  final c = (la['y'] as int).compareTo(lb['y'] as int);
  return c != 0 ? c : (la['x'] as int).compareTo(lb['x'] as int);
}

Map<String, dynamic> withHidden(Map<String, dynamic> w, bool hidden) {
  final m = {...w}..remove('hidden');
  if (hidden) m['hidden'] = true;
  return m;
}

/// Xếp lại toạ độ trên lưới 12 cột theo thứ tự danh sách (giữ w / h); widget không vừa hàng thì xuống hàng mới.
List<Map<String, dynamic>> packLayout(List<Map<String, dynamic>> ordered) {
  var x = 0, y = 0, rowH = 0;
  return [
    for (final w in ordered)
      () {
        final l = w['layout'] as Map;
        final ww = (l['w'] as int).clamp(1, 12), hh = (l['h'] as int).clamp(1, 12);
        if (x + ww > 12) {
          x = 0;
          y += rowH;
          rowH = 0;
        }
        final out = {...w, 'layout': {'x': x, 'y': math.min(y, 500), 'w': ww, 'h': hh}};
        x += ww;
        rowH = math.max(rowH, hh);
        return out;
      }(),
  ];
}

class _HiddenWidgetCard extends StatelessWidget {
  const _HiddenWidgetCard({required this.widgetDef, required this.onShow});
  final Map<String, dynamic> widgetDef;
  final VoidCallback onShow;

  @override
  Widget build(BuildContext context) {
    final id = widgetDef['id'];
    return Opacity(
      opacity: 0.6,
      child: Card(
        key: Key('an-hidden-$id'),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(pickLabel([widgetDef['title_vi'], widgetDef['title_en']], context.lang), style: const TextStyle(fontWeight: FontWeight.w600), maxLines: 1, overflow: TextOverflow.ellipsis),
            const SizedBox(height: 4),
            Row(children: [
              const Icon(Icons.visibility_off_outlined, size: 16),
              const SizedBox(width: 4),
              Expanded(child: Text(context.tr('an.hidden'))),
              TextButton(key: Key('an-show-$id'), onPressed: onShow, child: Text(context.tr('an.show_widget'))),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// Hộp thoại sắp xếp: kéo-thả (ReorderableListView), lên / xuống, ẩn / hiện, độ rộng / chiều cao.
class LayoutEditorDialog extends StatefulWidget {
  const LayoutEditorDialog({super.key, required this.widgets});
  final List<Map<String, dynamic>> widgets;

  @override
  State<LayoutEditorDialog> createState() => _LayoutEditorDialogState();
}

class _LayoutEditorDialogState extends State<LayoutEditorDialog> {
  late final List<Map<String, dynamic>> _items = [for (final w in widget.widgets) {...w, 'layout': {...(w['layout'] as Map)}}];
  static const _widths = [3, 4, 6, 8, 12];

  void _move(int from, int to) => setState(() {
    final it = _items.removeAt(from);
    _items.insert(to, it);
  });

  void _set(int i, String key, int v) => setState(() {
    final l = {...(_items[i]['layout'] as Map), key: v};
    _items[i] = {..._items[i], 'layout': l};
  });

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    return AlertDialog(
      title: Text(context.tr('an.layout')),
      content: SizedBox(
        width: 640,
        height: 480,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(context.tr('an.layout_hint'), style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 8),
          Expanded(
            child: ReorderableListView.builder(
              buildDefaultDragHandles: false,
              itemCount: _items.length,
              onReorderItem: (from, to) => _move(from, to),
              itemBuilder: (context, i) {
                final w = _items[i];
                final id = w['id'] as String;
                final l = w['layout'] as Map;
                final shown = w['hidden'] != true;
                return Material(
                  key: ValueKey(id),
                  child: ListTile(
                    key: Key('lay-row-$id'),
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: ReorderableDragStartListener(index: i, child: Icon(Icons.drag_indicator, key: Key('lay-drag-$id'))),
                    title: Text(pickLabel([w['title_vi'], w['title_en']], lang), maxLines: 1, overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: shown ? null : Theme.of(context).colorScheme.outline)),
                    subtitle: Text(shown ? context.tr('an.show') : context.tr('an.hidden')),
                    trailing: Wrap(spacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                      DropdownButton<int>(
                        key: Key('lay-w-$id'),
                        value: _widths.contains(l['w']) ? l['w'] as int : null,
                        hint: Text('${l['w']}/12'),
                        items: [for (final n in _widths) DropdownMenuItem(value: n, child: Text(context.tr('an.width_n', {'n': n})))],
                        onChanged: (v) => v == null ? null : _set(i, 'w', v),
                      ),
                      DropdownButton<int>(
                        key: Key('lay-h-$id'),
                        value: l['h'] as int,
                        items: [for (var n = 1; n <= 8; n++) DropdownMenuItem(value: n, child: Text('h$n'))],
                        onChanged: (v) => v == null ? null : _set(i, 'h', v),
                      ),
                      IconButton(key: Key('lay-up-$id'), tooltip: context.tr('an.move_up'), icon: const Icon(Icons.arrow_upward, size: 18), onPressed: i == 0 ? null : () => _move(i, i - 1)),
                      IconButton(key: Key('lay-down-$id'), tooltip: context.tr('an.move_down'), icon: const Icon(Icons.arrow_downward, size: 18),
                          onPressed: i == _items.length - 1 ? null : () => _move(i, i + 1)),
                      Switch(key: Key('lay-show-$id'), value: shown, onChanged: (v) => setState(() => _items[i] = withHidden(_items[i], !v))),
                    ]),
                  ),
                );
              },
            ),
          ),
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.cancel'))),
        FilledButton(key: const Key('lay-save'), onPressed: () => Navigator.pop(context, _items), child: Text(context.tr('common.save'))),
      ],
    );
  }
}

/// Package Dashboard (Menu 06, MN-7): mở mẫu PACKAGE_DASHBOARD của Reporting Engine; người dùng lưu bản sao để tuỳ chỉnh.
class PackageDashboardScreen extends StatefulWidget {
  const PackageDashboardScreen({super.key});
  @override
  State<PackageDashboardScreen> createState() => _PackageDashboardScreenState();
}

class _PackageDashboardScreenState extends State<PackageDashboardScreen> {
  String? _id;
  Object? _error;
  bool _missing = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await context.read<AppState>().api.get('/analytics/dashboards') as Map;
      final d = (r['items'] as List).cast<Map>().where((x) => x['code'] == 'PACKAGE_DASHBOARD').firstOrNull;
      if (mounted) setState(() => d == null ? _missing = true : _id = d['id'] as String);
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_missing) return Center(child: Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('pkgdash.missing'), key: const Key('pkgdash-missing'))));
    if (_id == null) return LoadingOrError(error: _error, onRetry: _load);
    return DashboardViewScreen(key: ValueKey(_id), id: _id!, backTo: '/procurement-packages');
  }
}

/// Thẻ 1 widget: tiêu đề, menu (định nghĩa chỉ số, xuất CSV, lưu thành báo cáo, xem dạng bảng), biểu đồ, drill-down.
class DashboardWidgetCard extends StatefulWidget {
  const DashboardWidgetCard({
    super.key,
    required this.widgetDef,
    required this.data,
    required this.catalog,
    required this.filters,
    required this.canExport,
    this.editing = false,
    this.onEdit,
    this.onRemove,
  });
  final Map<String, dynamic> widgetDef;
  final Map<String, dynamic>? data;
  final AnalyticsCatalog catalog;
  final List<Map<String, dynamic>> filters;
  final bool canExport;
  final bool editing;
  final VoidCallback? onEdit;
  final VoidCallback? onRemove;

  @override
  State<DashboardWidgetCard> createState() => _DashboardWidgetCardState();
}

class _DashboardWidgetCardState extends State<DashboardWidgetCard> {
  bool _asTable = false;

  Map<String, dynamic> get _query => (widget.widgetDef['query'] as Map).cast<String, dynamic>();

  Future<void> _export() async {
    final api = context.read<AppState>().api;
    final lang = context.read<AppState>().locale.languageCode;
    try {
      final csv = await api.postText('/analytics/export', {..._query, 'filters': widget.filters, 'lang': lang});
      final name = '${_query['dataset']}-${widget.widgetDef['id']}-${isoDate(DateTime.now())}.csv';
      final path = await saveTextFile(name, csv);
      if (mounted) showSnack(context, path == null ? context.tr('an.exported') : context.tr('an.exported_to', {'path': path}));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _saveAsReport() async {
    final lang = context.read<AppState>().locale.languageCode;
    final r = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => _ReportDialog(initialName: pickLabel([widget.widgetDef['title_vi'], widget.widgetDef['title_en']], lang)),
    );
    if (r == null || !mounted) return;
    try {
      await context.read<AppState>().api.post('/analytics/reports', {
        'name': r['name'],
        'schedule': r['schedule'],
        'definition': {..._query, 'filters': widget.filters},
      });
      if (mounted) showSnack(context, context.tr('an.report_saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  void _info() {
    showDialog<void>(
      context: context,
      builder: (_) => MetricInfoDialog(catalog: widget.catalog, query: _query),
    );
  }

  void _drill(List<Map<String, dynamic>> point, String caption) {
    showDialog<void>(
      context: context,
      builder: (_) => DrillDialog(
        dataset: _query['dataset'] as String,
        measure: (_query['measures'] as List).first as String,
        filters: widget.filters,
        point: point,
        caption: caption,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final w = widget.widgetDef;
    final title = pickLabel([w['title_vi'], w['title_en']], lang);
    final data = widget.data;
    Widget body;
    if (data == null) {
      body = const Center(child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2)));
    } else if (data['status'] == 'NO_ACCESS') {
      body = Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.lock_outline, color: Theme.of(context).colorScheme.outline),
            const SizedBox(height: 4),
            Text(context.tr('an.no_access'), textAlign: TextAlign.center, style: const TextStyle(fontSize: 12)),
          ],
        ),
      );
    } else if (data['status'] == 'ERROR') {
      final err = (data['error'] as Map?) ?? const {};
      body = Center(
        child: Text('${err['message'] ?? context.tr('err.generic')}', textAlign: TextAlign.center, style: const TextStyle(fontSize: 12, color: Colors.redAccent)),
      );
    } else {
      final res = QResult((data['result'] as Map).cast<String, dynamic>());
      body = _asTable ? AnalyticsTable(r: res, onPoint: _drill) : AnalyticsChart(chart: w['chart'] as String, result: res, onPoint: _drill);
    }
    final ok = data?['status'] == 'OK';
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 6, 4, 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Tooltip(
                    message: title,
                    child: Text(title, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13), maxLines: 1, overflow: TextOverflow.ellipsis),
                  ),
                ),
                if (widget.editing) ...[
                  IconButton(visualDensity: VisualDensity.compact, iconSize: 18, tooltip: context.tr('common.edit'), onPressed: widget.onEdit, icon: const Icon(Icons.edit_outlined)),
                  IconButton(
                    visualDensity: VisualDensity.compact,
                    iconSize: 18,
                    tooltip: context.tr('an.remove_widget'),
                    onPressed: widget.onRemove,
                    icon: const Icon(Icons.delete_outline),
                  ),
                ],
                PopupMenuButton<String>(
                  iconSize: 18,
                  padding: EdgeInsets.zero,
                  tooltip: context.tr('an.widget_menu'),
                  onSelected: (v) => switch (v) {
                    'info' => _info(),
                    'export' => _export(),
                    'report' => _saveAsReport(),
                    'table' => setState(() => _asTable = !_asTable),
                    'drill' => _drill(const [], title),
                    _ => null,
                  },
                  itemBuilder: (_) => [
                    PopupMenuItem(value: 'info', child: Text(context.tr('an.metric_info'))),
                    if (ok) PopupMenuItem(value: 'drill', child: Text(context.tr('an.view_records'))),
                    if (ok) PopupMenuItem(value: 'table', child: Text(context.tr(_asTable ? 'an.view_chart' : 'an.view_table'))),
                    if (ok && widget.canExport) PopupMenuItem(value: 'export', child: Text(context.tr('an.export_csv'))),
                    if (ok) PopupMenuItem(value: 'report', child: Text(context.tr('an.save_report'))),
                  ],
                ),
              ],
            ),
            Expanded(
              child: Padding(padding: const EdgeInsets.only(right: 8), child: body),
            ),
          ],
        ),
      ),
    );
  }
}

/// Định nghĩa, công thức, nguồn dữ liệu của các chỉ số trong widget (yêu cầu: mọi chỉ số phải truy được định nghĩa).
class MetricInfoDialog extends StatelessWidget {
  const MetricInfoDialog({super.key, required this.catalog, required this.query});
  final AnalyticsCatalog catalog;
  final Map<String, dynamic> query;

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final ds = catalog.datasets[query['dataset']];
    final ms = catalog.measures(query['dataset'] as String).where((m) => (query['measures'] as List).contains(m['key'])).toList();
    final small = TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant);
    return AlertDialog(
      title: Text(context.tr('an.metric_info')),
      content: SizedBox(
        width: 520,
        child: ds == null
            ? Text(context.tr('an.no_access'))
            : ListView(
                shrinkWrap: true,
                children: [
                  Text(pickLabel(ds['label'], lang), style: const TextStyle(fontWeight: FontWeight.w600)),
                  Text('${ds['description'] ?? ''}', style: small),
                  Text('${context.tr('an.source')}: ${ds['source'] ?? ''}', style: small),
                  const Divider(height: 20),
                  for (final m in ms) ...[
                    Text(
                      '${pickLabel(m['label'], lang)}${m['financial'] == true ? ' (${context.tr('an.financial')})' : ''}',
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                    Text('${context.tr('an.definition')}: ${m['definition'] ?? ''}', style: small),
                    Text('${context.tr('an.formula')}: ${m['formula'] ?? ''}', style: small),
                    Text('${context.tr('an.unit')}: ${context.tr('an.unit.${m['unit']}')}', style: small),
                    const SizedBox(height: 10),
                  ],
                  if ((query['filters'] as List?)?.isNotEmpty ?? false)
                    Text('${context.tr('an.widget_filters')}: ${(query['filters'] as List).map((f) => '${f['field']} ${f['op']} ${f['value']}').join('; ')}', style: small),
                ],
              ),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.close')))],
    );
  }
}

/// Drill-down: danh sách hồ sơ gốc của 1 điểm dữ liệu; bấm để mở hồ sơ (PR, công việc, đánh giá KPI).
class DrillDialog extends StatefulWidget {
  const DrillDialog({super.key, required this.dataset, this.measure, required this.filters, required this.point, required this.caption});
  final String dataset;

  /// Chỉ số đang xem: chỉ liệt kê hồ sơ mà chỉ số này tính đến (khớp con số trên biểu đồ).
  final String? measure;
  final List<Map<String, dynamic>> filters;
  final List<Map<String, dynamic>> point;
  final String caption;

  @override
  State<DrillDialog> createState() => _DrillDialogState();
}

class _DrillDialogState extends State<DrillDialog> {
  final List<Map<String, dynamic>> _items = [];
  String? _entity;
  int _total = 0;
  bool _loading = true;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _more();
  }

  Future<void> _more() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final r = await context.read<AppState>().api.post('/analytics/drill', {
        'dataset': widget.dataset,
        if (widget.measure != null) 'measure': widget.measure,
        'filters': widget.filters,
        'point': widget.point,
        'limit': 50,
        'offset': _items.length,
      }) as Map;
      if (!mounted) return;
      setState(() {
        _entity = r['entity'] as String?;
        _total = (r['total'] as num?)?.toInt() ?? 0;
        _items.addAll((r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()));
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  String? _route(Map<String, dynamic> it) => switch (_entity) {
    'pr' => '/prs/${it['id']}',
    'task' => '/tasks?open=${it['id']}',
    'kpi_evaluation' => '/kpi/evaluations/${it['id']}',
    'package' => '/procurement-packages/${it['id']}',
    'plan' => '/plans?open=${it['id']}',
    'ttms' => '/ttms?open=${it['id']}',
    'contract' => '/contracts?open=${it['id']}',
    _ => null,
  };

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.tr('an.drill_title')),
      content: SizedBox(
        width: 640,
        height: 460,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(widget.caption, style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
            const SizedBox(height: 4),
            Text(context.tr('an.drill_total', {'n': _total}), style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
            const Divider(),
            Expanded(
              child: _error != null
                  ? Center(child: Text(context.errorText(_error!)))
                  : ListView.separated(
                      itemCount: _items.length + (_items.length < _total ? 1 : 0),
                      separatorBuilder: (_, _) => const Divider(height: 1),
                      itemBuilder: (context, i) {
                        if (i == _items.length) {
                          return Center(
                            child: TextButton(onPressed: _loading ? null : _more, child: Text(context.tr('an.load_more'))),
                          );
                        }
                        final it = _items[i];
                        final route = _route(it);
                        return ListTile(
                          dense: true,
                          title: Text('${it['code'] ?? ''}', style: const TextStyle(fontWeight: FontWeight.w600)),
                          subtitle: Text('${it['title'] ?? ''}', maxLines: 2, overflow: TextOverflow.ellipsis),
                          trailing: it['status'] == null ? null : StatusChip('${it['status']}', dense: true),
                          onTap: route == null
                              ? null
                              : () {
                                  Navigator.pop(context);
                                  context.go(route);
                                },
                        );
                      },
                    ),
            ),
            if (_loading) const LinearProgressIndicator(),
          ],
        ),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.close')))],
    );
  }
}

/// Thêm bộ lọc chung cho dashboard: chọn trường (chiều của các nguồn dữ liệu trong dashboard), toán tử, giá trị.
class FilterDialog extends StatefulWidget {
  const FilterDialog({super.key, required this.catalog, required this.datasets});
  final AnalyticsCatalog catalog;
  final Set<String> datasets;

  @override
  State<FilterDialog> createState() => _FilterDialogState();
}

class _FilterDialogState extends State<FilterDialog> {
  String? _field;
  String _op = 'eq';
  final _value = TextEditingController();
  final _value2 = TextEditingController();
  final _formKey = GlobalKey<FormState>();

  @override
  void dispose() {
    _value.dispose();
    _value2.dispose();
    super.dispose();
  }

  Map<String, Map<String, dynamic>> get _fields {
    final out = <String, Map<String, dynamic>>{};
    for (final ds in widget.datasets) {
      for (final d in widget.catalog.dims(ds)) {
        out.putIfAbsent(d['key'] as String, () => d);
      }
    }
    return out;
  }

  List<String> _opsFor(String? type) => switch (type) {
    'date' => const ['between', 'gte', 'lte', 'eq'],
    'number' => const ['eq', 'gte', 'lte', 'between'],
    'boolean' => const ['eq'],
    _ => const ['eq', 'neq', 'contains', 'in'],
  };

  Future<void> _pickDate(TextEditingController c) async {
    final now = DateTime.now();
    final d = await showDatePicker(
      context: context,
      initialDate: DateTime.tryParse(c.text) ?? now,
      firstDate: DateTime(2000),
      lastDate: DateTime(now.year + 5, 12, 31),
    );
    if (d != null) setState(() => c.text = isoDate(d));
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final fields = _fields.values.toList()..sort((a, b) => pickLabel(a['label'], lang).compareTo(pickLabel(b['label'], lang)));
    final type = _field == null ? null : _fields[_field]?['type'] as String?;
    final ops = _opsFor(type);
    if (!ops.contains(_op)) _op = ops.first;
    final isDate = type == 'date';
    String? req(String? v) => v == null || v.trim().isEmpty ? context.tr('common.required') : null;
    String? dateV(String? v) => req(v) ?? (RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(v!.trim()) ? null : 'YYYY-MM-DD');
    String? numV(String? v) => req(v) ?? (num.tryParse(v!.trim()) == null ? context.tr('common.invalid') : null);
    final validator = isDate ? dateV : (type == 'number' ? numV : req);
    Widget valueField(TextEditingController c, String label, Key key) => TextFormField(
      key: key,
      controller: c,
      readOnly: isDate,
      onTap: isDate ? () => _pickDate(c) : null,
      decoration: InputDecoration(labelText: label, suffixIcon: isDate ? const Icon(Icons.calendar_today, size: 18) : null),
      validator: validator,
    );
    return AlertDialog(
      title: Text(context.tr('an.add_filter')),
      content: SizedBox(
        width: 420,
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              DropdownButtonFormField<String>(
                key: const Key('flt-field'),
                initialValue: _field,
                isExpanded: true,
                decoration: InputDecoration(labelText: context.tr('an.field')),
                items: [for (final f in fields) DropdownMenuItem(value: f['key'] as String, child: Text(pickLabel(f['label'], lang), overflow: TextOverflow.ellipsis))],
                onChanged: (v) => setState(() {
                  _field = v;
                  _value.clear();
                  _value2.clear();
                }),
                validator: (v) => v == null ? context.tr('common.required') : null,
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                key: ValueKey('flt-op-$type'),
                initialValue: _op,
                decoration: InputDecoration(labelText: context.tr('an.operator')),
                items: [for (final o in ops) DropdownMenuItem(value: o, child: Text(context.tr('an.op.$o')))],
                onChanged: (v) => setState(() => _op = v ?? ops.first),
              ),
              const SizedBox(height: 12),
              if (type == 'boolean')
                DropdownButtonFormField<String>(
                  initialValue: _value.text.isEmpty ? null : _value.text,
                  decoration: InputDecoration(labelText: context.tr('an.value')),
                  items: [
                    DropdownMenuItem(value: 'true', child: Text(context.tr('common.yes'))),
                    DropdownMenuItem(value: 'false', child: Text(context.tr('common.no'))),
                  ],
                  onChanged: (v) => _value.text = v ?? '',
                  validator: req,
                )
              else ...[
                valueField(_value, context.tr(_op == 'between' ? 'an.from' : 'an.value'), const Key('flt-value')),
                if (_op == 'between') ...[const SizedBox(height: 12), valueField(_value2, context.tr('an.to'), const Key('flt-value2'))],
                if (_op == 'in') Padding(padding: const EdgeInsets.only(top: 4), child: Text(context.tr('an.in_hint'), style: const TextStyle(fontSize: 11))),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.cancel'))),
        FilledButton(
          key: const Key('flt-apply'),
          onPressed: () {
            if (!_formKey.currentState!.validate()) return;
            dynamic conv(String s) => type == 'number' ? num.parse(s.trim()) : s.trim();
            final dynamic value = switch (_op) {
              'between' => [conv(_value.text), conv(_value2.text)],
              'in' => _value.text.split(',').map((s) => s.trim()).where((s) => s.isNotEmpty).toList(),
              _ => conv(_value.text),
            };
            Navigator.pop(context, {'field': _field, 'op': _op, 'value': value});
          },
          child: Text(context.tr('an.apply')),
        ),
      ],
    );
  }
}

/// Thêm / sửa widget của dashboard tự tạo: nguồn dữ liệu, loại biểu đồ, chỉ số, chiều (kèm cấp thời gian), Top N, kích thước.
class WidgetEditorDialog extends StatefulWidget {
  const WidgetEditorDialog({super.key, required this.catalog, this.existing, required this.existingIds});
  final AnalyticsCatalog catalog;
  final Map<String, dynamic>? existing;
  final Set<String> existingIds;

  @override
  State<WidgetEditorDialog> createState() => _WidgetEditorDialogState();
}

class _WidgetEditorDialogState extends State<WidgetEditorDialog> {
  final _formKey = GlobalKey<FormState>();
  final _titleVi = TextEditingController();
  final _titleEn = TextEditingController();
  String? _dataset;
  String _chart = 'bar';
  final List<String> _measures = [];
  String? _dim1, _dim2;
  String? _grain1, _grain2;
  int? _top;
  int _w = 6, _h = 4;
  String? _err;

  @override
  void initState() {
    super.initState();
    final e = widget.existing;
    if (e != null) {
      final q = (e['query'] as Map).cast<String, dynamic>();
      _titleVi.text = '${e['title_vi'] ?? ''}';
      _titleEn.text = '${e['title_en'] ?? ''}';
      _dataset = widget.catalog.datasets.containsKey(q['dataset']) ? q['dataset'] as String : null;
      _chart = e['chart'] as String;
      _measures.addAll((q['measures'] as List).cast<String>());
      final dims = ((q['dimensions'] as List?) ?? const []).map((x) => (x as Map).cast<String, dynamic>()).toList();
      if (dims.isNotEmpty) {
        _dim1 = dims[0]['key'] as String;
        _grain1 = dims[0]['grain'] as String?;
      }
      if (dims.length > 1) {
        _dim2 = dims[1]['key'] as String;
        _grain2 = dims[1]['grain'] as String?;
      }
      _top = q['limit'] as int?;
      _w = (e['layout'] as Map)['w'] as int;
      _h = (e['layout'] as Map)['h'] as int;
    }
  }

  @override
  void dispose() {
    _titleVi.dispose();
    _titleEn.dispose();
    super.dispose();
  }

  String _newId() {
    for (var i = 1; ; i++) {
      if (!widget.existingIds.contains('c$i')) return 'c$i';
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final cat = widget.catalog;
    final dsList = cat.datasets.values.toList()..sort((a, b) => pickLabel(a['label'], lang).compareTo(pickLabel(b['label'], lang)));
    final dims = _dataset == null ? <Map<String, dynamic>>[] : cat.dims(_dataset!);
    final measures = _dataset == null ? <Map<String, dynamic>>[] : cat.measures(_dataset!);
    bool isDate(String? k) => dims.any((d) => d['key'] == k && d['type'] == 'date');
    Widget dimPicker(String label, String? value, ValueChanged<String?> onChanged, String? grain, ValueChanged<String?> onGrain, Key key) => Row(
      children: [
        Expanded(
          flex: 3,
          child: DropdownButtonFormField<String?>(
            key: key,
            initialValue: value,
            isExpanded: true,
            decoration: InputDecoration(labelText: label),
            items: [
              DropdownMenuItem<String?>(value: null, child: Text(context.tr('an.none'))),
              for (final d in dims) DropdownMenuItem<String?>(value: d['key'] as String, child: Text(pickLabel(d['label'], lang), overflow: TextOverflow.ellipsis)),
            ],
            onChanged: onChanged,
          ),
        ),
        if (isDate(value)) ...[
          const SizedBox(width: 8),
          Expanded(
            flex: 2,
            child: DropdownButtonFormField<String>(
              key: ValueKey('$key-grain'),
              initialValue: grain ?? 'month',
              decoration: InputDecoration(labelText: context.tr('an.grain')),
              items: [for (final g in cat.grains) DropdownMenuItem(value: g, child: Text(context.tr('an.grain.$g')))],
              onChanged: onGrain,
            ),
          ),
        ],
      ],
    );

    return AlertDialog(
      title: Text(context.tr(widget.existing == null ? 'an.add_widget' : 'an.edit_widget')),
      content: SizedBox(
        width: 560,
        child: Form(
          key: _formKey,
          child: ListView(
            shrinkWrap: true,
            children: [
              TextFormField(
                key: const Key('we-title'),
                controller: _titleVi,
                maxLength: 200,
                decoration: InputDecoration(labelText: context.tr('an.title_vi')),
                validator: (v) => v == null || v.trim().isEmpty ? context.tr('common.required') : null,
              ),
              TextFormField(controller: _titleEn, maxLength: 200, decoration: InputDecoration(labelText: context.tr('an.title_en'))),
              DropdownButtonFormField<String>(
                key: const Key('we-dataset'),
                initialValue: _dataset,
                isExpanded: true,
                decoration: InputDecoration(labelText: context.tr('an.dataset')),
                items: [for (final d in dsList) DropdownMenuItem(value: d['key'] as String, child: Text(pickLabel(d['label'], lang), overflow: TextOverflow.ellipsis))],
                onChanged: (v) => setState(() {
                  _dataset = v;
                  _measures.clear();
                  _dim1 = _dim2 = _grain1 = _grain2 = null;
                }),
                validator: (v) => v == null ? context.tr('common.required') : null,
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                key: const Key('we-chart'),
                initialValue: _chart,
                decoration: InputDecoration(labelText: context.tr('an.chart')),
                items: [for (final c in cat.chartTypes) DropdownMenuItem(value: c, child: Text(context.tr('an.chart.$c')))],
                onChanged: (v) => setState(() => _chart = v ?? 'bar'),
              ),
              const SizedBox(height: 12),
              if (_dataset != null) ...[
                Text(context.tr('an.measures'), style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13)),
                const SizedBox(height: 4),
                Wrap(
                  spacing: 6,
                  runSpacing: 4,
                  children: [
                    for (final m in measures)
                      Tooltip(
                        message: '${m['definition'] ?? ''}',
                        child: FilterChip(
                          label: Text(pickLabel(m['label'], lang), style: const TextStyle(fontSize: 12)),
                          selected: _measures.contains(m['key']),
                          onSelected: (s) => setState(() {
                            if (s && _measures.length < 4) {
                              _measures.add(m['key'] as String);
                            } else {
                              _measures.remove(m['key']);
                            }
                          }),
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 12),
                dimPicker(context.tr('an.dim1'), _dim1, (v) => setState(() => _dim1 = v), _grain1, (g) => setState(() => _grain1 = g), const Key('we-dim1')),
                const SizedBox(height: 12),
                if (_dim1 != null)
                  dimPicker(context.tr('an.dim2'), _dim2, (v) => setState(() => _dim2 = v), _grain2, (g) => setState(() => _grain2 = g), const Key('we-dim2')),
                const SizedBox(height: 12),
              ],
              Row(
                children: [
                  Expanded(
                    child: DropdownButtonFormField<int?>(
                      initialValue: _top,
                      decoration: InputDecoration(labelText: context.tr('an.top')),
                      items: [
                        DropdownMenuItem<int?>(value: null, child: Text(context.tr('common.all'))),
                        for (final n in const [5, 10, 15, 20, 50]) DropdownMenuItem<int?>(value: n, child: Text('Top $n')),
                      ],
                      onChanged: (v) => setState(() => _top = v),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: DropdownButtonFormField<int>(
                      initialValue: _w,
                      decoration: InputDecoration(labelText: context.tr('an.width')),
                      items: [for (final n in const [3, 4, 6, 8, 12]) DropdownMenuItem(value: n, child: Text('$n/12'))],
                      onChanged: (v) => setState(() => _w = v ?? 6),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: DropdownButtonFormField<int>(
                      initialValue: _h,
                      decoration: InputDecoration(labelText: context.tr('an.height')),
                      items: [for (final n in const [2, 3, 4, 5, 6, 8]) DropdownMenuItem(value: n, child: Text('$n'))],
                      onChanged: (v) => setState(() => _h = v ?? 4),
                    ),
                  ),
                ],
              ),
              if (_err != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_err!, style: const TextStyle(color: Colors.redAccent))),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.cancel'))),
        FilledButton(
          key: const Key('we-save'),
          onPressed: () {
            if (!_formKey.currentState!.validate()) return;
            if (_measures.isEmpty) return setState(() => _err = context.tr('an.need_measure'));
            if (_dim2 != null && _dim2 == _dim1 && _grain1 == _grain2) return setState(() => _err = context.tr('an.dup_dim'));
            final dimsOut = [
              if (_dim1 != null) {'key': _dim1, if (isDate(_dim1)) 'grain': _grain1 ?? 'month'},
              if (_dim1 != null && _dim2 != null) {'key': _dim2, if (isDate(_dim2)) 'grain': _grain2 ?? 'month'},
            ];
            final vi = _titleVi.text.trim();
            final en = _titleEn.text.trim().isEmpty ? vi : _titleEn.text.trim();
            final oldQuery = widget.existing == null ? const <String, dynamic>{} : (widget.existing!['query'] as Map).cast<String, dynamic>();
            Navigator.pop(context, {
              'id': widget.existing?['id'] ?? _newId(),
              'title_vi': vi,
              'title_en': en,
              'chart': _chart,
              'query': {
                'dataset': _dataset,
                'measures': List<String>.from(_measures),
                'dimensions': dimsOut,
                // Giữ bộ lọc riêng của widget khi sửa (nếu cùng nguồn dữ liệu)
                if (oldQuery['dataset'] == _dataset && oldQuery['filters'] != null) 'filters': oldQuery['filters'],
                if (_top != null) 'limit': _top,
                if (_top != null) 'sort': [
                  {'field': _measures.first, 'dir': 'desc'},
                ],
              },
              'layout': {'x': 0, 'y': 0, 'w': _w, 'h': _h},
            });
          },
          child: Text(context.tr('common.save')),
        ),
      ],
    );
  }
}

class _ReportDialog extends StatefulWidget {
  const _ReportDialog({required this.initialName, this.initialSchedule = 'NONE', this.editing = false});
  final String initialName;
  final String initialSchedule;
  final bool editing;

  @override
  State<_ReportDialog> createState() => _ReportDialogState();
}

class _ReportDialogState extends State<_ReportDialog> {
  late final _name = TextEditingController(text: widget.initialName);
  late String _schedule = widget.initialSchedule;
  final _formKey = GlobalKey<FormState>();

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.tr(widget.editing ? 'an.edit_report' : 'an.save_report')),
      content: SizedBox(
        width: 420,
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextFormField(
                key: const Key('rp-name'),
                controller: _name,
                maxLength: 200,
                decoration: InputDecoration(labelText: context.tr('an.report_name')),
                validator: (v) => v == null || v.trim().length < 2 ? context.tr('common.required') : null,
              ),
              DropdownButtonFormField<String>(
                key: const Key('rp-schedule'),
                initialValue: _schedule,
                decoration: InputDecoration(labelText: context.tr('an.schedule')),
                items: [for (final s in const ['NONE', 'DAILY', 'WEEKLY', 'MONTHLY']) DropdownMenuItem(value: s, child: Text(context.tr('an.sched.$s')))],
                onChanged: (v) => setState(() => _schedule = v ?? 'NONE'),
              ),
              const SizedBox(height: 8),
              Text(context.tr('an.schedule_hint'), style: const TextStyle(fontSize: 11)),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.cancel'))),
        FilledButton(
          key: const Key('rp-save'),
          onPressed: () {
            if (_formKey.currentState!.validate()) Navigator.pop(context, {'name': _name.text.trim(), 'schedule': _schedule});
          },
          child: Text(context.tr('common.save')),
        ),
      ],
    );
  }
}

// =====================================================================================================================
// Báo cáo tuỳ chỉnh
// =====================================================================================================================

class ReportsScreen extends StatefulWidget {
  const ReportsScreen({super.key});

  @override
  State<ReportsScreen> createState() => _ReportsScreenState();
}

class _ReportsScreenState extends State<ReportsScreen> {
  List<Map<String, dynamic>>? _items;
  AnalyticsCatalog? _catalog;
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
      final res = await Future.wait([_api.get('/analytics/reports'), AnalyticsCatalog.load(_api)]);
      if (!mounted) return;
      setState(() {
        _items = ((res[0] as Map)['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _catalog = res[1] as AnalyticsCatalog;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Map<String, dynamic> r) async {
    try {
      final out = await _api.post('/analytics/reports/${r['id']}/run') as Map;
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (_) => _ResultDialog(title: '${r['name']}', result: QResult((out['result'] as Map).cast<String, dynamic>()), dataset: (r['definition'] as Map)['dataset'] as String),
      );
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _edit(Map<String, dynamic> r) async {
    final res = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => _ReportDialog(initialName: '${r['name']}', initialSchedule: '${r['schedule']}', editing: true),
    );
    if (res == null || !mounted) return;
    try {
      await _api.patch('/analytics/reports/${r['id']}', {'version': r['version'], 'name': res['name'], 'schedule': res['schedule']});
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _delete(Map<String, dynamic> r) async {
    if (!await confirmDialog(context, context.tr('an.delete_report_q', {'name': '${r['name']}'})) || !mounted) return;
    try {
      await _api.delete('/analytics/reports/${r['id']}');
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _runs(Map<String, dynamic> r) async {
    await showDialog<void>(context: context, builder: (_) => _RunsDialog(report: r));
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final lang = context.lang;
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Row(
            children: [
              IconButton(tooltip: context.tr('common.back'), onPressed: () => context.go('/analytics'), icon: const Icon(Icons.arrow_back)),
              Expanded(
                child: Text(context.tr('an.reports'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              ),
            ],
          ),
          Text(context.tr('an.reports_intro'), style: TextStyle(fontSize: 13, color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 12),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('an.no_reports'))),
          for (final r in _items!)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                leading: const Icon(Icons.summarize_outlined),
                title: Text('${r['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                subtitle: Text(
                  [
                    pickLabel(_catalog?.datasets[(r['definition'] as Map)['dataset']]?['label'] ?? (r['definition'] as Map)['dataset'], lang),
                    context.tr('an.sched.${r['schedule']}'),
                    if (r['next_run_at'] != null) context.tr('an.next_run', {'t': formatDateTime('${r['next_run_at']}')}),
                    if (r['last_run_at'] != null) context.tr('an.last_run', {'t': formatDateTime('${r['last_run_at']}')}),
                    if (r['last_row_count'] != null) context.tr('an.rows', {'n': r['last_row_count']}),
                  ].join(' · '),
                  style: const TextStyle(fontSize: 12),
                ),
                trailing: Wrap(
                  children: [
                    IconButton(tooltip: context.tr('an.run_now'), onPressed: () => _run(r), icon: const Icon(Icons.play_arrow)),
                    PopupMenuButton<String>(
                      onSelected: (v) => switch (v) {
                        'runs' => _runs(r),
                        'edit' => _edit(r),
                        'delete' => _delete(r),
                        _ => null,
                      },
                      itemBuilder: (_) => [
                        PopupMenuItem(value: 'runs', child: Text(context.tr('an.run_history'))),
                        PopupMenuItem(value: 'edit', child: Text(context.tr('common.edit'))),
                        PopupMenuItem(value: 'delete', child: Text(context.tr('an.delete'))),
                      ],
                    ),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _ResultDialog extends StatelessWidget {
  const _ResultDialog({required this.title, required this.result, required this.dataset});
  final String title;
  final QResult result;
  final String dataset;

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(title),
      content: SizedBox(
        width: 820,
        height: 480,
        child: AnalyticsTable(
          r: result,
          onPoint: (point, caption) => showDialog<void>(
            context: context,
            builder: (_) => DrillDialog(dataset: dataset, filters: const [], point: point, caption: caption),
          ),
        ),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.close')))],
    );
  }
}

class _RunsDialog extends StatefulWidget {
  const _RunsDialog({required this.report});
  final Map<String, dynamic> report;

  @override
  State<_RunsDialog> createState() => _RunsDialogState();
}

class _RunsDialogState extends State<_RunsDialog> {
  List<Map<String, dynamic>>? _runs;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = await context.read<AppState>().api.get('/analytics/reports/${widget.report['id']}/runs') as Map;
      if (mounted) setState(() => _runs = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _open(Map<String, dynamic> run) async {
    try {
      final d = await context.read<AppState>().api.get('/analytics/reports/${widget.report['id']}/runs/${run['id']}') as Map;
      if (!mounted || d['result'] == null) return;
      await showDialog<void>(
        context: context,
        builder: (_) => _ResultDialog(
          title: '${widget.report['name']} · ${formatDateTime('${run['run_at']}')}',
          result: QResult((d['result'] as Map).cast<String, dynamic>()),
          dataset: (widget.report['definition'] as Map)['dataset'] as String,
        ),
      );
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: Text(context.tr('an.run_history')),
      content: SizedBox(
        width: 520,
        height: 400,
        child: _runs == null
            ? LoadingOrError(error: _error, onRetry: _load)
            : _runs!.isEmpty
            ? Center(child: Text(context.tr('common.empty')))
            : ListView(
                children: [
                  for (final run in _runs!)
                    ListTile(
                      dense: true,
                      leading: Icon(run['error'] == null ? Icons.check_circle_outline : Icons.error_outline, color: run['error'] == null ? Colors.green : Colors.redAccent),
                      title: Text('${formatDateTime('${run['run_at']}')} · ${context.tr('an.trigger.${run['trigger']}')}'),
                      subtitle: Text(run['error'] == null ? context.tr('an.rows', {'n': run['row_count'] ?? 0}) : '${run['error']}', maxLines: 2),
                      onTap: run['error'] == null ? () => _open(run) : null,
                    ),
                ],
              ),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.close')))],
    );
  }
}
