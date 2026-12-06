import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/file_saver.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../core/theme.dart';
import '../widgets/common.dart';
import '../widgets/documents_panel.dart';
import '../widgets/forms.dart';
import '../widgets/custom_fields_panel.dart';
import '../widgets/intake_sla_panel.dart';

const _mainSequence = [
  'DRAFT',
  'SUBMITTED',
  'RFQ',
  'QUOTATION',
  'EVALUATION',
  'NEGOTIATION',
  'APPROVAL',
  'CONTRACTING',
  'DELIVERY',
  'ACCEPTANCE',
  'PAYMENT',
  'CLOSED',
];
const _needComment = {'return_to_draft', 'reject', 'hold', 'cancel'};

class PrDetailScreen extends StatefulWidget {
  const PrDetailScreen({super.key, required this.id});
  final String id;

  @override
  State<PrDetailScreen> createState() => _PrDetailScreenState();
}

class _PrDetailScreenState extends State<PrDetailScreen> {
  Map<String, dynamic>? _pr;
  List<Map<String, dynamic>> _tasks = [];
  Object? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    final api = context.read<AppState>().api;
    final canTasks = context.read<AppState>().user!.can('task.read');
    try {
      final pr = (await api.get('/prs/${widget.id}') as Map).cast<String, dynamic>();
      List<Map<String, dynamic>> tasks = [];
      if (canTasks) {
        final t = await api.get('/tasks', query: {'pr_id': widget.id, 'page_size': 100}) as Map;
        tasks = (t['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      }
      if (mounted) {
        setState(() {
          _pr = pr;
          _tasks = tasks;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _doAction(String action) async {
    String? comment;
    if (_needComment.contains(action) || action == 'approve') {
      comment = await askComment(context, title: context.label(action), required: _needComment.contains(action));
      if (comment == null || !mounted) return;
    }
    setState(() => _busy = true);
    try {
      final pr = await context.read<AppState>().api.post('/prs/${widget.id}/transitions', {
        'action': action,
        'version': _pr!['version'],
        if (comment != null && comment.isNotEmpty) 'comment': comment,
      });
      if (!mounted) return;
      setState(() => _pr = (pr as Map).cast<String, dynamic>());
      showSnack(context, '${context.label(action)}: ${context.tr('common.saved')}');
    } on ApiException catch (e) {
      if (!mounted) return;
      final detail = e.details is List ? ' (${(e.details as List).join(', ')})' : '';
      showSnack(context, '${context.errorText(e)}$detail', error: true);
      if (e.code == 'VERSION_CONFLICT') _load();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Thêm / xoá dòng hàng của PR chính (PR con lấy dòng bằng cách tách từ PR chính).
  Future<void> _addLine() async {
    final v = await showFormDialog(context, title: context.tr('line.add'), fields: [
      FieldSpec('item_name', context.tr('line.description'), required: true, maxLength: 300),
      FieldSpec('uom', context.tr('line.uom'), required: true, maxLength: 30),
      FieldSpec('quantity', context.tr('line.qty'), type: FieldType.number, required: true),
      FieldSpec('est_unit_price', context.tr('line.unit_price'), type: FieldType.money),
      FieldSpec('oem', context.tr('line.oem'), maxLength: 150),
      FieldSpec('brand', context.tr('line.brand'), maxLength: 150),
      FieldSpec('model', context.tr('line.model'), maxLength: 150),
      FieldSpec('sku', context.tr('line.sku'), maxLength: 100),
      FieldSpec('warranty_term', context.tr('line.warranty_term'), maxLength: 100),
      FieldSpec('specification', context.tr('line.spec'), type: FieldType.multiline, maxLength: 5000),
    ]);
    if (v == null || !mounted) return;
    await _lineCall(() => context.read<AppState>().api.post('/prs/${widget.id}/lines', v));
  }

  Future<void> _deleteLine(Map l) async {
    if (!await confirmDialog(context, '${context.tr('common.delete')}: ${l['item_name']}?') || !mounted) return;
    await _lineCall(() => context.read<AppState>().api.delete('/prs/${widget.id}/lines/${l['id']}'));
  }

  Future<void> _lineCall(Future<dynamic> Function() call) async {
    setState(() => _busy = true);
    try {
      final r = await call();
      if (!mounted) return;
      if (r is Map) setState(() => _pr = r.cast<String, dynamic>());
      showSnack(context, context.tr('common.saved'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Tách PR chính thành PR con (Phase MN-3, REQ-MN-013, AT-MN-09): chọn số lượng theo từng dòng còn lại.
  Future<void> _createChild(Map p) async {
    final lines = ((p['lines'] as List?) ?? const []).cast<Map>()
        .where((l) => (num.tryParse('${l['qty_available'] ?? l['quantity']}') ?? 0) > 0).toList();
    final v = await showFormDialog(context, title: context.tr('pr.child_create'), note: context.tr('pr.child_note'), fields: [
      FieldSpec('title', context.tr('pr.child_title'), required: true, maxLength: 300),
      FieldSpec('budget_amount', context.tr('pr.child_budget'), type: FieldType.money, required: true),
      FieldSpec('split_criteria', context.tr('pr.split_criteria'), type: FieldType.select, initial: 'LINE', options: [
        for (final c in const ['LINE', 'CATEGORY', 'VENDOR', 'DELIVERY', 'DEPARTMENT', 'PACKAGE_TYPE', 'OTHER']) (c, context.tr('pr.split.$c')),
      ]),
      FieldSpec('split_note', context.tr('pr.split_note'), type: FieldType.multiline, maxLength: 500),
      for (final l in lines)
        FieldSpec('q_${l['id']}', context.tr('pr.child_qty', {'line': l['line_no'], 'name': l['item_name'], 'qty': l['qty_available'] ?? l['quantity'], 'uom': l['uom'] ?? ''}),
            type: FieldType.number),
    ]);
    if (v == null || !mounted) return;
    final picked = [
      for (final l in lines)
        if ((num.tryParse(v['q_${l['id']}'] ?? '') ?? 0) > 0) {'source_line_id': l['id'], 'quantity': v['q_${l['id']}']},
    ];
    if (picked.isEmpty) {
      showSnack(context, context.tr('pr.child_no_lines'), error: true);
      return;
    }
    setState(() => _busy = true);
    try {
      final r = await context.read<AppState>().api.post('/prs/${widget.id}/children', {
        'title': v['title'],
        'budget_amount': v['budget_amount'],
        if (v['split_criteria'] != null) 'split_criteria': v['split_criteria'],
        if ((v['split_note'] ?? '').isNotEmpty) 'split_note': v['split_note'],
        'lines': picked,
      }) as Map;
      if (!mounted) return;
      showSnack(context, '${context.tr('pr.child_create')}: ${r['code']}');
      context.go('/prs/${r['id']}');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _printSheet(Map p) async {
    try {
      final bytes = await context.read<AppState>().api.getBytes('/prs/${widget.id}/approval-sheet');
      final name = 'phieu-trinh-ky-${(p['code'] as String).replaceAll(RegExp(r'[^A-Za-z0-9-]'), '_')}.pdf';
      final path = await saveBytesFile(name, bytes);
      if (mounted) showSnack(context, path == null ? context.tr('sheet.saved') : context.tr('sheet.saved_to', {'path': path}));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_pr == null) return LoadingOrError(error: _error, onRetry: _load);
    final p = _pr!;
    final lang = context.lang;
    final masked = (p['masked_fields'] as List).contains('budget_amount');
    final actions = (p['allowed_actions'] as List).cast<String>();
    final wide = MediaQuery.sizeOf(context).width >= 1100;

    final intakeSla = IntakeSlaPanel(pr: p, onChanged: (n) => setState(() => _pr = n));

    final customFields = CustomFieldsPanel(key: ValueKey('cf-${widget.id}'), entity: 'pr', entityId: widget.id);
    final docs = DocumentsPanel(entity: 'pr', entityId: widget.id, canUpload: p['can_update'] == true || p['can_transition'] == true);
    final info = SectionCard(
      title: context.tr('nav.prs'),
      trailing: p['can_update'] == true && !['CLOSED', 'CANCELLED'].contains(p['status'])
          ? TextButton.icon(
              onPressed: () => context.go('/prs/${widget.id}/edit'),
              icon: const Icon(Icons.edit_outlined, size: 18),
              label: Text(context.tr('common.edit')),
            )
          : null,
      child: Wrap(
        spacing: 24,
        runSpacing: 14,
        children: [
          _field(context.tr('pr.type'), Text(context.label(p['pr_type'] as String))),
          _field(context.tr('pr.expense'), Text(p['expense_type'] as String)),
          _field(context.tr('pr.priority'), PriorityDot(p['priority'] as String)),
          _field(context.tr('pr.category'), Text(((lang == 'vi' ? p['category_name'] : p['category_name_en']) ?? '—') as String)),
          _field(context.tr('pr.package_type'), Text(() {
            final code = p['package_type'] as String?;
            if (code == null) return '—';
            final row = context.read<AppState>().masterList('package_types').where((r) => r['code'] == code).firstOrNull;
            return row == null ? code : context.read<AppState>().localName(row);
          }())),
          _field(context.tr('pr.department'), Text(((lang == 'vi' ? p['department_name'] : p['department_name_en']) ?? '—') as String)),
          _field(context.tr('pr.project'), Text((p['project_name'] ?? '—') as String)),
          _field(
            context.tr('pr.budget'),
            MaskedValue(text: formatMoney(p['budget_amount'] as String?, p['currency'] as String, lang), masked: masked),
          ),
          _field(
            context.tr('pr.budget_vnd'),
            MaskedValue(text: formatMoney(p['budget_amount_vnd'] as String?, 'VND', lang), masked: masked),
          ),
          _field(context.tr('pr.requester'), Text((p['requester_name'] ?? '—') as String)),
          _field(context.tr('pr.pic'), Text((p['pic_name'] ?? '—') as String)),
          _field(context.tr('pr.backup_pic'), Text((p['backup_pic_name'] ?? '—') as String)),
          _field(context.tr('pr.received'), Text(formatDate(p['received_date'] as String?))),
          _field(
            context.tr('pr.deadline'),
            Text(
              formatDate(p['deadline'] as String?),
              style: TextStyle(color: p['is_overdue'] == true ? Colors.red : null, fontWeight: FontWeight.w600),
            ),
          ),
          _field(context.tr('pr.progress'), ProgressCell(p['progress'] as int, width: 140)),
          _field(context.tr('pr.delay_resp'), Text(context.label(p['delay_responsibility'] as String?))),
          SizedBox(width: 520, child: _field(context.tr('pr.delay_reason'), Text((p['delay_reason'] ?? '—') as String))),
          SizedBox(width: 520, child: _field(context.tr('pr.description'), Text((p['description'] ?? '—') as String))),
          if (p['cancel_reason'] != null)
            SizedBox(width: 520, child: _field(context.tr('common.reason'), Text(p['cancel_reason'] as String))),
        ],
      ),
    );

    final record = SectionCard(
      title: context.tr('pr.record'),
      child: Wrap(
        spacing: 24,
        runSpacing: 14,
        children: [
          _field(context.tr('pr.code_internal'), Text(p['code'] as String)),
          _field(context.tr('pr.pr_no'), Text((p['pr_no'] ?? '—') as String, key: const Key('pr-detail-prno'))),
          _field(
            context.tr('pr.ttns'),
            p['ttns_id'] == null
                ? Text((p['ttns_ref'] ?? '—') as String)
                : InkWell(
                    key: const Key('pr-detail-ttns'),
                    onTap: () => context.go('/ttns?id=${p['ttns_id']}'),
                    child: Text('${p['ttns_no']} › ${context.tr('ttns.st.${p['ttns_status']}')}',
                        style: TextStyle(color: Theme.of(context).colorScheme.primary)),
                  ),
          ),
          _field(context.tr('pr.budget_code'), Text((p['budget_code'] ?? '—') as String)),
          _field(context.tr('pr.beneficiary'), Text((p['beneficiary_department_name'] ?? '—') as String)),
          _field(context.tr('pr.technical_owner'), Text((p['technical_owner_name'] ?? '—') as String)),
          _field(context.tr('pr.business_owner'), Text((p['business_owner_name'] ?? '—') as String)),
          _field(context.tr('pr.contact_name'),
              Text([p['contact_name'], p['contact_phone'], p['contact_email']].where((x) => x != null && '$x'.isNotEmpty).join(' · ').ifEmpty('—'))),
          if (p['parent_id'] != null) ...[
            _field(
              context.tr('pr.parent'),
              InkWell(
                onTap: () => context.go('/prs/${p['parent_id']}'),
                child: Text((p['parent_code'] ?? '—') as String, style: TextStyle(color: Theme.of(context).colorScheme.primary)),
              ),
            ),
            _field(context.tr('pr.split_criteria'),
                Text(p['split_criteria'] == null ? '—' : context.tr('pr.split.${p['split_criteria']}'), key: const Key('pr-detail-split'))),
            if (p['split_note'] != null) SizedBox(width: 520, child: _field(context.tr('pr.split_note'), Text(p['split_note'] as String))),
            SizedBox(
              width: 760,
              child: Row(
                children: [
                  const Icon(Icons.link, size: 16),
                  const SizedBox(width: 6),
                  Expanded(child: Text(context.tr('pr.inherited_hint'), style: Theme.of(context).textTheme.bodySmall)),
                ],
              ),
            ),
          ],
          if (p['children_progress'] != null)
            _field(context.tr('pr.children_progress'), Text('${p['children_progress']}%', key: const Key('pr-detail-rollup'))),
        ],
      ),
    );

    final lineRows = ((p['lines'] as List?) ?? const []).cast<Map>();
    final childRows = ((p['children'] as List?) ?? const []).cast<Map>();
    final canEditLines = p['can_split'] == true && p['parent_id'] == null && !['CLOSED', 'CANCELLED'].contains(p['status']);
    final canSplit = canEditLines && lineRows.isNotEmpty;
    final linesCard = SectionCard(
      title: context.tr('pr.lines'),
      trailing: canEditLines
          ? Wrap(spacing: 4, children: [
              TextButton.icon(
                key: const Key('pr-line-add'),
                onPressed: _busy ? null : _addLine,
                icon: const Icon(Icons.add, size: 18),
                label: Text(context.tr('line.add')),
              ),
              if (canSplit)
                TextButton.icon(
                  key: const Key('pr-child-create'),
                  onPressed: _busy ? null : () => _createChild(p),
                  icon: const Icon(Icons.call_split, size: 18),
                  label: Text(context.tr('pr.child_create')),
                ),
            ])
          : null,
      child: lineRows.isEmpty && childRows.isEmpty
          ? Text(context.tr('common.empty'))
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                for (final l in lineRows)
                  ListTile(
                    key: Key('pr-line-${l['line_no']}'),
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: CircleAvatar(radius: 12, child: Text('${l['line_no']}', style: const TextStyle(fontSize: 11))),
                    trailing: canEditLines && !_busy
                        ? IconButton(key: Key('pr-line-del-${l['line_no']}'), tooltip: context.tr('common.delete'), icon: const Icon(Icons.delete_outline, size: 18), onPressed: () => _deleteLine(l))
                        : null,
                    title: Text('${l['item_name']} · ${l['quantity']} ${l['uom']}'),
                    subtitle: Text([
                      for (final k in const ['oem', 'brand', 'model', 'sku'])
                        if (l[k] != null && '${l[k]}'.isNotEmpty) '${context.tr('line.$k')}: ${l[k]}',
                      for (final k in const ['license_term', 'warranty_term', 'support_term'])
                        if (l[k] != null && '${l[k]}'.isNotEmpty) '${context.tr('line.$k')}: ${l[k]}',
                    ].join(' · ').ifEmpty((l['specification'] ?? '') as String)),
                  ),
                if (childRows.isNotEmpty) ...[
                  const Divider(),
                  Text(context.tr('pr.children'), style: Theme.of(context).textTheme.titleSmall),
                  for (final c in childRows)
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      leading: const Icon(Icons.subdirectory_arrow_right, size: 18),
                      title: Text(c['hidden'] == true ? '${c['code']}' : '${c['code']} · ${c['title']}'),
                      trailing: SizedBox(width: 160, child: ProgressCell((c['progress'] ?? 0) as int, width: 100)),
                      onTap: c['id'] == null ? null : () => context.go('/prs/${c['id']}'),
                    ),
                ],
              ],
            ),
    );

    final approvals = SectionCard(
      title: context.tr('pr.approvals'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Align(
            alignment: Alignment.centerRight,
            child: OutlinedButton.icon(
              key: const Key('print-approval-sheet'),
              onPressed: () => _printSheet(p),
              icon: const Icon(Icons.print_outlined, size: 18),
              label: Text(context.tr('sheet.print')),
            ),
          ),
          (p['approvals'] as List).isEmpty
          ? Text(context.tr('common.empty'))
          : Column(
              children: [
                for (final a in (p['approvals'] as List).cast<Map>())
                  ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(
                      a['status'] == 'approved'
                          ? Icons.check_circle
                          : a['status'] == 'rejected'
                          ? Icons.cancel
                          : a['status'] == 'pending'
                          ? Icons.hourglass_top
                          : Icons.remove_circle_outline,
                      color: statusColor(
                        a['status'] == 'approved'
                            ? 'done'
                            : a['status'] == 'rejected'
                            ? 'cancelled'
                            : a['status'] == 'pending'
                            ? 'ON_HOLD'
                            : 'DRAFT',
                      ),
                    ),
                    title: Text(
                      '${context.tr('pr.round')} ${a['round_no']} · ${a['level_name'] ?? '${context.tr('pr.step')} ${a['step_no']}'}: ${context.label(a['required_role_code'] as String)}',
                    ),
                    subtitle: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text([context.label(a['status'] as String), a['comment']].whereType<String>().join(' · ')),
                        if (a['status'] == 'approved' || a['status'] == 'rejected')
                          Container(
                            key: Key('stamp-${a['step_no']}'),
                            margin: const EdgeInsets.only(top: 4),
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                            decoration: BoxDecoration(
                              border: Border.all(color: a['status'] == 'approved' ? const Color(0xFF1B6E2F) : const Color(0xFFA31515), width: 1.5),
                              borderRadius: BorderRadius.circular(4),
                            ),
                            child: Text(
                              '${context.tr(a['status'] == 'approved' ? 'sheet.stamp_approved' : 'sheet.stamp_rejected')} · ${a['approver_name'] ?? ''} · ${formatDateTime(a['decided_at'] as String?)}',
                              style: TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                                color: a['status'] == 'approved' ? const Color(0xFF1B6E2F) : const Color(0xFFA31515),
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
              ],
            ),
        ],
      ),
    );

    final history = SectionCard(
      title: context.tr('pr.history'),
      child: Column(
        children: [
          for (final h in (p['history'] as List).cast<Map>().reversed)
            ListTile(
              dense: true,
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.history, size: 18),
              title: Text(
                '${context.label(h['action'] as String)}: ${h['from_status'] == null ? '' : '${context.label(h['from_status'] as String)} › '}${context.label(h['to_status'] as String)}',
              ),
              subtitle: Text([h['actor_name'], formatDateTime(h['created_at'] as String?), h['comment']].whereType<String>().join(' · ')),
            ),
          if ((p['deadline_changes'] as List).isNotEmpty) ...[
            const Divider(),
            Align(
              alignment: Alignment.centerLeft,
              child: Text(context.tr('pr.deadline_changes'), style: const TextStyle(fontWeight: FontWeight.w600)),
            ),
            for (final d in (p['deadline_changes'] as List).cast<Map>())
              ListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.event_repeat, size: 18),
                title: Text('${formatDate(d['old_deadline'] as String?)} › ${formatDate(d['new_deadline'] as String?)}'),
                subtitle: Text('${d['reason']} · ${d['changed_by_name']} · ${formatDateTime(d['changed_at'] as String?)}'),
              ),
          ],
        ],
      ),
    );

    final tasks = SectionCard(
      title: context.tr('pr.tasks'),
      child: _tasks.isEmpty
          ? Text(context.tr('common.empty'))
          : Column(
              children: [
                for (final t in _tasks)
                  ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    onTap: () => context.go('/tasks?open=${t['id']}'),
                    title: Text('${t['code']} · ${t['title']}'),
                    subtitle: Text(
                      '${t['assignee_name'] ?? '—'} · ${context.tr('task.deadline')}: ${formatDate(t['deadline'] as String?)}',
                    ),
                    trailing: StatusChip(t['status'] as String, dense: true),
                  ),
              ],
            ),
    );

    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        Row(
          children: [
            IconButton(onPressed: () => context.go('/prs'), icon: const Icon(Icons.arrow_back)),
            const SizedBox(width: 4),
            if (p['is_confidential'] == true)
              Tooltip(
                message: context.tr('pr.confidential'),
                child: const Padding(
                  padding: EdgeInsets.only(right: 6),
                  child: Icon(Icons.shield_outlined, color: Colors.redAccent),
                ),
              ),
            Expanded(
              child: Text(
                '${p['code']} · ${p['title']}',
                style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
              ),
            ),
            StatusChip(p['status'] as String),
          ],
        ),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('pr.workflow'),
          child: _WorkflowBar(status: p['status'] as String, heldFrom: p['held_from_status'] as String?),
        ),
        if (actions.isNotEmpty) ...[
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final a in actions)
                a == 'reject' || a == 'cancel'
                    ? OutlinedButton(
                        onPressed: _busy ? null : () => _doAction(a),
                        style: OutlinedButton.styleFrom(foregroundColor: BrandColors.danger),
                        child: Text(context.label(a)),
                      )
                    : FilledButton(onPressed: _busy ? null : () => _doAction(a), child: Text(context.label(a))),
            ],
          ),
        ],
        const SizedBox(height: 12),
        if (wide)
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(flex: 3, child: Column(children: [info, const SizedBox(height: 12), record, const SizedBox(height: 12), linesCard, const SizedBox(height: 12), customFields, intakeSla, const SizedBox(height: 12), docs, const SizedBox(height: 12), tasks])),
              const SizedBox(width: 12),
              Expanded(flex: 2, child: Column(children: [approvals, const SizedBox(height: 12), history])),
            ],
          )
        else ...[
          info,
          const SizedBox(height: 12),
          record,
          const SizedBox(height: 12),
          linesCard,
          const SizedBox(height: 12),
          customFields,
          intakeSla,
          const SizedBox(height: 12),
          approvals,
          const SizedBox(height: 12),
          docs,
          const SizedBox(height: 12),
          tasks,
          const SizedBox(height: 12),
          history,
        ],
      ],
    );
  }

  Widget _field(String label, Widget value) {
    return SizedBox(
      width: 240,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(label, style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
          const SizedBox(height: 4),
          DefaultTextStyle.merge(style: const TextStyle(fontSize: 14), child: value),
        ],
      ),
    );
  }
}

class _WorkflowBar extends StatelessWidget {
  const _WorkflowBar({required this.status, this.heldFrom});
  final String status;
  final String? heldFrom;

  @override
  Widget build(BuildContext context) {
    final effective = status == 'ON_HOLD' ? (heldFrom ?? 'DRAFT') : status;
    final idx = _mainSequence.indexOf(effective);
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          for (var i = 0; i < _mainSequence.length; i++) ...[
            Column(
              children: [
                CircleAvatar(
                  radius: 13,
                  backgroundColor: status == 'CANCELLED'
                      ? Colors.grey.shade400
                      : i < idx || status == 'CLOSED'
                      ? BrandColors.success
                      : i == idx
                      ? (status == 'ON_HOLD' ? BrandColors.warning : Theme.of(context).colorScheme.primary)
                      : Colors.grey.shade300,
                  child: i < idx || status == 'CLOSED'
                      ? const Icon(Icons.check, size: 14, color: Colors.white)
                      : Text('${i + 1}', style: TextStyle(fontSize: 11, color: i == idx ? Colors.white : Colors.black54)),
                ),
                const SizedBox(height: 4),
                SizedBox(
                  width: 86,
                  child: Text(
                    context.label(_mainSequence[i]),
                    textAlign: TextAlign.center,
                    style: TextStyle(fontSize: 11, fontWeight: i == idx ? FontWeight.w700 : null),
                  ),
                ),
              ],
            ),
            if (i < _mainSequence.length - 1)
              Container(
                width: 18,
                height: 2,
                margin: const EdgeInsets.only(bottom: 22),
                color: i < idx ? BrandColors.success : Colors.grey.shade300,
              ),
          ],
        ],
      ),
    );
  }
}

extension _IfEmpty on String {
  String ifEmpty(String fallback) => isEmpty ? fallback : this;
}
