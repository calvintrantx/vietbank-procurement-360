import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import 'common.dart';
import 'forms.dart';

const _forbiddenRoles = {'ADMIN', 'GUEST', 'AUDITOR', 'REQUESTOR'};

/// Cấu hình Approval Matrix (mặc định 5 cấp). Maker (master.manage) soạn và gửi đề xuất;
/// Checker (master.approve_config) khác người duyệt thì thay đổi mới có hiệu lực.
class ApprovalMatrixTab extends StatefulWidget {
  const ApprovalMatrixTab({super.key});

  @override
  State<ApprovalMatrixTab> createState() => _ApprovalMatrixTabState();
}

class _ApprovalMatrixTabState extends State<ApprovalMatrixTab> {
  List<Map<String, dynamic>>? _draft;
  List<Map<String, dynamic>> _proposals = [];
  List<Map> _users = [];
  List<Map> _roles = [];
  Object? _error;
  bool _dirty = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    final api = context.read<AppState>().api;
    try {
      final m = await api.get('/master/approval-matrix') as Map;
      final p = await api.get('/master/approval-matrix/proposals') as Map;
      List<Map> users = [];
      List<Map> roles = [];
      try {
        users = ((await api.get('/users') as Map)['items'] as List).cast<Map>();
        roles = ((await api.get('/roles') as Map)['roles'] as List).cast<Map>();
      } catch (_) {}
      if (!mounted) return;
      setState(() {
        _draft = (m['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _proposals = (p['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _users = users;
        _roles = roles;
        _dirty = false;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  List<(String, String)> get _roleOptions => [
        for (final r in _roles)
          if (!_forbiddenRoles.contains(r['code'])) (r['code'] as String, '${r['code']} - ${context.read<AppState>().localName(r.cast<String, dynamic>())}'),
      ];

  String _bandKey(Map r) => '${r['pr_type'] ?? ''}|${r['min_amount_vnd']}|${r['max_amount_vnd'] ?? ''}';

  Map<String, List<Map<String, dynamic>>> _bands() {
    final out = <String, List<Map<String, dynamic>>>{};
    for (final r in _draft!) {
      out.putIfAbsent(_bandKey(r), () => []).add(r);
    }
    for (final v in out.values) {
      v.sort((a, b) => (a['step_no'] as num).compareTo(b['step_no'] as num));
    }
    return out;
  }

  Future<void> _editLevel(Map<String, dynamic> row, List<Map<String, dynamic>> band) async {
    final holders = [
      ('', context.tr('matrix.any_holder')),
      for (final u in _users)
        if ((u['roles'] as List).contains(row['required_role_code'])) (u['id'] as String, '${u['full_name']} (${u['username']})'),
    ];
    final r = await showFormDialog(context, title: context.tr('matrix.edit_level'), fields: [
      FieldSpec('level_name', context.tr('matrix.level_name'), initial: row['level_name'] as String?, maxLength: 100),
      FieldSpec('role', context.tr('users.roles'), type: FieldType.select, required: true, initial: row['required_role_code'] as String, options: _roleOptions),
      FieldSpec('user', context.tr('matrix.approver'), type: FieldType.select, initial: (row['approver_user_id'] as String?) ?? '', options: holders,
          hint: context.tr('matrix.approver_hint')),
    ]);
    if (r == null) return;
    setState(() {
      final roleChanged = r['role'] != row['required_role_code'];
      row['level_name'] = r['level_name'];
      row['required_role_code'] = r['role'];
      row['approver_user_id'] = roleChanged ? null : ((r['user'] ?? '').isEmpty ? null : r['user']);
      row['approver_name'] = null;
      _dirty = true;
    });
  }

  Future<void> _addLevel(List<Map<String, dynamic>> band) async {
    final first = band.first;
    final r = await showFormDialog(context, title: context.tr('matrix.add_level'), fields: [
      FieldSpec('level_name', context.tr('matrix.level_name'), maxLength: 100),
      FieldSpec('role', context.tr('users.roles'), type: FieldType.select, required: true, options: _roleOptions),
    ]);
    if (r == null) return;
    setState(() {
      _draft!.add({
        'pr_type': first['pr_type'],
        'min_amount_vnd': first['min_amount_vnd'],
        'max_amount_vnd': first['max_amount_vnd'],
        'step_no': band.length + 1,
        'required_role_code': r['role'],
        'level_name': r['level_name'],
        'approver_user_id': null,
      });
      _dirty = true;
    });
  }

  void _removeLast(List<Map<String, dynamic>> band) {
    if (band.length <= 1) return;
    setState(() {
      _draft!.remove(band.last);
      _dirty = true;
    });
  }

  Future<void> _editBand(List<Map<String, dynamic>> band) async {
    final f = band.first;
    final r = await showFormDialog(context, title: context.tr('matrix.edit_band'), fields: [
      FieldSpec('min', context.tr('matrix.from'), type: FieldType.number, required: true, initial: '${f['min_amount_vnd']}'),
      FieldSpec('max', context.tr('matrix.to'), type: FieldType.number, initial: f['max_amount_vnd']?.toString(), hint: context.tr('matrix.to_hint')),
    ]);
    if (r == null) return;
    setState(() {
      for (final row in band) {
        row['min_amount_vnd'] = r['min']!.split('.').first;
        row['max_amount_vnd'] = r['max']?.split('.').first;
      }
      _dirty = true;
    });
  }

  Future<void> _addBand() async {
    final r = await showFormDialog(context, title: context.tr('matrix.add_band'), fields: [
      FieldSpec('min', context.tr('matrix.from'), type: FieldType.number, required: true),
      FieldSpec('max', context.tr('matrix.to'), type: FieldType.number, hint: context.tr('matrix.to_hint')),
      FieldSpec('role', context.tr('matrix.first_level_role'), type: FieldType.select, required: true, options: _roleOptions),
    ]);
    if (r == null) return;
    setState(() {
      _draft!.add({
        'pr_type': null,
        'min_amount_vnd': r['min']!.split('.').first,
        'max_amount_vnd': r['max']?.split('.').first,
        'step_no': 1,
        'required_role_code': r['role'],
        'level_name': null,
        'approver_user_id': null,
      });
      _dirty = true;
    });
  }

  Future<void> _submit() async {
    final reason = await askComment(context, title: context.tr('matrix.submit'), required: true, label: context.tr('common.reason'));
    if (reason == null || !mounted) return;
    try {
      await context.read<AppState>().api.post('/master/approval-matrix/proposals', {
        'reason': reason,
        'items': [
          for (final r in _draft!)
            {
              'pr_type': r['pr_type'],
              'min_amount_vnd': '${r['min_amount_vnd']}',
              'max_amount_vnd': r['max_amount_vnd'] == null ? null : '${r['max_amount_vnd']}',
              'step_no': r['step_no'],
              'required_role_code': r['required_role_code'],
              'level_name': r['level_name'],
              'approver_user_id': r['approver_user_id'],
            },
        ],
      });
      if (mounted) showSnack(context, context.tr('matrix.submitted'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _decide(Map<String, dynamic> p, bool approve) async {
    String? comment;
    if (!approve) {
      comment = await askComment(context, title: context.tr('matrix.reject'), required: true);
      if (comment == null || !mounted) return;
    }
    try {
      await context.read<AppState>().api.post('/master/approval-matrix/proposals/${p['id']}/decision', {
        'decision': approve ? 'approve' : 'reject',
        'comment': ?comment,
      });
      if (mounted) showSnack(context, context.tr(approve ? 'matrix.applied' : 'matrix.rejected'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_draft == null) return LoadingOrError(error: _error, onRetry: _load);
    final state = context.watch<AppState>();
    final me = state.user!;
    final canEdit = me.can('master.manage');
    final canDecide = me.can('master.approve_config');
    final lang = state.locale.languageCode;
    final bands = _bands().entries.toList()
      ..sort((a, b) => BigInt.parse('${a.value.first['min_amount_vnd']}').compareTo(BigInt.parse('${b.value.first['min_amount_vnd']}')));
    return ListView(
      children: [
        Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(context.tr('matrix.note'), style: Theme.of(context).textTheme.bodySmall)),
        for (final b in bands)
          SectionCard(
            title:
                '${context.tr('matrix.band')}: ${formatMoney('${b.value.first['min_amount_vnd']}', 'VND', lang)} › ${b.value.first['max_amount_vnd'] == null ? context.tr('matrix.unlimited') : formatMoney('${b.value.first['max_amount_vnd']}', 'VND', lang)}',
            trailing: canEdit
                ? Row(mainAxisSize: MainAxisSize.min, children: [
                    IconButton(tooltip: context.tr('matrix.edit_band'), icon: const Icon(Icons.edit_outlined, size: 18), onPressed: () => _editBand(b.value)),
                    IconButton(key: Key('matrix-add-level-${b.value.first['min_amount_vnd']}'), tooltip: context.tr('matrix.add_level'), icon: const Icon(Icons.add, size: 18), onPressed: () => _addLevel(b.value)),
                    IconButton(tooltip: context.tr('matrix.remove_last'), icon: const Icon(Icons.remove, size: 18), onPressed: b.value.length > 1 ? () => _removeLast(b.value) : null),
                  ])
                : null,
            child: Column(
              children: [
                for (final r in b.value)
                  ListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    leading: CircleAvatar(radius: 12, child: Text('${r['step_no']}', style: const TextStyle(fontSize: 11))),
                    title: Text('${r['level_name'] ?? '${context.tr('pr.step')} ${r['step_no']}'}'),
                    subtitle: Text('${context.label(r['required_role_code'] as String)} · ${r['approver_name'] ?? (r['approver_user_id'] != null ? _userName(r['approver_user_id'] as String) : context.tr('matrix.any_holder'))}'),
                    trailing: canEdit ? IconButton(tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined, size: 18), onPressed: () => _editLevel(r, b.value)) : null,
                  ),
              ],
            ),
          ),
        if (canEdit)
          Wrap(spacing: 8, runSpacing: 8, children: [
            OutlinedButton.icon(key: const Key('matrix-add-band'), onPressed: _addBand, icon: const Icon(Icons.add), label: Text(context.tr('matrix.add_band'))),
            OutlinedButton(onPressed: _dirty ? _load : null, child: Text(context.tr('matrix.discard'))),
            FilledButton.icon(key: const Key('matrix-submit'), onPressed: _dirty ? _submit : null, icon: const Icon(Icons.send, size: 18), label: Text(context.tr('matrix.submit'))),
          ]),
        const SizedBox(height: 12),
        SectionCard(
          title: context.tr('matrix.proposals'),
          child: _proposals.isEmpty
              ? Text(context.tr('common.empty'))
              : Column(
                  children: [
                    for (final p in _proposals)
                      ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        title: Text('${context.label(p['status'] as String)} · ${p['proposed_by_name']} · ${formatDateTime(p['proposed_at'] as String?)}'),
                        subtitle: Text([p['reason'], p['decided_by_name'], p['decision_comment']].whereType<String>().join(' · ')),
                        trailing: p['status'] == 'pending' && canDecide
                            ? (p['proposed_by'] == me.id
                                ? Tooltip(message: context.tr('matrix.sod'), child: const Icon(Icons.block, size: 18))
                                : Row(mainAxisSize: MainAxisSize.min, children: [
                                    TextButton(key: Key('matrix-approve-${p['id']}'), onPressed: () => _decide(p, true), child: Text(context.tr('common.approve'))),
                                    TextButton(onPressed: () => _decide(p, false), child: Text(context.tr('matrix.reject'))),
                                  ]))
                            : null,
                      ),
                  ],
                ),
        ),
      ],
    );
  }

  String _userName(String id) {
    for (final u in _users) {
      if (u['id'] == id) return '${u['full_name']}';
    }
    return '—';
  }
}
