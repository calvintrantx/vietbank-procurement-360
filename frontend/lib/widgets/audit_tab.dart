import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import 'common.dart';

/// Nhật ký kiểm toán (chỉ đọc) + kiểm tra chuỗi hash. Cần quyền audit.read.
class AuditTab extends StatefulWidget {
  const AuditTab({super.key});

  @override
  State<AuditTab> createState() => _AuditTabState();
}

class _AuditTabState extends State<AuditTab> {
  static const _pageSize = 25;
  List<Map<String, dynamic>>? _items;
  int _total = 0;
  int _page = 1;
  Object? _error;
  final _entity = TextEditingController();
  final _action = TextEditingController();
  String? _verifyMsg;
  bool? _verifyOk;
  bool _verifying = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _entity.dispose();
    _action.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await context.read<AppState>().api.get('/audit-logs', query: {
        'page': '$_page',
        'page_size': '$_pageSize',
        if (_entity.text.trim().isNotEmpty) 'entity': _entity.text.trim(),
        if (_action.text.trim().isNotEmpty) 'action': _action.text.trim(),
      }) as Map;
      if (!mounted) return;
      setState(() {
        _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _total = (r['total'] as num).toInt();
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _verify() async {
    setState(() => _verifying = true);
    try {
      final r = await context.read<AppState>().api.get('/audit-logs/verify') as Map;
      if (!mounted) return;
      final ok = r['valid'] == true;
      setState(() {
        _verifyOk = ok;
        _verifyMsg = ok
            ? context.tr('audit.verify.ok', {'n': '${r['checked']}'})
            : context.tr('audit.verify.bad', {'id': '${r['brokenAtId']}', 'n': '${r['checked']}'});
      });
    } catch (e) {
      if (mounted) setState(() { _verifyOk = false; _verifyMsg = '$e'; });
    } finally {
      if (mounted) setState(() => _verifying = false);
    }
  }

  void _search() {
    _page = 1;
    _load();
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final pages = (_total / _pageSize).ceil().clamp(1, 1 << 30);
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 8,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            SizedBox(width: 170, child: TextField(key: const Key('audit-entity'), controller: _entity, decoration: InputDecoration(labelText: context.tr('audit.entity'), isDense: true), onSubmitted: (_) => _search())),
            SizedBox(width: 170, child: TextField(key: const Key('audit-action'), controller: _action, decoration: InputDecoration(labelText: context.tr('audit.action'), isDense: true), onSubmitted: (_) => _search())),
            OutlinedButton.icon(key: const Key('audit-search'), onPressed: _search, icon: const Icon(Icons.search, size: 18), label: Text(context.tr('common.search'))),
            FilledButton.tonalIcon(key: const Key('audit-verify'), onPressed: _verifying ? null : _verify, icon: const Icon(Icons.verified_user_outlined, size: 18), label: Text(context.tr('audit.verify'))),
            if (_verifyMsg != null)
              Text(_verifyMsg!, key: const Key('audit-verify-result'), style: TextStyle(color: _verifyOk == true ? Colors.green.shade700 : scheme.error, fontWeight: FontWeight.w600)),
          ],
        ),
        const SizedBox(height: 8),
        Expanded(
          child: Card(
            clipBehavior: Clip.antiAlias,
            child: SingleChildScrollView(
              child: SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: DataTable(
                  columnSpacing: 18,
                  columns: [
                    DataColumn(label: Text(context.tr('audit.time'))),
                    DataColumn(label: Text(context.tr('audit.actor'))),
                    DataColumn(label: Text(context.tr('audit.action'))),
                    DataColumn(label: Text(context.tr('audit.entity'))),
                    const DataColumn(label: Text('ID')),
                    const DataColumn(label: Text('IP')),
                  ],
                  rows: [
                    for (final a in _items!)
                      DataRow(cells: [
                        DataCell(Text(formatDateTime(a['occurred_at'] as String?))),
                        DataCell(Text((a['actor_username'] ?? '—').toString())),
                        DataCell(Text(a['action'].toString())),
                        DataCell(Text(a['entity'].toString())),
                        DataCell(Text((a['entity_id'] ?? '').toString(), overflow: TextOverflow.ellipsis)),
                        DataCell(Text((a['ip'] ?? '').toString())),
                      ]),
                  ],
                ),
              ),
            ),
          ),
        ),
        Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            Text('${context.tr('audit.total')}: $_total'),
            IconButton(key: const Key('audit-prev'), onPressed: _page > 1 ? () { _page--; _load(); } : null, icon: const Icon(Icons.chevron_left)),
            Text('$_page / $pages'),
            IconButton(key: const Key('audit-next'), onPressed: _page < pages ? () { _page++; _load(); } : null, icon: const Icon(Icons.chevron_right)),
          ],
        ),
      ],
    );
  }
}
