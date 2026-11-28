import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../core/theme.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

const _types = ['PERMANENT', 'TEMPORARY', 'LEAVE_COVER'];

/// Bàn giao / phân công lại và khối lượng công việc (API /assignments).
class AssignmentsScreen extends StatefulWidget {
  const AssignmentsScreen({super.key});

  @override
  State<AssignmentsScreen> createState() => _AssignmentsScreenState();
}

class _AssignmentsScreenState extends State<AssignmentsScreen> {
  List<Map<String, dynamic>>? _handovers;
  List<Map<String, dynamic>> _workload = [];
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  List<Map<String, dynamic>> _rows(Object? v) => (v as List).map((e) => (e as Map).cast<String, dynamic>()).toList();

  Future<void> _load() async {
    setState(() => _error = null);
    final api = context.read<AppState>().api;
    try {
      final h = await api.get('/assignments/handovers') as Map;
      final w = await api.get('/assignments/workload') as Map;
      if (!mounted) return;
      setState(() {
        _handovers = _rows(h['items']);
        _workload = _rows(w['items']);
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _create() async {
    final app = context.read<AppState>();
    List<(String, String)> users;
    try {
      final r = await app.api.get('/users') as Map;
      users = [for (final u in _rows(r['items'])) (u['id'] as String, '${u['full_name']} (${u['username']})')];
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      return;
    }
    if (!mounted) return;
    final v = await showFormDialog(
      context,
      title: context.tr('ho.add'),
      note: context.tr('ho.add.note'),
      fields: [
        FieldSpec('from_user_id', context.tr('ho.from'), type: FieldType.select, required: true, options: users),
        FieldSpec('to_user_id', context.tr('ho.to'), type: FieldType.select, required: true, options: users),
        FieldSpec('assignment_type', context.tr('ho.type'), type: FieldType.select, required: true, initial: 'TEMPORARY', options: [for (final t in _types) (t, context.label(t))]),
        FieldSpec('valid_until', context.tr('ho.valid_until'), type: FieldType.date),
        FieldSpec('reason', context.tr('ho.reason'), type: FieldType.multiline, required: true, maxLength: 1000),
      ],
    );
    if (v == null || !mounted) return;
    if (v['from_user_id'] == v['to_user_id']) {
      showSnack(context, context.tr('ho.same_user'), error: true);
      return;
    }
    if (v['assignment_type'] != 'PERMANENT' && v['valid_until'] == null) {
      showSnack(context, context.tr('ho.need_date'), error: true);
      return;
    }
    try {
      await app.api.post('/assignments/handovers', {
        'from_user_id': v['from_user_id'],
        'to_user_id': v['to_user_id'],
        'assignment_type': v['assignment_type'],
        if (v['assignment_type'] != 'PERMANENT') 'valid_until': v['valid_until'],
        'reason': v['reason'],
        'include_tasks': true,
      });
      if (!mounted) return;
      showSnack(context, context.tr('common.saved'));
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _act(String id, String action) async {
    try {
      await context.read<AppState>().api.post('/assignments/handovers/$id/$action', <String, dynamic>{});
      if (!mounted) return;
      showSnack(context, context.tr('common.saved'));
      await _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_handovers == null) return LoadingOrError(error: _error, onRetry: _load);
    final user = context.watch<AppState>().user!;
    final canAssign = user.can('pr.assign') || user.can('task.assign');
    return DefaultTabController(
      length: 2,
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: Text(context.tr('nav.assignments'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
                if (canAssign) FilledButton.icon(key: const Key('ho-add'), onPressed: _create, icon: const Icon(Icons.swap_horiz, size: 18), label: Text(context.tr('ho.add'))),
              ],
            ),
            TabBar(isScrollable: true, tabs: [Tab(text: context.tr('ho.tab.handovers')), Tab(text: context.tr('ho.tab.workload'))]),
            const SizedBox(height: 8),
            Expanded(
              child: TabBarView(children: [_handoverList(context), _workloadTable(context)]),
            ),
          ],
        ),
      ),
    );
  }

  Widget _handoverList(BuildContext context) {
    if (_handovers!.isEmpty) return Center(child: Text(context.tr('common.empty')));
    final me = context.watch<AppState>().user!.id;
    return ListView(
      children: [
        for (final h in _handovers!)
          Card(
            key: Key('ho-${h['id']}'),
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(child: Text('${h['from_name']} › ${h['to_name']}', style: const TextStyle(fontWeight: FontWeight.w700))),
                      Tag(context.label(h['assignment_type'] as String), status: h['assignment_type'] == 'PERMANENT' ? 'APPROVED' : 'SUBMITTED'),
                      if (h['expired'] == true) ...[const SizedBox(width: 6), Tag(context.tr('ho.expired'), status: 'REJECTED')],
                    ],
                  ),
                  const SizedBox(height: 4),
                  Text('${context.tr('ho.counts', {'pr': '${h['pr_count']}', 'task': '${h['task_count']}'})}'
                      '${h['valid_until'] != null ? ' · ${context.tr('ho.until')} ${formatDate(h['valid_until'] as String?)}' : ''}'),
                  Text(h['reason'] as String, style: Theme.of(context).textTheme.bodySmall),
                  Text(
                    h['acknowledged_at'] != null ? '${context.tr('ho.acked')} ${formatDateTime(h['acknowledged_at'] as String?)}' : context.tr('ho.not_acked'),
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 8,
                    children: [
                      if (h['to_user_id'] == me && h['acknowledged_at'] == null)
                        FilledButton.tonal(key: Key('ho-ack-${h['id']}'), onPressed: () => _act(h['id'] as String, 'acknowledge'), child: Text(context.tr('ho.ack'))),
                      if ((h['active_assignments'] as num) > 0 && h['assignment_type'] != 'PERMANENT')
                        OutlinedButton(key: Key('ho-revert-${h['id']}'), onPressed: () => _act(h['id'] as String, 'revert'), child: Text(context.tr('ho.revert'))),
                    ],
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }

  Color _levelColor(String l) => switch (l) {
    'OVERLOAD' => BrandColors.danger,
    'HIGH' => BrandColors.warning,
    'NORMAL' => BrandColors.success,
    _ => BrandColors.neutral,
  };

  Widget _workloadTable(BuildContext context) {
    if (_workload.isEmpty) return Center(child: Text(context.tr('common.empty')));
    return Card(
      clipBehavior: Clip.antiAlias,
      child: SingleChildScrollView(
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: DataTable(
            columnSpacing: 18,
            columns: [
              DataColumn(label: Text(context.tr('ho.w.person'))),
              const DataColumn(label: Text('Team')),
              DataColumn(label: Text(context.tr('ho.w.pic')), numeric: true),
              DataColumn(label: Text(context.tr('ho.w.backup')), numeric: true),
              DataColumn(label: Text(context.tr('ho.w.tasks')), numeric: true),
              DataColumn(label: Text(context.tr('ho.w.overdue')), numeric: true),
              DataColumn(label: Text(context.tr('ho.w.sla')), numeric: true),
              DataColumn(label: Text(context.tr('ho.w.score')), numeric: true),
              DataColumn(label: Text(context.tr('ho.w.level'))),
            ],
            rows: [
              for (final w in _workload)
                DataRow(cells: [
                  DataCell(Text('${w['full_name']}${w['on_leave'] == true ? ' (${context.tr('ho.w.leave')})' : ''}')),
                  DataCell(Text((w['team_code'] ?? '—').toString())),
                  DataCell(Text('${w['pr_pic_open']}')),
                  DataCell(Text('${w['pr_backup_open']}')),
                  DataCell(Text('${w['tasks_open']}')),
                  DataCell(Text('${(w['pr_overdue'] as num) + (w['tasks_overdue'] as num)}')),
                  DataCell(Text('${(w['sla_overdue'] as num)} / ${(w['sla_at_risk'] as num)}')),
                  DataCell(Text('${w['load_score']}')),
                  DataCell(Text(context.label(w['load_level'] as String), style: TextStyle(color: _levelColor(w['load_level'] as String), fontWeight: FontWeight.w700))),
                ]),
            ],
          ),
        ),
      ),
    );
  }
}
