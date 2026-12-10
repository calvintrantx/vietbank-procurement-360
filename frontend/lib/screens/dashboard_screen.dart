import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../core/theme.dart';
import '../widgets/common.dart';
import 'attention_screen.dart';

class DashboardScreen extends StatefulWidget {
  const DashboardScreen({super.key});

  @override
  State<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends State<DashboardScreen> {
  Map<String, dynamic>? _data;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final d = await context.read<AppState>().api.get('/dashboard/summary');
      if (mounted) setState(() => _data = (d as Map).cast<String, dynamic>());
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = context.watch<AppState>();
    if (!(state.user?.can('dashboard.read') ?? false)) {
      return Center(
        child: Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('dash.no_access'))),
      );
    }
    if (_data == null) return LoadingOrError(error: _error, onRetry: _load);
    final pr = (_data!['pr'] as Map?)?.cast<String, dynamic>();
    final tasks = (_data!['tasks'] as Map?)?.cast<String, dynamic>();
    final lang = context.lang;
    final width = MediaQuery.sizeOf(context).width;
    final cols = width >= 1400
        ? 4
        : width >= 1000
        ? 3
        : width >= 600
        ? 2
        : 1;

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  '${context.tr('dash.title')} · ${state.user!.fullName}',
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
              IconButton(onPressed: _load, icon: const Icon(Icons.refresh), tooltip: context.tr('common.reload')),
            ],
          ),
          const SizedBox(height: 16),
          const AttentionSummaryCard(),
          const SizedBox(height: 12),
          if (pr != null)
            _grid(cols, [
              KpiCard(
                label: context.tr('dash.active'),
                value: '${pr['active']}',
                icon: Icons.pending_actions_outlined,
                onTap: () => context.go('/prs?active=true'),
              ),
              KpiCard(
                label: context.tr('dash.overdue'),
                value: '${pr['overdue']}',
                icon: Icons.warning_amber_outlined,
                color: BrandColors.danger,
                onTap: () => context.go('/prs?overdue=true'),
              ),
              KpiCard(label: context.tr('dash.due7'), value: '${pr['due_7d']}', icon: Icons.event_outlined, color: BrandColors.warning),
              KpiCard(
                label: context.tr('dash.approval'),
                value: '${pr['pending_approval']}',
                icon: Icons.how_to_reg_outlined,
                color: const Color(0xFF7B1FA2),
                onTap: () => context.go('/prs?status=APPROVAL'),
              ),
              KpiCard(
                label: context.tr('dash.closed_month'),
                value: '${pr['closed_this_month']}',
                icon: Icons.check_circle_outline,
                color: BrandColors.success,
              ),
              KpiCard(label: context.tr('dash.avg_progress'), value: '${pr['avg_progress']}%', icon: Icons.trending_up),
              KpiCard(
                label: context.tr('dash.budget'),
                value: pr['active_budget_vnd'] == null ? '•••' : compactVnd(pr['active_budget_vnd'] as String, lang),
                icon: Icons.account_balance_wallet_outlined,
                color: BrandColors.accent,
              ),
            ]),
          if (tasks != null) ...[
            const SizedBox(height: 12),
            _grid(cols, [
              KpiCard(
                label: context.tr('dash.tasks_open'),
                value: '${tasks['open']}',
                icon: Icons.task_outlined,
                onTap: () => context.go('/tasks'),
              ),
              KpiCard(
                label: context.tr('dash.tasks_overdue'),
                value: '${tasks['overdue']}',
                icon: Icons.alarm,
                color: BrandColors.danger,
                onTap: () => context.go('/tasks?overdue=true'),
              ),
              KpiCard(
                label: context.tr('dash.tasks_48h'),
                value: '${tasks['due_48h']}',
                icon: Icons.timer_outlined,
                color: BrandColors.warning,
              ),
              KpiCard(
                label: context.tr('dash.tasks_mine'),
                value: '${tasks['mine_open']}',
                icon: Icons.person_pin_outlined,
                onTap: () => context.go('/tasks?mine=true'),
              ),
            ]),
          ],
          const SizedBox(height: 16),
          if (pr != null)
            _twoCol(width, [
              SectionCard(
                title: context.tr('dash.by_status'),
                child: HBarChart(
                  onTap: (k) => context.go('/prs?status=$k'),
                  items: [
                    for (final s in const [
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
                      'ON_HOLD',
                      'CLOSED',
                      'CANCELLED',
                    ])
                      if (((pr['by_status'] as Map)[s] ?? 0) as int > 0)
                        (label: context.label(s), value: (pr['by_status'] as Map)[s] as int, color: statusColor(s), key: s),
                  ],
                ),
              ),
              SectionCard(
                title: context.tr('dash.upcoming'),
                child: Column(
                  children: [
                    for (final p in (pr['upcoming_deadlines'] as List).cast<Map>())
                      ListTile(
                        dense: true,
                        contentPadding: EdgeInsets.zero,
                        onTap: () => context.go('/prs/${p['id']}'),
                        title: Text('${p['code']} · ${p['title']}', maxLines: 1, overflow: TextOverflow.ellipsis),
                        subtitle: Text('${p['pic_name'] ?? '—'} · ${formatDate(p['deadline'] as String?)}'),
                        trailing: _deadlineBadge(context, p['days_to_deadline'] as int?),
                      ),
                    if ((pr['upcoming_deadlines'] as List).isEmpty) Text(context.tr('common.empty')),
                  ],
                ),
              ),
              SectionCard(
                title: context.tr('dash.by_category'),
                child: HBarChart(
                  items: [
                    for (final c in (pr['by_category'] as List).cast<Map>())
                      (
                        label: (lang == 'vi' ? c['name_vi'] : c['name_en']).toString(),
                        value: c['count'] as int,
                        color: BrandColors.primary.withValues(alpha: 0.8),
                        key: null,
                      ),
                  ],
                ),
              ),
              SectionCard(
                title: context.tr('dash.delay'),
                child: HBarChart(
                  items: [
                    for (final d in (pr['delay_by_responsibility'] as List).cast<Map>())
                      (
                        label: context.label(d['responsibility'] as String?),
                        value: d['count'] as int,
                        color: BrandColors.warning,
                        key: null,
                      ),
                  ],
                ),
              ),
              if (tasks != null)
                SectionCard(
                  title: context.tr('dash.workload'),
                  child: HBarChart(
                    items: [
                      for (final w in (tasks['workload'] as List).cast<Map>())
                        (
                          label: w['full_name'].toString(),
                          value: w['open'] as int,
                          color: (w['overdue'] as int) > 0 ? BrandColors.danger : BrandColors.info,
                          key: null,
                        ),
                    ],
                  ),
                ),
            ]),
        ],
      ),
    );
  }

  Widget _grid(int cols, List<Widget> children) {
    return LayoutBuilder(
      builder: (context, c) {
        const gap = 12.0;
        final w = (c.maxWidth - gap * (cols - 1)) / cols;
        return Wrap(
          spacing: gap,
          runSpacing: gap,
          children: [for (final ch in children) SizedBox(width: w, child: ch)],
        );
      },
    );
  }

  Widget _twoCol(double width, List<Widget> children) {
    if (width < 1100) {
      return Column(
        children: [for (final c in children) Padding(padding: const EdgeInsets.only(bottom: 12), child: c)],
      );
    }
    return _grid(2, children);
  }

  Widget _deadlineBadge(BuildContext context, int? days) {
    if (days == null) return const SizedBox.shrink();
    final overdue = days < 0;
    final c = overdue
        ? BrandColors.danger
        : days <= 3
        ? BrandColors.warning
        : BrandColors.success;
    return Text(
      overdue ? context.tr('pr.overdue_days', {'n': -days}) : context.tr('pr.days_left', {'n': days}),
      style: TextStyle(color: c, fontWeight: FontWeight.w600, fontSize: 12),
    );
  }
}
