import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import 'common.dart';
import 'forms.dart';

const _itemStatuses = ['MISSING', 'SUBMITTED', 'UNDER_REVIEW', 'ACCEPTED', 'NEED_REVISION', 'WAIVED', 'NOT_APPLICABLE'];
const _decisions = ['ACCEPT', 'ACCEPT_WITH_CONDITIONS', 'RETURN', 'REJECT'];

String _slaTag(String state) => switch (state) {
  'DONE_ON_TIME' => 'COMPLETED',
  'DONE_LATE' || 'OVERDUE' => 'REJECTED',
  'AT_RISK' => 'RETURNED',
  'ON_TRACK' => 'SUBMITTED',
  _ => 'DRAFT',
};

/// Tiếp nhận hồ sơ (checklist, quyết định) và SLA theo mốc của một PR. Mọi quyền đều do backend quyết định;
/// giao diện chỉ ẩn nút theo quyền để tránh thao tác vô ích.
class IntakeSlaPanel extends StatefulWidget {
  const IntakeSlaPanel({super.key, required this.pr, required this.onChanged});
  final Map<String, dynamic> pr;

  /// Nhận PR chi tiết mới nhất sau mỗi thao tác thành công.
  final ValueChanged<Map<String, dynamic>> onChanged;

  @override
  State<IntakeSlaPanel> createState() => _IntakeSlaPanelState();
}

class _IntakeSlaPanelState extends State<IntakeSlaPanel> {
  bool _busy = false;

  String get _id => widget.pr['id'] as String;

  Future<void> _run(Future<dynamic> Function() call) async {
    setState(() => _busy = true);
    try {
      final r = await call();
      if (!mounted) return;
      widget.onChanged((r as Map).cast<String, dynamic>());
      showSnack(context, context.tr('common.saved'));
    } on ApiException catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _setItem(Map<String, dynamic> item, String status) async {
    String? note;
    if (status == 'WAIVED' || status == 'NEED_REVISION') {
      note = await askComment(context, title: context.label(status), required: true);
      if (note == null || !mounted) return;
    }
    final api = context.read<AppState>().api;
    await _run(() => api.patch('/prs/$_id/checklist/${item['id']}', {'status': status, if (note != null && note.isNotEmpty) 'note': note}));
  }

  Future<void> _decide(String decision) async {
    final needText = decision != 'ACCEPT';
    final text = await askComment(context, title: context.label(decision), required: needText);
    if (text == null || !mounted) return;
    final api = context.read<AppState>().api;
    await _run(() => api.post('/prs/$_id/intake-decisions', {
      'decision': decision,
      'version': widget.pr['version'],
      if (text.isNotEmpty) (decision == 'ACCEPT_WITH_CONDITIONS' ? 'conditions' : 'comment'): text,
    }));
  }

  Future<void> _addItem() async {
    final v = await showFormDialog(context, title: context.tr('intake.add_item'), fields: [
      FieldSpec('name', context.tr('intake.item_name'), required: true, maxLength: 300),
      FieldSpec('requirement', context.tr('intake.requirement'), type: FieldType.select, required: true, initial: 'MANDATORY', options: [
        for (final r in ['MANDATORY', 'OPTIONAL', 'CONDITIONAL']) (r, context.label(r)),
      ]),
    ]);
    if (v == null || !mounted) return;
    final api = context.read<AppState>().api;
    await _run(() => api.post('/prs/$_id/checklist', {'name': v['name'], 'requirement': v['requirement']}));
  }

  Future<void> _complete(String code) async {
    final api = context.read<AppState>().api;
    await _run(() => api.post('/prs/$_id/sla/milestones/$code/complete', <String, dynamic>{}));
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user!;
    final canReview = user.can('pr.transition');
    final canEdit = user.can('pr.update') || canReview;
    final intake = widget.pr['intake'] as Map?;
    final items = ((intake?['checklist'] as Map?)?['items'] as List?)?.cast<Map>() ?? const [];
    final latest = intake?['latest_decision'] as Map?;
    final sla = widget.pr['sla'] as Map?;
    final status = widget.pr['status'] as String;
    final open = !['DRAFT', 'CLOSED', 'CANCELLED'].contains(status);
    final isVi = context.watch<AppState>().isVi;

    return Column(
      children: [
        SectionCard(
          title: context.tr('intake.title'),
          trailing: items.isNotEmpty && canReview && open ? TextButton.icon(key: const Key('intake-add'), onPressed: _busy ? null : _addItem, icon: const Icon(Icons.add, size: 18), label: Text(context.tr('intake.add_item'))) : null,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (items.isEmpty) ...[
                Text(context.tr('intake.empty')),
                if (canReview && open)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: FilledButton(
                      key: const Key('intake-init'),
                      onPressed: _busy ? null : () => _run(() => context.read<AppState>().api.post('/prs/$_id/intake/initialize', <String, dynamic>{})),
                      child: Text(context.tr('intake.init')),
                    ),
                  ),
              ] else ...[
                if (latest != null)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Text(
                      '${context.tr('intake.latest')}: ${context.label(latest['decision'] as String)} · ${latest['decided_by_name']}'
                      '${(latest['conditions'] ?? latest['comment']) != null ? ' · ${latest['conditions'] ?? latest['comment']}' : ''}',
                      key: const Key('intake-latest'),
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                  ),
                Text('${context.tr('intake.missing_mandatory')}: ${(intake!['checklist'] as Map)['missing_mandatory']}'),
                const SizedBox(height: 6),
                for (final it in items)
                  ListTile(
                    key: Key('item-${it['id']}'),
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    title: Text(it['name'] as String),
                    subtitle: Text([context.label(it['requirement'] as String), if (it['note'] != null) it['note'].toString()].join(' · ')),
                    leading: Tag(context.label(it['status'] as String), status: _itemTag(it['status'] as String)),
                    trailing: canEdit && open
                        ? PopupMenuButton<String>(
                            key: Key('item-menu-${it['id']}'),
                            enabled: !_busy,
                            icon: const Icon(Icons.more_vert, size: 18),
                            onSelected: (s) => _setItem(it.cast<String, dynamic>(), s),
                            itemBuilder: (_) => [for (final s in _itemStatuses) if (s != it['status']) PopupMenuItem(value: s, child: Text(context.label(s)))],
                          )
                        : null,
                  ),
                if (canReview && open) ...[
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final d in _decisions)
                        (d == 'ACCEPT')
                            ? FilledButton(key: Key('decide-$d'), onPressed: _busy ? null : () => _decide(d), child: Text(context.label(d)))
                            : OutlinedButton(key: Key('decide-$d'), onPressed: _busy ? null : () => _decide(d), child: Text(context.label(d))),
                    ],
                  ),
                ],
              ],
            ],
          ),
        ),
        if (sla != null) ...[
          const SizedBox(height: 12),
          SectionCard(
            title: context.tr('sla.title'),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Wrap(
                  spacing: 24,
                  runSpacing: 6,
                  children: [
                    Text('${context.tr('sla.lead_time')}: ${(sla['summary'] as Map)['total_lead_time_days']}'),
                    Text('${context.tr('sla.target_total')}: ${(sla['summary'] as Map)['target_total_days']}'),
                    Text('${context.tr('sla.compliance')}: ${(sla['summary'] as Map)['compliance_pct'] ?? '—'}${(sla['summary'] as Map)['compliance_pct'] == null ? '' : '%'}'),
                    Text('${context.tr('sla.overdue')}: ${(sla['summary'] as Map)['overdue_count']}'),
                  ],
                ),
                const SizedBox(height: 6),
                for (final m in (sla['milestones'] as List).cast<Map>())
                  ListTile(
                    key: Key('ms-${m['code']}'),
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: Tag(context.label((m['state'] ?? 'NOT_STARTED') as String), status: _slaTag((m['state'] ?? 'NOT_STARTED') as String)),
                    title: Text('${m['seq']}. ${isVi ? m['name_vi'] : m['name_en']}'),
                    subtitle: Text('${context.tr('sla.target')}: ${m['target_days']} · ${context.tr('sla.elapsed')}: ${m['elapsed_days'] ?? 0}'),
                    trailing: canReview && open && m['status'] != 'DONE' && m['status'] != 'SKIPPED'
                        ? TextButton(key: Key('ms-done-${m['code']}'), onPressed: _busy ? null : () => _complete(m['code'] as String), child: Text(context.tr('sla.complete')))
                        : null,
                  ),
              ],
            ),
          ),
        ],
      ],
    );
  }

  String _itemTag(String s) => switch (s) {
    'ACCEPTED' => 'COMPLETED',
    'WAIVED' || 'NOT_APPLICABLE' => 'DRAFT',
    'NEED_REVISION' => 'RETURNED',
    'SUBMITTED' || 'UNDER_REVIEW' => 'SUBMITTED',
    _ => 'REJECTED',
  };
}
