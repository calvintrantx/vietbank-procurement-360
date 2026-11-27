import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../core/theme.dart';
import '../widgets/charts.dart';
import '../widgets/common.dart';

/// Định dạng số thập phân từ chuỗi API (vd. "82.72") theo ngôn ngữ; null -> "—".
String kpiNum(dynamic v, String lang, {String? unit}) {
  if (v == null) return '—';
  return formatMeasure(v, unit ?? 'NUMBER', lang, compact: unit == 'VND');
}

Color kpiStatusColor(String s) => switch (s) {
  'APPROVED' => BrandColors.success,
  'SUBMITTED' => BrandColors.warning,
  'RETURNED' => BrandColors.danger,
  _ => BrandColors.neutral,
};

class KpiStatusChip extends StatelessWidget {
  const KpiStatusChip(this.status, {super.key});
  final String status;

  @override
  Widget build(BuildContext context) {
    final c = kpiStatusColor(status);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(color: c.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(20), border: Border.all(color: c.withValues(alpha: 0.4))),
      child: Text(context.tr('kpi.st.$status'), style: TextStyle(color: c, fontSize: 12, fontWeight: FontWeight.w600)),
    );
  }
}

/// Xếp loại từ máy chủ có dạng "Tiếng Việt / English": chọn phần theo ngôn ngữ.
String ratingText(dynamic rating, String lang) {
  if (rating == null) return '—';
  final parts = rating.toString().split(' / ');
  return parts.length == 2 ? (lang == 'en' ? parts[1] : parts[0]) : rating.toString();
}

// =====================================================================================================================
// Danh sách kỳ & kết quả đánh giá
// =====================================================================================================================

class KpiHomeScreen extends StatefulWidget {
  const KpiHomeScreen({super.key, this.initialPeriod});
  final String? initialPeriod;

  @override
  State<KpiHomeScreen> createState() => _KpiHomeScreenState();
}

class _KpiHomeScreenState extends State<KpiHomeScreen> {
  List<Map<String, dynamic>>? _periods;
  String? _periodId;
  List<Map<String, dynamic>>? _evals;
  String _subject = 'ALL';
  Object? _error;
  bool _busy = false;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _periodId = widget.initialPeriod;
    _load();
  }

  Map<String, dynamic>? get _period => _periods?.where((p) => p['id'] == _periodId).firstOrNull;

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await _api.get('/kpi/periods') as Map;
      final list = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      if (!mounted) return;
      setState(() {
        _periods = list;
        if (_periodId == null || !list.any((p) => p['id'] == _periodId)) _periodId = list.isEmpty ? null : list.first['id'] as String;
      });
      await _loadEvals();
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _loadEvals() async {
    if (_periodId == null) {
      setState(() => _evals = const []);
      return;
    }
    setState(() => _evals = null);
    try {
      final r = await _api.get('/kpi/evaluations', query: {'period_id': _periodId, if (_subject != 'ALL') 'subject_type': _subject}) as Map;
      if (mounted) setState(() => _evals = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _newPeriod() async {
    final body = await showDialog<Map<String, dynamic>>(context: context, builder: (_) => const _PeriodDialog());
    if (body == null || !mounted) return;
    try {
      final p = await _api.post('/kpi/periods', body) as Map;
      _periodId = p['id'] as String;
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _calculate() async {
    setState(() => _busy = true);
    try {
      final r = await _api.post('/kpi/periods/$_periodId/calculate') as Map;
      if (mounted) showSnack(context, context.tr('kpi.calculated', {'n': r['evaluations'] ?? 0, 'skipped': r['skipped'] ?? 0}));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _close() async {
    if (!await confirmDialog(context, context.tr('kpi.close_q', {'code': '${_period?['code']}'})) || !mounted) return;
    try {
      await _api.post('/kpi/periods/$_periodId/close');
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_periods == null) return LoadingOrError(error: _error, onRetry: _load);
    final user = context.watch<AppState>().user;
    final canManage = user?.can('kpi.manage') ?? false;
    final lang = context.lang;
    final period = _period;
    final open = period?['status'] == 'OPEN';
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
              Text(context.tr('nav.kpi'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(width: 12),
              if (_periods!.isNotEmpty)
                SizedBox(
                  width: 240,
                  child: DropdownButtonFormField<String>(
                    key: const Key('kpi-period'),
                    initialValue: _periodId,
                    isExpanded: true,
                    decoration: InputDecoration(labelText: context.tr('kpi.period')),
                    items: [
                      for (final p in _periods!)
                        DropdownMenuItem(
                          value: p['id'] as String,
                          child: Text('${p['code']} · ${context.tr('kpi.pst.${p['status']}')}', overflow: TextOverflow.ellipsis),
                        ),
                    ],
                    onChanged: (v) {
                      setState(() => _periodId = v);
                      _loadEvals();
                    },
                  ),
                ),
              if (canManage) OutlinedButton.icon(key: const Key('kpi-new-period'), onPressed: _newPeriod, icon: const Icon(Icons.add), label: Text(context.tr('kpi.new_period'))),
              if (canManage && open)
                FilledButton.icon(
                  key: const Key('kpi-calc'),
                  onPressed: _busy ? null : _calculate,
                  icon: const Icon(Icons.calculate_outlined),
                  label: Text(context.tr('kpi.calculate')),
                ),
              if (canManage && open) TextButton.icon(onPressed: _close, icon: const Icon(Icons.lock_outline), label: Text(context.tr('kpi.close_period'))),
            ],
          ),
          if (period != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                [
                  '${formatDate('${period['start_date']}')} – ${formatDate('${period['end_date']}')}',
                  context.tr('kpi.period_counts', {'n': period['evaluations'] ?? 0, 'a': period['approved'] ?? 0}),
                  if (period['calculated_at'] != null) context.tr('kpi.calculated_at', {'t': formatDateTime('${period['calculated_at']}')}),
                ].join(' · '),
                style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant),
              ),
            ),
          const SizedBox(height: 12),
          SegmentedButton<String>(
            segments: [
              for (final s in const ['ALL', 'DEPARTMENT', 'TEAM', 'USER']) ButtonSegment(value: s, label: Text(context.tr('kpi.subj.$s'))),
            ],
            selected: {_subject},
            onSelectionChanged: (v) {
              setState(() => _subject = v.first);
              _loadEvals();
            },
          ),
          const SizedBox(height: 12),
          if (_periods!.isEmpty)
            Padding(padding: const EdgeInsets.all(24), child: Text(context.tr(canManage ? 'kpi.no_period_manage' : 'kpi.no_period')))
          else if (_evals == null)
            LoadingOrError(error: _error, onRetry: _loadEvals)
          else if (_evals!.isEmpty)
            Padding(padding: const EdgeInsets.all(24), child: Text(context.tr(open && canManage ? 'kpi.no_eval_calc' : 'kpi.no_eval')))
          else
            Card(
              child: SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: DataTable(
                  showCheckboxColumn: false,
                  columns: [
                    DataColumn(label: Text(context.tr('kpi.rank'))),
                    DataColumn(label: Text(context.tr('kpi.subject'))),
                    DataColumn(label: Text(context.tr('kpi.scorecard'))),
                    DataColumn(numeric: true, label: Text(context.tr('kpi.total_score'))),
                    DataColumn(numeric: true, label: Text(context.tr('kpi.coverage'))),
                    DataColumn(label: Text(context.tr('kpi.rating'))),
                    DataColumn(label: Text(context.tr('kpi.status'))),
                  ],
                  rows: [
                    for (final e in _evals!)
                      DataRow(
                        onSelectChanged: (_) => context.go('/kpi/evaluations/${e['id']}'),
                        cells: [
                          DataCell(Text(e['rank'] == null ? '—' : '${e['rank']}/${e['rank_of']}')),
                          DataCell(
                            Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(
                                  switch (e['subject_type']) {
                                    'DEPARTMENT' => Icons.apartment,
                                    'TEAM' => Icons.groups_outlined,
                                    _ => Icons.person_outline,
                                  },
                                  size: 16,
                                ),
                                const SizedBox(width: 6),
                                Text('${e['subject_name'] ?? ''}'),
                              ],
                            ),
                          ),
                          DataCell(Text('${e['scorecard_name'] ?? ''}')),
                          DataCell(Text(kpiNum(e['total_score'], lang), style: const TextStyle(fontWeight: FontWeight.w700))),
                          DataCell(Text(e['coverage_pct'] == null ? '—' : kpiNum(e['coverage_pct'], lang, unit: 'PERCENT'))),
                          DataCell(Text(ratingText(e['rating'], lang))),
                          DataCell(KpiStatusChip('${e['status']}')),
                        ],
                      ),
                  ],
                ),
              ),
            ),
          const SizedBox(height: 8),
          Text(context.tr('kpi.note_rank'), style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.outline)),
        ],
      ),
    );
  }
}

class _PeriodDialog extends StatefulWidget {
  const _PeriodDialog();

  @override
  State<_PeriodDialog> createState() => _PeriodDialogState();
}

class _PeriodDialogState extends State<_PeriodDialog> {
  final _formKey = GlobalKey<FormState>();
  String _type = 'MONTH';
  int _year = DateTime.now().year;
  int _month = DateTime.now().month;
  int _quarter = (DateTime.now().month - 1) ~/ 3 + 1;
  final _code = TextEditingController();
  final _start = TextEditingController();
  final _end = TextEditingController();

  @override
  void dispose() {
    _code.dispose();
    _start.dispose();
    _end.dispose();
    super.dispose();
  }

  Future<void> _pick(TextEditingController c) async {
    final d = await showDatePicker(context: context, initialDate: DateTime.tryParse(c.text) ?? DateTime.now(), firstDate: DateTime(2000), lastDate: DateTime(2100));
    if (d != null) setState(() => c.text = isoDate(d));
  }

  @override
  Widget build(BuildContext context) {
    String? req(String? v) => v == null || v.trim().isEmpty ? context.tr('common.required') : null;
    final now = DateTime.now().year;
    return AlertDialog(
      title: Text(context.tr('kpi.new_period')),
      content: SizedBox(
        width: 400,
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              DropdownButtonFormField<String>(
                key: const Key('kp-type'),
                initialValue: _type,
                decoration: InputDecoration(labelText: context.tr('kpi.period_type')),
                items: [for (final t in const ['MONTH', 'QUARTER', 'YEAR', 'CUSTOM']) DropdownMenuItem(value: t, child: Text(context.tr('kpi.ptype.$t')))],
                onChanged: (v) => setState(() => _type = v ?? 'MONTH'),
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<int>(
                initialValue: _year,
                decoration: InputDecoration(labelText: context.tr('kpi.year')),
                items: [for (var y = now - 3; y <= now + 1; y++) DropdownMenuItem(value: y, child: Text('$y'))],
                onChanged: (v) => setState(() => _year = v ?? now),
              ),
              const SizedBox(height: 12),
              if (_type == 'MONTH')
                DropdownButtonFormField<int>(
                  initialValue: _month,
                  decoration: InputDecoration(labelText: context.tr('kpi.month')),
                  items: [for (var m = 1; m <= 12; m++) DropdownMenuItem(value: m, child: Text('$m'))],
                  onChanged: (v) => setState(() => _month = v ?? 1),
                ),
              if (_type == 'QUARTER')
                DropdownButtonFormField<int>(
                  initialValue: _quarter,
                  decoration: InputDecoration(labelText: context.tr('kpi.quarter')),
                  items: [for (var q = 1; q <= 4; q++) DropdownMenuItem(value: q, child: Text('Q$q'))],
                  onChanged: (v) => setState(() => _quarter = v ?? 1),
                ),
              if (_type == 'CUSTOM') ...[
                TextFormField(
                  controller: _code,
                  decoration: InputDecoration(labelText: context.tr('kpi.code')),
                  validator: (v) => RegExp(r'^[A-Za-z0-9._-]{2,30}$').hasMatch(v?.trim() ?? '') ? null : context.tr('kpi.code_hint'),
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _start,
                  readOnly: true,
                  onTap: () => _pick(_start),
                  decoration: InputDecoration(labelText: context.tr('an.from'), suffixIcon: const Icon(Icons.calendar_today, size: 18)),
                  validator: req,
                ),
                const SizedBox(height: 12),
                TextFormField(
                  controller: _end,
                  readOnly: true,
                  onTap: () => _pick(_end),
                  decoration: InputDecoration(labelText: context.tr('an.to'), suffixIcon: const Icon(Icons.calendar_today, size: 18)),
                  validator: (v) => req(v) ?? (_start.text.isNotEmpty && v!.compareTo(_start.text) < 0 ? context.tr('kpi.end_before_start') : null),
                ),
              ],
            ],
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.cancel'))),
        FilledButton(
          key: const Key('kp-save'),
          onPressed: () {
            if (!_formKey.currentState!.validate()) return;
            Navigator.pop(context, {
              'period_type': _type,
              'year': _year,
              if (_type == 'MONTH') 'month': _month,
              if (_type == 'QUARTER') 'quarter': _quarter,
              if (_type == 'CUSTOM') ...{'code': _code.text.trim(), 'start_date': _start.text, 'end_date': _end.text},
            });
          },
          child: Text(context.tr('common.create')),
        ),
      ],
    );
  }
}

// =====================================================================================================================
// Chi tiết đánh giá
// =====================================================================================================================

class KpiEvaluationScreen extends StatefulWidget {
  const KpiEvaluationScreen({super.key, required this.id});
  final String id;

  @override
  State<KpiEvaluationScreen> createState() => _KpiEvaluationScreenState();
}

class _KpiEvaluationScreenState extends State<KpiEvaluationScreen> {
  Map<String, dynamic>? _e;
  Object? _error;
  bool _busy = false;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await _api.get('/kpi/evaluations/${widget.id}') as Map;
      if (mounted) setState(() => _e = r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _action(String action) async {
    String? comment;
    if (action != 'submit') {
      comment = await askComment(context, title: context.tr('kpi.act.$action'), required: action == 'return');
      if (comment == null) return;
    } else if (!await confirmDialog(context, context.tr('kpi.submit_q'))) {
      return;
    }
    if (!mounted) return;
    setState(() => _busy = true);
    try {
      final r = await _api.post('/kpi/evaluations/${widget.id}/actions', {
        'action': action,
        'version': _e!['version'],
        if (comment != null && comment.isNotEmpty) 'comment': comment,
      }) as Map;
      if (!mounted) return;
      setState(() => _e = r.cast<String, dynamic>());
      showSnack(context, context.tr('kpi.done.$action'));
    } catch (e) {
      if (!mounted) return;
      var msg = context.errorText(e);
      if (e is ApiException && e.code == 'MANUAL_KPI_MISSING' && e.details is List) msg = '$msg (${(e.details as List).join(', ')})';
      showSnack(context, msg, error: true);
      if (e is ApiException && e.code == 'VERSION_CONFLICT') await _load();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  bool get _editable => _e != null && _e!['period_status'] == 'OPEN' && ['DRAFT', 'RETURNED'].contains(_e!['status']);

  Future<void> _openResult(Map<String, dynamic> r) async {
    final user = context.read<AppState>().user;
    final changed = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => KpiResultDialog(
        evaluation: _e!,
        result: r,
        canAdjust: _editable && (user?.can('kpi.evaluate') ?? false),
      ),
    );
    if (changed != null && mounted) setState(() => _e = changed);
  }

  @override
  Widget build(BuildContext context) {
    if (_e == null) return LoadingOrError(error: _error, onRetry: _load);
    final e = _e!;
    final lang = context.lang;
    final user = context.watch<AppState>().user;
    final status = '${e['status']}';
    final open = e['period_status'] == 'OPEN';
    final results = ((e['results'] as List?) ?? const []).map((x) => (x as Map).cast<String, dynamic>()).toList();
    final adjustments = ((e['adjustments'] as List?) ?? const []).map((x) => (x as Map).cast<String, dynamic>()).toList();
    final small = TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant);
    final canSubmit = open && ['DRAFT', 'RETURNED'].contains(status) && (user?.can('kpi.evaluate') ?? false);
    final canApprove = open && status == 'SUBMITTED' && (user?.can('kpi.approve') ?? false);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Row(
          children: [
            IconButton(tooltip: context.tr('common.back'), onPressed: () => context.go('/kpi?period=${e['period_id']}'), icon: const Icon(Icons.arrow_back)),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('${e['subject_name'] ?? ''}', style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
                  Text(
                    '${e['scorecard_name']} · ${context.tr('kpi.period')} ${e['period_code']} (${formatDate('${e['start_date']}')} – ${formatDate('${e['end_date']}')})',
                    style: small,
                  ),
                ],
              ),
            ),
            KpiStatusChip(status),
          ],
        ),
        const SizedBox(height: 12),
        Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            SizedBox(
              width: 220,
              child: KpiCard(label: context.tr('kpi.total_score'), value: kpiNum(e['total_score'], lang), icon: Icons.emoji_events_outlined),
            ),
            SizedBox(
              width: 220,
              child: KpiCard(label: context.tr('kpi.rating'), value: ratingText(e['rating'], lang), icon: Icons.military_tech_outlined, color: BrandColors.accent),
            ),
            SizedBox(
              width: 220,
              child: KpiCard(
                label: context.tr('kpi.coverage'),
                value: e['coverage_pct'] == null ? '—' : kpiNum(e['coverage_pct'], lang, unit: 'PERCENT'),
                icon: Icons.data_usage,
                color: BrandColors.info,
              ),
            ),
          ],
        ),
        if (e['coverage_pct'] != null && (toNum(e['coverage_pct']) ?? 100) < 100)
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(context.tr('kpi.coverage_note'), style: small)),
        const SizedBox(height: 12),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            if (canSubmit)
              FilledButton.icon(
                key: const Key('kpi-submit'),
                onPressed: _busy ? null : () => _action('submit'),
                icon: const Icon(Icons.send_outlined),
                label: Text(context.tr('kpi.act.submit')),
              ),
            if (canApprove)
              FilledButton.icon(
                key: const Key('kpi-approve'),
                onPressed: _busy ? null : () => _action('approve'),
                icon: const Icon(Icons.check),
                label: Text(context.tr('kpi.act.approve')),
              ),
            if (canApprove)
              OutlinedButton.icon(
                key: const Key('kpi-return'),
                onPressed: _busy ? null : () => _action('return'),
                icon: const Icon(Icons.undo),
                label: Text(context.tr('kpi.act.return')),
              ),
          ],
        ),
        if (e['comment'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${context.tr('common.comment')}: ${e['comment']}', style: small)),
        if (e['submitted_at'] != null || e['approved_at'] != null)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text(
              [
                if (e['submitted_at'] != null) context.tr('kpi.submitted_at', {'t': formatDateTime('${e['submitted_at']}')}),
                if (e['approved_at'] != null) context.tr('kpi.approved_at', {'t': formatDateTime('${e['approved_at']}')}),
              ].join(' · '),
              style: small,
            ),
          ),
        const SizedBox(height: 16),
        SectionCard(
          title: context.tr('kpi.results'),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: DataTable(
              showCheckboxColumn: false,
              columns: [
                DataColumn(label: Text(context.tr('kpi.kpi'))),
                DataColumn(numeric: true, label: Text(context.tr('kpi.target'))),
                DataColumn(numeric: true, label: Text(context.tr('kpi.actual'))),
                DataColumn(numeric: true, label: Text(context.tr('kpi.achievement'))),
                DataColumn(numeric: true, label: Text(context.tr('kpi.weight'))),
                DataColumn(numeric: true, label: Text(context.tr('kpi.score'))),
                DataColumn(numeric: true, label: Text(context.tr('kpi.evidence'))),
              ],
              rows: [
                for (final r in results)
                  DataRow(
                    onSelectChanged: (_) => _openResult(r),
                    cells: [
                      DataCell(
                        ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 280),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Flexible(child: Text(lang == 'en' ? '${r['name_en']}' : '${r['name_vi']}', overflow: TextOverflow.ellipsis)),
                              if (r['assessment'] == 'MANUAL')
                                Padding(
                                  padding: const EdgeInsets.only(left: 4),
                                  child: Tooltip(message: context.tr('kpi.manual'), child: const Icon(Icons.edit_note, size: 16)),
                                ),
                              if (r['is_adjusted'] == true)
                                Padding(
                                  padding: const EdgeInsets.only(left: 4),
                                  child: Tooltip(message: context.tr('kpi.adjusted'), child: const Icon(Icons.tune, size: 16, color: BrandColors.warning)),
                                ),
                            ],
                          ),
                        ),
                      ),
                      DataCell(Text(kpiNum(r['target'], lang, unit: '${r['unit']}'))),
                      DataCell(Text(kpiNum(r['actual'], lang, unit: '${r['unit']}'))),
                      DataCell(Text(r['achievement_pct'] == null ? '—' : kpiNum(r['achievement_pct'], lang, unit: 'PERCENT'))),
                      DataCell(Text(kpiNum(r['weight'], lang, unit: 'PERCENT'))),
                      DataCell(Text(kpiNum(r['score'], lang), style: const TextStyle(fontWeight: FontWeight.w600))),
                      DataCell(Text('${r['evidence_count'] ?? 0}')),
                    ],
                  ),
              ],
            ),
          ),
        ),
        if (adjustments.isNotEmpty) ...[
          const SizedBox(height: 16),
          SectionCard(
            title: context.tr('kpi.adjust_history'),
            child: Column(
              children: [
                for (final a in adjustments)
                  ListTile(
                    dense: true,
                    leading: const Icon(Icons.history, size: 18),
                    title: Text('${a['kpi_code']}: ${kpiNum(a['old_actual'], lang)} › ${kpiNum(a['new_actual'], lang)}'),
                    subtitle: Text('${a['reason']} · ${a['adjusted_by_name']} · ${formatDateTime('${a['adjusted_at']}')}'),
                  ),
              ],
            ),
          ),
        ],
      ],
    );
  }
}

/// Chi tiết 1 KPI: định nghĩa, công thức, nguồn, tử số/mẫu số, bằng chứng (hồ sơ gốc), xu hướng, điều chỉnh có lý do.
class KpiResultDialog extends StatefulWidget {
  const KpiResultDialog({super.key, required this.evaluation, required this.result, required this.canAdjust});
  final Map<String, dynamic> evaluation;
  final Map<String, dynamic> result;
  final bool canAdjust;

  @override
  State<KpiResultDialog> createState() => _KpiResultDialogState();
}

class _KpiResultDialogState extends State<KpiResultDialog> {
  List<Map<String, dynamic>>? _evidence;
  List<Map<String, dynamic>>? _trend;
  bool _adjusting = false;
  bool _saving = false;
  final _formKey = GlobalKey<FormState>();
  late final _actual = TextEditingController(text: widget.result['actual']?.toString() ?? '');
  final _reason = TextEditingController();
  final _note = TextEditingController();

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _actual.dispose();
    _reason.dispose();
    _note.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final api = context.read<AppState>().api;
    final e = widget.evaluation;
    try {
      final ev = await api.get('/kpi/results/${widget.result['id']}/evidence') as Map;
      if (mounted) setState(() => _evidence = (ev['items'] as List).map((x) => (x as Map).cast<String, dynamic>()).toList());
    } catch (_) {
      if (mounted) setState(() => _evidence = const []);
    }
    try {
      final tr = await api.get('/kpi/trend', query: {'subject_type': e['subject_type'], 'subject_id': e['subject_id'], 'kpi_code': widget.result['kpi_code'], 'limit': 12}) as Map;
      if (mounted) setState(() => _trend = (tr['items'] as List).map((x) => (x as Map).cast<String, dynamic>()).toList());
    } catch (_) {
      if (mounted) setState(() => _trend = const []);
    }
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;
    setState(() => _saving = true);
    try {
      final text = _actual.text.trim().replaceAll(',', '.');
      final r = await context.read<AppState>().api.patch('/kpi/results/${widget.result['id']}', {
        'version': widget.result['version'],
        'actual': text.isEmpty ? null : num.parse(text),
        'reason': _reason.text.trim(),
        if (_note.text.trim().isNotEmpty) 'note': _note.text.trim(),
      }) as Map;
      if (mounted) Navigator.pop(context, r.cast<String, dynamic>());
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.result;
    final lang = context.lang;
    final unit = '${r['unit']}';
    final small = TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant);
    final trendResult = _trend == null || _trend!.isEmpty
        ? null
        : QResult({
            'dataset': 'kpi',
            'columns': [
              {
                'key': 'period',
                'kind': 'dimension',
                'label': ['Kỳ', 'Period'],
                'type': 'string',
              },
              {
                'key': 'achievement_pct',
                'kind': 'measure',
                'label': ['Mức đạt', 'Achievement'],
                'unit': 'PERCENT',
              },
            ],
            'rows': [
              for (final t in _trend!) {'period': t['period'], 'achievement_pct': t['achievement_pct']},
            ],
            'truncated': false,
            'financial': 'N/A',
          });
    return AlertDialog(
      title: Text(lang == 'en' ? '${r['name_en']}' : '${r['name_vi']}'),
      content: SizedBox(
        width: 640,
        child: ListView(
          shrinkWrap: true,
          children: [
            Text('${context.tr('an.definition')}: ${r['definition'] ?? ''}', style: small),
            Text('${context.tr('an.formula')}: ${r['formula'] ?? ''}', style: small),
            Text('${context.tr('an.source')}: ${r['data_source'] ?? ''}', style: small),
            Text(
              '${context.tr('kpi.direction')}: ${context.tr('kpi.dir.${r['direction']}')} · ${context.tr('kpi.assessment')}: ${context.tr('kpi.asm.${r['assessment']}')}',
              style: small,
            ),
            const Divider(height: 20),
            Wrap(
              spacing: 24,
              runSpacing: 8,
              children: [
                _Fig(context.tr('kpi.target'), kpiNum(r['target'], lang, unit: unit)),
                _Fig(context.tr('kpi.actual'), kpiNum(r['actual'], lang, unit: unit)),
                if (r['is_adjusted'] == true) _Fig(context.tr('kpi.auto_actual'), kpiNum(r['auto_actual'], lang, unit: unit)),
                if (r['numerator'] != null) _Fig(context.tr('kpi.numerator'), kpiNum(r['numerator'], lang)),
                if (r['denominator'] != null) _Fig(context.tr('kpi.denominator'), kpiNum(r['denominator'], lang)),
                _Fig(context.tr('kpi.achievement'), r['achievement_pct'] == null ? '—' : kpiNum(r['achievement_pct'], lang, unit: 'PERCENT')),
                _Fig(context.tr('kpi.score'), kpiNum(r['score'], lang)),
              ],
            ),
            if (r['note'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text('${context.tr('kpi.note')}: ${r['note']}', style: small)),
            if (trendResult != null && trendResult.rows.length > 1) ...[
              const SizedBox(height: 16),
              Text(context.tr('kpi.trend'), style: const TextStyle(fontWeight: FontWeight.w600)),
              SizedBox(height: 180, child: AnalyticsChart(chart: 'line', result: trendResult)),
            ],
            const SizedBox(height: 16),
            Text(context.tr('kpi.evidence_title', {'n': r['evidence_count'] ?? 0}), style: const TextStyle(fontWeight: FontWeight.w600)),
            if (_evidence == null)
              const Padding(padding: EdgeInsets.all(8), child: LinearProgressIndicator())
            else if (_evidence!.isEmpty)
              Padding(padding: const EdgeInsets.all(8), child: Text(context.tr('kpi.no_evidence'), style: small))
            else
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final ev in _evidence!.take(200))
                    ActionChip(
                      label: Text('${ev['code']}${ev['value'] == null ? '' : ' · ${context.label('${ev['value']}')}'}', style: const TextStyle(fontSize: 12)),
                      onPressed: switch (ev['entity']) {
                        'pr' => () {
                          Navigator.pop(context);
                          context.go('/prs/${ev['id']}');
                        },
                        'task' => () {
                          Navigator.pop(context);
                          context.go('/tasks?open=${ev['id']}');
                        },
                        _ => null,
                      },
                    ),
                ],
              ),
            if (widget.canAdjust) ...[
              const Divider(height: 24),
              if (!_adjusting)
                Align(
                  alignment: Alignment.centerLeft,
                  child: OutlinedButton.icon(
                    key: const Key('kpi-adjust'),
                    onPressed: () => setState(() => _adjusting = true),
                    icon: const Icon(Icons.tune),
                    label: Text(context.tr(r['assessment'] == 'MANUAL' ? 'kpi.enter_manual' : 'kpi.adjust')),
                  ),
                )
              else
                Form(
                  key: _formKey,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      TextFormField(
                        key: const Key('kpi-actual'),
                        controller: _actual,
                        keyboardType: const TextInputType.numberWithOptions(decimal: true, signed: true),
                        decoration: InputDecoration(labelText: '${context.tr('kpi.actual')} (${context.tr('an.unit.$unit')})', helperText: context.tr('kpi.actual_hint')),
                        validator: (v) {
                          final t = (v ?? '').trim().replaceAll(',', '.');
                          return t.isEmpty || num.tryParse(t) != null ? null : context.tr('common.invalid');
                        },
                      ),
                      const SizedBox(height: 8),
                      TextFormField(
                        key: const Key('kpi-reason'),
                        controller: _reason,
                        maxLength: 1000,
                        decoration: InputDecoration(labelText: context.tr('common.reason')),
                        validator: (v) => (v ?? '').trim().isEmpty ? context.tr('common.required') : null,
                      ),
                      TextFormField(controller: _note, maxLength: 2000, maxLines: 2, decoration: InputDecoration(labelText: context.tr('kpi.note'))),
                      Align(
                        alignment: Alignment.centerRight,
                        child: FilledButton(key: const Key('kpi-adjust-save'), onPressed: _saving ? null : _save, child: Text(context.tr('common.save'))),
                      ),
                    ],
                  ),
                ),
            ],
          ],
        ),
      ),
      actions: [TextButton(onPressed: () => Navigator.pop(context), child: Text(context.tr('common.close')))],
    );
  }
}

class _Fig extends StatelessWidget {
  const _Fig(this.label, this.value);
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    mainAxisSize: MainAxisSize.min,
    children: [
      Text(label, style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.onSurfaceVariant)),
      Text(value, style: const TextStyle(fontWeight: FontWeight.w700)),
    ],
  );
}
