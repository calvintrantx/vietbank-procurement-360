import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import '../widgets/custom_fields_panel.dart';

const taskStatuses = ['todo', 'in_progress', 'blocked', 'done', 'cancelled'];

class TaskListScreen extends StatefulWidget {
  const TaskListScreen({super.key, this.initialQuery = const {}});
  final Map<String, String> initialQuery;

  @override
  State<TaskListScreen> createState() => _TaskListScreenState();
}

class _TaskListScreenState extends State<TaskListScreen> {
  bool _kanban = false;
  bool _mine = false;
  bool _overdue = false;
  final _search = TextEditingController();
  List<Map<String, dynamic>>? _items;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _mine = widget.initialQuery['mine'] == 'true';
    _overdue = widget.initialQuery['overdue'] == 'true';
    _load();
    final open = widget.initialQuery['open'];
    if (open != null) WidgetsBinding.instance.addPostFrameCallback((_) => _openTask(open));
  }

  @override
  void dispose() {
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      _error = null;
      _items = null;
    });
    try {
      final d = await context.read<AppState>().api.get(
        '/tasks',
        query: {'q': _search.text.trim(), if (_mine) 'mine': 'true', if (_overdue) 'overdue': 'true', 'page_size': 500},
      ) as Map;
      if (mounted) setState(() => _items = (d['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _openTask(String id) async {
    final changed = await showDialog<bool>(
      context: context,
      builder: (_) => TaskDetailDialog(id: id),
    );
    if (changed == true) _load();
  }

  Future<void> _quickStatus(Map<String, dynamic> t, String status) async {
    try {
      await context.read<AppState>().api.patch('/tasks/${t['id']}', {'version': t['version'], 'status': status});
      _load();
    } on ApiException catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user!;
    return Padding(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(context.tr('nav.tasks'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
              ),
              if (user.can('task.create'))
                FilledButton.icon(
                  onPressed: () async {
                    final created = await showDialog<bool>(context: context, builder: (_) => const TaskCreateDialog());
                    if (created == true) _load();
                  },
                  icon: const Icon(Icons.add),
                  label: Text(context.tr('task.new')),
                ),
            ],
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              SizedBox(
                width: 260,
                child: TextField(
                  controller: _search,
                  decoration: InputDecoration(
                    hintText: '${context.tr('task.code')}, ${context.tr('task.title')}...',
                    prefixIcon: const Icon(Icons.search, size: 20),
                  ),
                  onSubmitted: (_) => _load(),
                ),
              ),
              FilterChip(
                label: Text(context.tr('task.mine')),
                selected: _mine,
                onSelected: (v) {
                  setState(() => _mine = v);
                  _load();
                },
              ),
              FilterChip(
                label: Text(context.tr('task.overdue')),
                selected: _overdue,
                onSelected: (v) {
                  setState(() => _overdue = v);
                  _load();
                },
              ),
              SegmentedButton<bool>(
                segments: [
                  ButtonSegment(value: false, icon: const Icon(Icons.table_rows_outlined), label: Text(context.tr('common.table'))),
                  ButtonSegment(value: true, icon: const Icon(Icons.view_kanban_outlined), label: Text(context.tr('common.kanban'))),
                ],
                selected: {_kanban},
                onSelectionChanged: (s) => setState(() => _kanban = s.first),
              ),
              IconButton(onPressed: _load, icon: const Icon(Icons.refresh)),
            ],
          ),
          const SizedBox(height: 12),
          Expanded(
            child: _items == null
                ? Card(
                    child: LoadingOrError(error: _error, onRetry: _load),
                  )
                : _kanban
                ? _KanbanBoard(items: _items!, onOpen: _openTask, onMove: _quickStatus)
                : Card(clipBehavior: Clip.antiAlias, child: _table(context)),
          ),
        ],
      ),
    );
  }

  Widget _table(BuildContext context) {
    if (_items!.isEmpty) return Center(child: Text(context.tr('common.empty')));
    return SingleChildScrollView(
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: DataTable(
          showCheckboxColumn: false,
          columns: [
            DataColumn(label: Text(context.tr('task.code'))),
            DataColumn(label: Text(context.tr('task.title'))),
            DataColumn(label: Text(context.tr('task.pr'))),
            DataColumn(label: Text(context.tr('task.status'))),
            DataColumn(label: Text(context.tr('task.assignee'))),
            DataColumn(label: Text(context.tr('task.assigned_date'))),
            DataColumn(label: Text(context.tr('task.deadline'))),
            DataColumn(label: Text(context.tr('task.completed'))),
            DataColumn(label: Text(context.tr('task.progress'))),
          ],
          rows: [
            for (final t in _items!)
              DataRow(
                onSelectChanged: (_) => _openTask(t['id'] as String),
                cells: [
                  DataCell(Text(t['code'] as String, style: const TextStyle(fontWeight: FontWeight.w600))),
                  DataCell(
                    ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 300),
                      child: Text(t['title'] as String, overflow: TextOverflow.ellipsis),
                    ),
                  ),
                  DataCell(Text((t['pr_code'] ?? '—') as String)),
                  DataCell(StatusChip(t['status'] as String, dense: true)),
                  DataCell(Text((t['assignee_name'] ?? '—') as String)),
                  DataCell(Text(formatDate(t['assigned_date'] as String?))),
                  DataCell(
                    Text(
                      formatDate(t['deadline'] as String?),
                      style: TextStyle(
                        color: t['is_overdue'] == true ? Colors.red : null,
                        fontWeight: t['is_overdue'] == true ? FontWeight.w600 : null,
                      ),
                    ),
                  ),
                  DataCell(Text(formatDate(t['completed_date'] as String?))),
                  DataCell(ProgressCell(t['progress'] as int)),
                ],
              ),
          ],
        ),
      ),
    );
  }
}

class _KanbanBoard extends StatelessWidget {
  const _KanbanBoard({required this.items, required this.onOpen, required this.onMove});
  final List<Map<String, dynamic>> items;
  final void Function(String id) onOpen;
  final void Function(Map<String, dynamic> task, String status) onMove;

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final s in taskStatuses)
            DragTarget<Map<String, dynamic>>(
              onWillAcceptWithDetails: (d) => d.data['status'] != s,
              onAcceptWithDetails: (d) => onMove(d.data, s),
              builder: (context, candidate, _) {
                final col = items.where((t) => t['status'] == s).toList();
                return Container(
                  width: 280,
                  margin: const EdgeInsets.only(right: 12),
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: candidate.isNotEmpty
                        ? statusColor(s).withValues(alpha: 0.12)
                        : Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.4),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Row(
                        children: [
                          StatusChip(s, dense: true),
                          const Spacer(),
                          Text('${col.length}', style: const TextStyle(fontWeight: FontWeight.w700)),
                        ],
                      ),
                      const SizedBox(height: 8),
                      for (final t in col)
                        LongPressDraggable<Map<String, dynamic>>(
                          data: t,
                          feedback: Material(
                            elevation: 6,
                            borderRadius: BorderRadius.circular(8),
                            child: SizedBox(width: 260, child: _TaskCard(task: t)),
                          ),
                          childWhenDragging: Opacity(opacity: 0.4, child: _TaskCard(task: t)),
                          child: GestureDetector(
                            onTap: () => onOpen(t['id'] as String),
                            child: _TaskCard(task: t),
                          ),
                        ),
                    ],
                  ),
                );
              },
            ),
        ],
      ),
    );
  }
}

class _TaskCard extends StatelessWidget {
  const _TaskCard({required this.task});
  final Map<String, dynamic> task;

  @override
  Widget build(BuildContext context) {
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: Padding(
        padding: const EdgeInsets.all(10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${task['code']}${task['pr_code'] != null ? ' · ${task['pr_code']}' : ''}',
              style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
            const SizedBox(height: 4),
            Text(
              task['title'] as String,
              style: const TextStyle(fontWeight: FontWeight.w600),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            const SizedBox(height: 6),
            Row(
              children: [
                Icon(Icons.person_outline, size: 14, color: Theme.of(context).colorScheme.onSurfaceVariant),
                const SizedBox(width: 4),
                Expanded(
                  child: Text(
                    (task['assignee_name'] ?? '—') as String,
                    style: const TextStyle(fontSize: 12),
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                Text(
                  formatDate(task['deadline'] as String?),
                  style: TextStyle(fontSize: 12, color: task['is_overdue'] == true ? Colors.red : null),
                ),
              ],
            ),
            const SizedBox(height: 6),
            ProgressCell(task['progress'] as int, width: 240),
          ],
        ),
      ),
    );
  }
}

/// Chi tiết task: cập nhật trạng thái, tiến độ, ngày hoàn thành; checklist; bình luận; subtask.
class TaskDetailDialog extends StatefulWidget {
  const TaskDetailDialog({super.key, required this.id});
  final String id;

  @override
  State<TaskDetailDialog> createState() => _TaskDetailDialogState();
}

class _TaskDetailDialogState extends State<TaskDetailDialog> {
  Map<String, dynamic>? _t;
  Object? _error;
  bool _changed = false;
  final _newItem = TextEditingController();
  final _comment = TextEditingController();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _newItem.dispose();
    _comment.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final t = await context.read<AppState>().api.get('/tasks/${widget.id}');
      if (mounted) setState(() => _t = (t as Map).cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<dynamic> Function(ApiClient api) fn) async {
    try {
      final r = await fn(context.read<AppState>().api);
      _changed = true;
      if (r is Map && r['code'] != null && r['id'] == widget.id) {
        setState(() => _t = r.cast<String, dynamic>());
      } else {
        await _load();
      }
    } on ApiException catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
      if (e.code == 'VERSION_CONFLICT') _load();
    }
  }

  Future<void> _patch(Map<String, dynamic> body) => _run((api) => api.patch('/tasks/${widget.id}', {'version': _t!['version'], ...body}));

  @override
  Widget build(BuildContext context) {
    final t = _t;
    return Dialog(
      insetPadding: const EdgeInsets.all(16),
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 760, maxHeight: 820),
        child: t == null
            ? LoadingOrError(error: _error, onRetry: _load)
            : Column(
                children: [
                  ListTile(
                    title: Text('${t['code']} · ${t['title']}', style: const TextStyle(fontWeight: FontWeight.w700)),
                    subtitle: Text(
                      [
                        if (t['pr_code'] != null) '${context.tr('task.pr')}: ${t['pr_code']}',
                        '${context.tr('task.assignee')}: ${t['assignee_name'] ?? '—'}',
                        if (t['assigned_by_name'] != null) '${context.tr('task.assigned_by')}: ${t['assigned_by_name']}',
                      ].join(' · '),
                    ),
                    trailing: IconButton(icon: const Icon(Icons.close), onPressed: () => Navigator.pop(context, _changed)),
                  ),
                  const Divider(height: 1),
                  Expanded(
                    child: ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        Wrap(
                          spacing: 16,
                          runSpacing: 12,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            SizedBox(
                              width: 200,
                              child: DropdownButtonFormField<String>(
                                key: ValueKey('st-${t['version']}'),
                                initialValue: t['status'] as String,
                                decoration: InputDecoration(labelText: context.tr('task.status')),
                                items: [for (final s in taskStatuses) DropdownMenuItem(value: s, child: Text(context.label(s)))],
                                onChanged: t['can_update'] == true
                                    ? (v) {
                                        if (v != null && v != t['status']) _patch({'status': v});
                                      }
                                    : null,
                              ),
                            ),
                            _info(context.tr('task.assigned_date'), formatDate(t['assigned_date'] as String?)),
                            _info(context.tr('task.deadline'), formatDate(t['deadline'] as String?), danger: t['is_overdue'] == true),
                            _info(context.tr('task.completed'), formatDate(t['completed_date'] as String?)),
                          ],
                        ),
                        const SizedBox(height: 12),
                        CustomFieldsPanel(key: ValueKey('cf-${t['id']}'), entity: 'task', entityId: '${t['id']}'),
                        Row(
                          children: [
                            Text('${context.tr('task.progress')}: '),
                            Expanded(
                              child: _ProgressSlider(
                                key: ValueKey('pg-${t['version']}'),
                                value: t['progress'] as int,
                                enabled: t['can_update'] == true && !['done', 'cancelled'].contains(t['status']),
                                onCommit: (v) => _patch({'progress': v}),
                              ),
                            ),
                          ],
                        ),
                        if ((t['description'] ?? '').toString().isNotEmpty)
                          Padding(padding: const EdgeInsets.only(top: 8), child: Text(t['description'] as String)),
                        const SizedBox(height: 16),
                        Text(context.tr('task.checklist'), style: const TextStyle(fontWeight: FontWeight.w600)),
                        for (final c in (t['checklist'] as List).cast<Map>())
                          CheckboxListTile(
                            dense: true,
                            contentPadding: EdgeInsets.zero,
                            controlAffinity: ListTileControlAffinity.leading,
                            value: c['is_done'] == true,
                            title: Text(c['content'] as String),
                            onChanged: t['can_update'] == true
                                ? (v) => _run((api) => api.patch('/tasks/${widget.id}/checklist/${c['id']}', {'is_done': v}))
                                : null,
                          ),
                        if (t['can_update'] == true)
                          TextField(
                            controller: _newItem,
                            decoration: InputDecoration(hintText: context.tr('task.add_item'), prefixIcon: const Icon(Icons.add, size: 18)),
                            onSubmitted: (v) {
                              if (v.trim().isEmpty) return;
                              _run((api) => api.post('/tasks/${widget.id}/checklist', {'content': v.trim()}));
                              _newItem.clear();
                            },
                          ),
                        if ((t['subtasks'] as List).isNotEmpty) ...[
                          const SizedBox(height: 16),
                          Text(context.tr('task.subtasks'), style: const TextStyle(fontWeight: FontWeight.w600)),
                          for (final s in (t['subtasks'] as List).cast<Map>())
                            ListTile(
                              dense: true,
                              contentPadding: EdgeInsets.zero,
                              title: Text('${s['code']} · ${s['title']}'),
                              trailing: StatusChip(s['status'] as String, dense: true),
                            ),
                        ],
                        const SizedBox(height: 16),
                        Text(context.tr('task.comments'), style: const TextStyle(fontWeight: FontWeight.w600)),
                        for (final c in (t['comments'] as List).cast<Map>())
                          ListTile(
                            dense: true,
                            contentPadding: EdgeInsets.zero,
                            leading: const Icon(Icons.chat_bubble_outline, size: 18),
                            title: Text(c['body'] as String), // hiển thị dạng text thuần (không render HTML) -> chống XSS
                            subtitle: Text('${c['author_name']} · ${formatDateTime(c['created_at'] as String?)}'),
                          ),
                        if (t['can_comment'] == true)
                          TextField(
                            controller: _comment,
                            decoration: InputDecoration(
                              hintText: context.tr('task.add_comment'),
                              suffixIcon: const Icon(Icons.send, size: 18),
                            ),
                            onSubmitted: (v) {
                              if (v.trim().isEmpty) return;
                              _run((api) => api.post('/tasks/${widget.id}/comments', {'body': v.trim()}));
                              _comment.clear();
                            },
                          ),
                        if ((t['deadline_changes'] as List).isNotEmpty) ...[
                          const SizedBox(height: 16),
                          Text(context.tr('pr.deadline_changes'), style: const TextStyle(fontWeight: FontWeight.w600)),
                          for (final d in (t['deadline_changes'] as List).cast<Map>())
                            Text(
                              '• ${formatDate(d['old_deadline'] as String?)} › ${formatDate(d['new_deadline'] as String?)}: ${d['reason']} (${d['changed_by_name']})',
                            ),
                        ],
                      ],
                    ),
                  ),
                  if (t['pr_id'] != null)
                    Padding(
                      padding: const EdgeInsets.all(8),
                      child: Align(
                        alignment: Alignment.centerRight,
                        child: TextButton.icon(
                          onPressed: () {
                            Navigator.pop(context, _changed);
                            context.go('/prs/${t['pr_id']}');
                          },
                          icon: const Icon(Icons.open_in_new, size: 16),
                          label: Text('${context.tr('task.pr')}: ${t['pr_code']}'),
                        ),
                      ),
                    ),
                ],
              ),
      ),
    );
  }

  Widget _info(String label, String value, {bool danger = false}) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(label, style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
      Text(
        value,
        style: TextStyle(fontWeight: FontWeight.w600, color: danger ? Colors.red : null),
      ),
    ],
  );
}

class _ProgressSlider extends StatefulWidget {
  const _ProgressSlider({super.key, required this.value, required this.enabled, required this.onCommit});
  final int value;
  final bool enabled;
  final void Function(int) onCommit;

  @override
  State<_ProgressSlider> createState() => _ProgressSliderState();
}

class _ProgressSliderState extends State<_ProgressSlider> {
  late double _v = widget.value.toDouble();

  @override
  Widget build(BuildContext context) {
    return Row(
      children: [
        Expanded(
          child: Slider(
            value: _v,
            min: 0,
            max: 100,
            divisions: 20,
            label: '${_v.round()}%',
            onChanged: widget.enabled ? (v) => setState(() => _v = v) : null,
            onChangeEnd: widget.enabled ? (v) => widget.onCommit(v.round()) : null,
          ),
        ),
        Text('${_v.round()}%'),
      ],
    );
  }
}

/// Giao việc mới (Manager/Team Lead giao cho người khác; Purchaser tự tạo task cho mình).
class TaskCreateDialog extends StatefulWidget {
  const TaskCreateDialog({super.key});

  @override
  State<TaskCreateDialog> createState() => _TaskCreateDialogState();
}

class _TaskCreateDialogState extends State<TaskCreateDialog> {
  final _form = GlobalKey<FormState>();
  final _title = TextEditingController();
  final _desc = TextEditingController();
  String? _assignee;
  String? _prId;
  String _priority = 'normal';
  DateTime? _deadline;
  List<Map<String, dynamic>> _users = [];
  List<Map<String, dynamic>> _prs = [];
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    final state = context.read<AppState>();
    _assignee = state.user!.id;
    () async {
      try {
        final u = state.user!.can('user.read') ? await state.api.get('/users') as Map : {'items': []};
        final p = state.user!.can('pr.read')
            ? await state.api.get('/prs', query: {'active': 'true', 'page_size': 200}) as Map
            : {'items': []};
        if (!mounted) return;
        setState(() {
          _users = (u['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
          _prs = (p['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        });
      } catch (_) {}
    }();
  }

  @override
  void dispose() {
    _title.dispose();
    _desc.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_form.currentState!.validate()) return;
    setState(() => _saving = true);
    try {
      await context.read<AppState>().api.post('/tasks', {
        'title': _title.text.trim(),
        if (_desc.text.trim().isNotEmpty) 'description': _desc.text.trim(),
        'assignee_id': _assignee,
        'pr_id': _prId,
        'priority': _priority,
        if (_deadline != null) 'deadline': isoDate(_deadline!),
      });
      if (mounted) Navigator.pop(context, true);
    } on ApiException catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final user = context.read<AppState>().user!;
    return AlertDialog(
      title: Text(context.tr('task.new')),
      content: SizedBox(
        width: 520,
        child: Form(
          key: _form,
          child: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextFormField(
                  controller: _title,
                  maxLength: 300,
                  decoration: InputDecoration(labelText: '${context.tr('task.title')} *'),
                  validator: (v) => (v == null || v.trim().length < 3) ? context.tr('common.required') : null,
                ),
                TextFormField(
                  controller: _desc,
                  maxLines: 2,
                  decoration: InputDecoration(labelText: context.tr('pr.description')),
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String?>(
                  initialValue: _assignee,
                  isExpanded: true,
                  decoration: InputDecoration(labelText: context.tr('task.assignee')),
                  items: [
                    if (!_users.any((u) => u['id'] == user.id)) DropdownMenuItem(value: user.id, child: Text(user.fullName)),
                    for (final u in _users)
                      DropdownMenuItem(
                        value: u['id'] as String,
                        child: Text(
                          '${u['full_name']}${u['team_name'] != null ? ' · ${u['team_name']}' : ''}',
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                  ],
                  onChanged: user.can('task.assign') ? (v) => setState(() => _assignee = v) : null,
                ),
                const SizedBox(height: 12),
                DropdownButtonFormField<String?>(
                  initialValue: _prId,
                  isExpanded: true,
                  decoration: InputDecoration(labelText: context.tr('task.pr')),
                  items: [
                    const DropdownMenuItem<String?>(value: null, child: Text('—')),
                    for (final p in _prs)
                      DropdownMenuItem<String?>(
                        value: p['id'] as String,
                        child: Text('${p['code']} · ${p['title']}', overflow: TextOverflow.ellipsis),
                      ),
                  ],
                  onChanged: (v) => setState(() => _prId = v),
                ),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: DropdownButtonFormField<String>(
                        initialValue: _priority,
                        decoration: InputDecoration(labelText: context.tr('pr.priority')),
                        items: [
                          for (final p in const ['low', 'normal', 'high', 'critical'])
                            DropdownMenuItem(value: p, child: Text(context.label(p))),
                        ],
                        onChanged: (v) => setState(() => _priority = v!),
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: InkWell(
                        onTap: () async {
                          final d = await showDatePicker(
                            context: context,
                            initialDate: _deadline ?? DateTime.now(),
                            firstDate: DateTime.now().subtract(const Duration(days: 1)),
                            lastDate: DateTime(2035),
                          );
                          if (d != null) setState(() => _deadline = d);
                        },
                        child: InputDecorator(
                          decoration: InputDecoration(
                            labelText: context.tr('task.deadline'),
                            suffixIcon: const Icon(Icons.calendar_today, size: 18),
                          ),
                          child: Text(_deadline == null ? '—' : formatDate(isoDate(_deadline!))),
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.cancel'))),
        FilledButton(onPressed: _saving ? null : _save, child: Text(context.tr('common.create'))),
      ],
    );
  }
}
