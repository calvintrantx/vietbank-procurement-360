import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../ai/copilot_controller.dart';
import '../ai/copilot_panel.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../screens/notification_screens.dart';
import 'brand_logo.dart';
import 'nav_icons.dart';

/// Một mục menu (cấp 1 hoặc submenu) đã lọc theo quyền.
class NavEntry {
  const NavEntry({required this.code, required this.label, required this.icon, this.route, this.children = const []});
  final String code;
  final String label;
  final IconData icon;
  final String? route;
  final List<NavEntry> children;

  String? get path => route?.split('?').first;
}

/// Menu mặc định khi chưa tải được cấu hình từ máy chủ: cùng thứ tự 8 menu bắt buộc, lọc theo quyền phía client.
/// (Quyền dữ liệu vẫn kiểm tra ở API; đây chỉ là lối vào.)
const _fallback = <(String, String, IconData, String, String?)>[
  ('M01_OVERVIEW', '/dashboard', Icons.space_dashboard_outlined, 'nav.dashboard', 'dashboard.read'),
  ('M02_BUDGET', '/plans', Icons.account_balance_wallet_outlined, 'nav.plans', 'plan.read'),
  ('M03_PR', '/prs', Icons.receipt_long_outlined, 'nav.prs', 'pr.read'),
  ('M04_RFX', '/rfqs', Icons.request_quote_outlined, 'nav.rfq', 'rfq.read'),
  ('M05_TTMS', '/ttms', Icons.description_outlined, 'nav.ttms', 'ttms.read'),
  ('M07_CONTRACT', '/contracts', Icons.handshake_outlined, 'nav.contracts', 'contract.read'),
  ('M08_VENDOR', '/vendors', Icons.storefront_outlined, 'nav.vendors', 'vendor.read'),
  ('M10_WORK', '/tasks', Icons.task_alt_outlined, 'nav.tasks', 'task.read'),
  ('M11_PEOPLE', '/assignments', Icons.groups_outlined, 'nav.assignments', 'pr.assign'),
  ('M12_KPI', '/kpi', Icons.emoji_events_outlined, 'nav.kpi', 'kpi.read'),
  ('M16_REPORTS', '/analytics', Icons.insights_outlined, 'nav.analytics', 'dashboard.read'),
  ('M15_AI', '/ai-admin', Icons.auto_awesome_outlined, 'nav.ai_admin', 'ai.admin|ai.monitor|ai.kb_manage'),
  ('M17_USERS', '/users', Icons.admin_panel_settings_outlined, 'nav.users', 'user.read'),
  ('M17_STUDIO', '/studio', Icons.tune_outlined, 'nav.studio', 'config.read'),
  ('M18_ABOUT', '/about', Icons.info_outline, 'nav.about', null),
];

List<NavEntry> buildNavEntries(BuildContext context, AppState state) {
  final nav = state.navigation;
  if (nav != null && nav.isNotEmpty) {
    NavEntry from(Map<String, dynamic> m) => NavEntry(
      code: m['code'] as String,
      label: state.localLabel(m),
      icon: navIcon(m['icon'] as String?),
      route: m['route'] as String?,
      children: ((m['children'] as List?) ?? const []).map((c) => from((c as Map).cast<String, dynamic>())).toList(),
    );
    return nav.map(from).toList();
  }
  final user = state.user;
  return [
    for (final f in _fallback)
      if (f.$5 == null || f.$5!.split('|').any((p) => user?.can(p) ?? false)) NavEntry(code: f.$1, label: context.tr(f.$4), icon: f.$3, route: f.$2),
  ];
}

/// Mục đang chọn: submenu khớp đúng đường dẫn + query; nếu không có thì menu cấp 1 khớp tiền tố đường dẫn.
(String?, String?) selectedNav(List<NavEntry> entries, String location) {
  final path = location.split('?').first;
  for (final e in entries) {
    for (final c in e.children) {
      if (c.route == location || (c.route == path && !location.contains('?'))) return (e.code, c.code);
    }
  }
  for (final e in entries) {
    final p = e.path;
    if (p != null && (path == p || path.startsWith('$p/'))) return (e.code, null);
  }
  for (final e in entries) {
    for (final c in e.children) {
      final p = c.path;
      if (p != null && (path == p || path.startsWith('$p/'))) return (e.code, c.code);
    }
  }
  return (null, null);
}

/// Khung ứng dụng: Sidebar (desktop/tablet) hoặc Drawer (mobile), thanh tìm kiếm toàn cục, đổi theme/ngôn ngữ, footer ghi công.
class AppShell extends StatelessWidget {
  const AppShell({super.key, required this.child, required this.location});
  final Widget child;
  final String location;

  @override
  Widget build(BuildContext context) {
    final state = context.watch<AppState>();
    final user = state.user;
    final entries = buildNavEntries(context, state);
    final wide = MediaQuery.sizeOf(context).width >= 900;
    final selected = selectedNav(entries, location);

    Widget nav({required bool drawer}) => _Sidebar(
      entries: entries,
      selectedTop: selected.$1,
      selectedChild: selected.$2,
      onTap: (route) {
        if (drawer) Navigator.of(context).pop();
        context.go(route);
      },
    );

    return Scaffold(
      drawer: wide ? null : Drawer(child: nav(drawer: true)),
      appBar: AppBar(
        titleSpacing: wide ? 16 : 0,
        title: Row(
          children: [
            if (!wide) const BrandLogo(size: 28, showText: false),
            if (!wide) const SizedBox(width: 8),
            Expanded(child: _GlobalSearch(enabled: user?.can('pr.read') ?? false)),
          ],
        ),
        actions: [
          if (user != null) const NotificationBell(),
          IconButton(
            tooltip: context.tr('theme.toggle'),
            icon: Icon(state.themeMode == ThemeMode.dark ? Icons.light_mode_outlined : Icons.dark_mode_outlined),
            onPressed: state.toggleTheme,
          ),
          TextButton(
            onPressed: () => state.setLocale(state.isVi ? 'en' : 'vi'),
            child: Text(state.isVi ? 'EN' : 'VI', style: const TextStyle(fontWeight: FontWeight.w700)),
          ),
          PopupMenuButton<String>(
            tooltip: user?.fullName ?? '',
            offset: const Offset(0, 48),
            onSelected: (v) async {
              if (v == 'logout') {
                context.read<CopilotController>().reset();
                await state.logout();
              } else if (v == 'about') {
                if (context.mounted) context.go('/about');
              } else if (v == 'security') {
                if (context.mounted) context.go('/security');
              } else if (v == 'password') {
                if (context.mounted) context.go('/change-password');
              }
            },
            itemBuilder: (_) => [
              PopupMenuItem(
                enabled: false,
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(user?.fullName ?? '', style: const TextStyle(fontWeight: FontWeight.w600)),
                    Text('${user?.username ?? ''} · ${user?.roles.join(', ') ?? ''}', style: const TextStyle(fontSize: 12)),
                  ],
                ),
              ),
              const PopupMenuDivider(),
              PopupMenuItem(value: 'password', child: Text(context.tr('pwd.title'))),
              PopupMenuItem(value: 'security', child: Text(context.tr('mfa.title'))),
              PopupMenuItem(value: 'about', child: Text(context.tr('nav.about'))),
              PopupMenuItem(value: 'logout', child: Text(context.tr('nav.logout'))),
            ],
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: CircleAvatar(
                radius: 16,
                child: Text(_initials(user?.fullName ?? '?'), style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w700)),
              ),
            ),
          ),
        ],
      ),
      body: Row(
        children: [
          if (wide) SizedBox(width: 280, child: Material(elevation: 0, child: nav(drawer: false))),
          if (wide) const VerticalDivider(width: 1),
          Expanded(
            child: Stack(
              children: [
                Positioned.fill(
                  child: Column(
                    children: [
                      Expanded(child: child),
                      // Chừa chỗ cho nút AI Copilot nổi để nút không che nút Lưu / Huỷ ở cuối form (E2E MN-8 phát hiện).
                      if (user != null) const CopilotFabSpacer(),
                      const _Footer(),
                    ],
                  ),
                ),
                // Màn hình hẹp: khung Copilot phủ vùng nội dung (màn hình nghiệp vụ vẫn giữ trạng thái bên dưới).
                if (!wide && user != null) Positioned.fill(child: CopilotSidePanel(location: location, fullWidth: true)),
              ],
            ),
          ),
          if (wide && user != null) CopilotSidePanel(location: location),
        ],
      ),
      floatingActionButton: user == null ? null : CopilotFab(location: location),
    );
  }

  static String _initials(String name) {
    final parts = name.trim().split(RegExp(r'\s+')).where((s) => s.isNotEmpty).toList();
    if (parts.isEmpty) return '?';
    if (parts.length == 1) return parts.first.substring(0, 1).toUpperCase();
    return (parts[parts.length - 2].substring(0, 1) + parts.last.substring(0, 1)).toUpperCase();
  }
}

class _Sidebar extends StatelessWidget {
  const _Sidebar({required this.entries, required this.selectedTop, required this.selectedChild, required this.onTap});
  final List<NavEntry> entries;
  final String? selectedTop;
  final String? selectedChild;
  final void Function(String route) onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(8));
    Widget tile(NavEntry e, {required bool selected, bool child = false}) => ListTile(
      key: Key('nav-${e.code}'),
      dense: true,
      visualDensity: child ? VisualDensity.compact : null,
      contentPadding: EdgeInsets.only(left: child ? 28 : 16, right: 8),
      selected: selected,
      selectedTileColor: scheme.primary.withValues(alpha: 0.1),
      shape: shape,
      leading: Icon(e.icon, size: child ? 18 : 22),
      title: Text(e.label, style: TextStyle(fontSize: child ? 13 : 14), maxLines: 2, overflow: TextOverflow.ellipsis),
      onTap: e.route == null ? null : () => onTap(e.route!),
    );
    return SafeArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Padding(padding: EdgeInsets.fromLTRB(20, 20, 20, 16), child: BrandLogo(size: 36)),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              children: [
                for (final e in entries)
                  if (e.children.isEmpty)
                    Padding(padding: const EdgeInsets.symmetric(vertical: 1), child: tile(e, selected: e.code == selectedTop))
                  else
                    Theme(
                      data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
                      child: ExpansionTile(
                        key: PageStorageKey('navgroup-${e.code}'),
                        initiallyExpanded: e.code == selectedTop,
                        dense: true,
                        shape: shape,
                        collapsedShape: shape,
                        tilePadding: const EdgeInsets.only(left: 16, right: 8),
                        backgroundColor: Colors.transparent,
                        collapsedBackgroundColor: e.code == selectedTop ? scheme.primary.withValues(alpha: 0.1) : null,
                        leading: Icon(e.icon, color: e.code == selectedTop ? scheme.primary : null),
                        title: Text(
                          e.label,
                          key: Key('nav-${e.code}'),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 14, color: e.code == selectedTop ? scheme.primary : null, fontWeight: e.code == selectedTop ? FontWeight.w600 : null),
                        ),
                        onExpansionChanged: (open) {
                          if (open && e.route != null) onTap(e.route!);
                        },
                        children: [for (final c in e.children) tile(c, selected: c.code == selectedChild, child: true)],
                      ),
                    ),
              ],
            ),
          ),
          const Padding(padding: EdgeInsets.all(16), child: DesignerCredit()),
        ],
      ),
    );
  }
}

class _GlobalSearch extends StatefulWidget {
  const _GlobalSearch({required this.enabled});
  final bool enabled;

  @override
  State<_GlobalSearch> createState() => _GlobalSearchState();
}

class _GlobalSearchState extends State<_GlobalSearch> {
  final _ctrl = TextEditingController();

  @override
  void dispose() {
    _ctrl.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.enabled) return const SizedBox.shrink();
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 460),
      child: TextField(
        controller: _ctrl,
        textInputAction: TextInputAction.search,
        decoration: InputDecoration(
          hintText: context.tr('search.hint'),
          prefixIcon: const Icon(Icons.search, size: 20),
          contentPadding: const EdgeInsets.symmetric(vertical: 8),
        ),
        onSubmitted: (v) {
          final q = v.trim();
          context.go(q.isEmpty ? '/prs' : '/prs?q=${Uri.encodeQueryComponent(q)}');
        },
      ),
    );
  }
}

class _Footer extends StatelessWidget {
  const _Footer();

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: Theme.of(context).dividerColor)),
      ),
      child: Wrap(
        alignment: WrapAlignment.spaceBetween,
        children: [
          Text(
            '© ${DateTime.now().year} VIETBANK PROCUREMENT 360',
            style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant),
          ),
          const DesignerCredit(),
        ],
      ),
    );
  }
}
