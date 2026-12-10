import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../core/theme.dart';
import '../widgets/common.dart';

/// "Việc cần chú ý" (AI Agent Lớp 1): dữ liệu hiện tại theo quyền của người dùng, từ GET /attention.
const attentionSeverities = ['OVERDUE', 'DUE_SOON', 'UPCOMING'];
const attentionKinds = ['SLA', 'PR_DEADLINE', 'TASK_DEADLINE', 'APPROVAL', 'CONTRACT_EXPIRY', 'CONTRACT_NOTICE', 'PAYMENT_DUE'];

Color severityColor(String s) => switch (s) {
  'OVERDUE' => BrandColors.danger,
  'DUE_SOON' => BrandColors.warning,
  _ => BrandColors.neutral,
};

IconData severityIcon(String s) => switch (s) {
  'OVERDUE' => Icons.warning_amber_outlined,
  'DUE_SOON' => Icons.timer_outlined,
  _ => Icons.event_outlined,
};

Future<Map<String, dynamic>> loadAttention(BuildContext context) async {
  final state = context.read<AppState>();
  final r = await state.api.get('/attention', query: {'lang': state.locale.languageCode});
  return (r as Map).cast<String, dynamic>();
}

List<Map<String, dynamic>> attentionItems(Map<String, dynamic>? data) =>
    ((data?['items'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();

class AttentionScreen extends StatefulWidget {
  const AttentionScreen({super.key});

  @override
  State<AttentionScreen> createState() => _AttentionScreenState();
}

class _AttentionScreenState extends State<AttentionScreen> {
  Map<String, dynamic>? _data;
  bool? _digest;
  Object? _error;
  String _kind = 'ALL';
  String? _severity;
  String _group = 'ALL';

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final api = context.read<AppState>().api;
      final results = await Future.wait([loadAttention(context), api.get('/attention/preferences')]);
      if (!mounted) return;
      setState(() {
        _data = results[0] as Map<String, dynamic>;
        _digest = ((results[1] as Map)['digest_enabled'] as bool?) ?? true;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _setDigest(bool v) async {
    final before = _digest;
    setState(() => _digest = v);
    try {
      await context.read<AppState>().api.put('/attention/preferences', {'digest_enabled': v});
      if (mounted) showSnack(context, context.tr(v ? 'att.digest_on' : 'att.digest_off'));
    } catch (e) {
      if (!mounted) return;
      setState(() => _digest = before);
      showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_data == null) return LoadingOrError(error: _error, onRetry: _load);
    final all = attentionItems(_data);
    final counts = ((_data!['counts'] as Map?) ?? const {}).cast<String, dynamic>();
    final filtered = all
        .where((i) => _kind == 'ALL' || i['kind'] == _kind)
        .where((i) => _severity == null || i['severity'] == _severity)
        .where((i) => _group == 'ALL' || i['group'] == _group)
        .toList();
    final kindCount = <String, int>{};
    for (final i in all) {
      kindCount[i['kind'] as String] = (kindCount[i['kind']] ?? 0) + 1;
    }
    final width = MediaQuery.sizeOf(context).width;
    final cols = width >= 900 ? 3 : 1;
    final mine = filtered.where((i) => i['group'] == 'MINE').toList();
    final scope = filtered.where((i) => i['group'] == 'SCOPE').toList();

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(context.tr('att.title'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
                    const SizedBox(height: 2),
                    Text(
                      context.tr('att.subtitle', {'time': formatDateTime(_data!['as_of'] as String?)}),
                      style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13),
                    ),
                  ],
                ),
              ),
              IconButton(onPressed: _load, icon: const Icon(Icons.refresh), tooltip: context.tr('common.reload')),
            ],
          ),
          const SizedBox(height: 16),
          GridView.count(
            crossAxisCount: cols,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 12,
            crossAxisSpacing: 12,
            childAspectRatio: cols == 1 ? 5 : 3.2,
            children: [
              for (final s in attentionSeverities)
                KpiCard(
                  key: Key('att-count-$s'),
                  label: context.tr('att.sev.$s'),
                  value: '${counts[s] ?? 0}',
                  icon: severityIcon(s),
                  color: severityColor(s),
                  onTap: () => setState(() => _severity = _severity == s ? null : s),
                ),
            ],
          ),
          const SizedBox(height: 12),
          Card(
            child: SwitchListTile(
              key: const Key('att-digest'),
              value: _digest ?? true,
              onChanged: _setDigest,
              secondary: const Icon(Icons.notifications_active_outlined),
              title: Text(context.tr('att.digest')),
              subtitle: Text(context.tr('att.digest_hint')),
            ),
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final g in ['ALL', 'MINE', 'SCOPE'])
                ChoiceChip(
                  key: Key('att-group-$g'),
                  label: Text(context.tr('att.group.$g')),
                  selected: _group == g,
                  onSelected: (_) => setState(() => _group = g),
                ),
              const SizedBox(width: 8),
              FilterChip(
                key: const Key('att-kind-ALL'),
                label: Text(context.tr('att.kind.ALL')),
                selected: _kind == 'ALL',
                onSelected: (_) => setState(() => _kind = 'ALL'),
              ),
              for (final k in attentionKinds.where((k) => kindCount.containsKey(k)))
                FilterChip(
                  key: Key('att-kind-$k'),
                  label: Text(context.tr('att.group_n', {'label': context.tr('att.kind.$k'), 'n': kindCount[k]!})),
                  selected: _kind == k,
                  onSelected: (_) => setState(() => _kind = _kind == k ? 'ALL' : k),
                ),
            ],
          ),
          const SizedBox(height: 16),
          if (all.isEmpty)
            _message(context.tr('att.empty'), Icons.check_circle_outline, BrandColors.success)
          else if (filtered.isEmpty) ...[
            _message(context.tr('att.empty_filter'), Icons.filter_alt_off_outlined, BrandColors.neutral),
            Center(
              child: TextButton(
                onPressed: () => setState(() {
                  _kind = 'ALL';
                  _severity = null;
                  _group = 'ALL';
                }),
                child: Text(context.tr('att.reset_filter')),
              ),
            ),
          ] else ...[
            if (mine.isNotEmpty) _section('MINE', mine),
            if (mine.isNotEmpty && scope.isNotEmpty) const SizedBox(height: 12),
            if (scope.isNotEmpty) _section('SCOPE', scope),
          ],
          if (_data!['truncated'] == true)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Text(context.tr('att.truncated'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
            ),
        ],
      ),
    );
  }

  Widget _message(String text, IconData icon, Color color) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 32),
    child: Column(
      children: [
        Icon(icon, size: 40, color: color),
        const SizedBox(height: 8),
        Text(text, textAlign: TextAlign.center),
      ],
    ),
  );

  Widget _section(String group, List<Map<String, dynamic>> items) => SectionCard(
    key: Key('att-section-$group'),
    title: context.tr('att.group_n', {'label': context.tr('att.group.$group'), 'n': items.length}),
    child: Column(children: [for (final i in items) AttentionTile(item: i)]),
  );
}

/// Một việc cần chú ý: nhãn mức, mã + tiêu đề, lý do, người phụ trách; bấm để mở hồ sơ.
class AttentionTile extends StatelessWidget {
  const AttentionTile({super.key, required this.item, this.dense = false});
  final Map<String, dynamic> item;
  final bool dense;

  @override
  Widget build(BuildContext context) {
    final sev = item['severity'] as String;
    final color = severityColor(sev);
    final lang = context.lang;
    final details = <String>[
      if (item['reason'] != null) item['reason'] as String,
      if (!dense && item['owner_name'] != null) context.tr('att.owner', {'name': item['owner_name'] as String}),
      if (!dense && item['amount_due_vnd'] != null)
        context.tr('att.amount_due', {'amount': compactVnd(item['amount_due_vnd'] as String, lang)}),
    ];
    final route = item['route'] as String?;
    return ListTile(
      key: Key('att-item-${item['key']}'),
      dense: dense,
      contentPadding: const EdgeInsets.symmetric(horizontal: 4),
      leading: Container(
        width: dense ? 8 : 92,
        height: dense ? 32 : null,
        padding: dense ? null : const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
        decoration: BoxDecoration(
          color: color.withValues(alpha: dense ? 1 : 0.12),
          borderRadius: BorderRadius.circular(6),
        ),
        child: dense
            ? null
            : Text(
                context.tr('att.sev.$sev'),
                textAlign: TextAlign.center,
                style: TextStyle(color: color, fontWeight: FontWeight.w600, fontSize: 12),
              ),
      ),
      title: Row(
        children: [
          if (item['confidential'] == true) ...[
            Tooltip(message: context.tr('att.confidential'), child: const Icon(Icons.lock_outline, size: 16)),
            const SizedBox(width: 4),
          ],
          Flexible(
            child: Text(
              '${item['code']} · ${item['title']}',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontWeight: FontWeight.w600),
            ),
          ),
        ],
      ),
      subtitle: details.isEmpty ? null : Text(details.join(' · '), maxLines: 2, overflow: TextOverflow.ellipsis),
      trailing: route == null ? null : const Icon(Icons.chevron_right),
      onTap: route == null ? null : () => context.push(route),
    );
  }
}

/// Thẻ trên Dashboard: số đếm theo mức và 3 việc khẩn nhất. Lỗi thì ẩn, không ảnh hưởng Dashboard.
class AttentionSummaryCard extends StatefulWidget {
  const AttentionSummaryCard({super.key});

  @override
  State<AttentionSummaryCard> createState() => _AttentionSummaryCardState();
}

class _AttentionSummaryCardState extends State<AttentionSummaryCard> {
  Map<String, dynamic>? _data;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final d = await loadAttention(context);
      if (mounted) setState(() => _data = d);
    } catch (_) {
      // Thẻ phụ: không làm phiền người dùng khi lỗi.
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_data == null) return const SizedBox.shrink();
    final items = attentionItems(_data);
    final counts = ((_data!['counts'] as Map?) ?? const {}).cast<String, dynamic>();
    return SectionCard(
      key: const Key('att-summary'),
      title: context.tr('att.title'),
      trailing: TextButton(onPressed: () => context.go('/attention'), child: Text(context.tr('att.view_all'))),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 16,
            runSpacing: 8,
            children: [
              for (final s in attentionSeverities)
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(severityIcon(s), size: 18, color: severityColor(s)),
                    const SizedBox(width: 6),
                    Text(
                      '${counts[s] ?? 0}',
                      key: Key('att-summary-$s'),
                      style: TextStyle(fontWeight: FontWeight.w700, color: severityColor(s)),
                    ),
                    const SizedBox(width: 4),
                    Text(context.tr('att.sev.$s')),
                  ],
                ),
            ],
          ),
          const SizedBox(height: 8),
          if (items.isEmpty) Text(context.tr('att.all_clear')) else for (final i in items.take(3)) AttentionTile(item: i, dense: true),
        ],
      ),
    );
  }
}
