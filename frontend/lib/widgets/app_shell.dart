import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../ai/copilot_controller.dart';
import '../ai/copilot_panel.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../screens/notification_screens.dart';
import 'brand_logo.dart';

class _NavItem {
  const _NavItem(this.path, this.icon, this.labelKey, this.permission);
  final String path;
  final IconData icon;
  final String labelKey;
  final String? permission;
}

const _items = [
  _NavItem('/dashboard', Icons.space_dashboard_outlined, 'nav.dashboard', 'dashboard.read'),
  _NavItem('/prs', Icons.receipt_long_outlined, 'nav.prs', 'pr.read'),
  _NavItem('/plans', Icons.account_balance_wallet_outlined, 'nav.plans', 'plan.read'),
  _NavItem('/rfqs', Icons.request_quote_outlined, 'nav.rfq', 'rfq.read'),
  _NavItem('/ttms', Icons.description_outlined, 'nav.ttms', 'ttms.read'),
  _NavItem('/contracts', Icons.handshake_outlined, 'nav.contracts', 'contract.read'),
  _NavItem('/tasks', Icons.task_alt_outlined, 'nav.tasks', 'task.read'),
  _NavItem('/analytics', Icons.insights_outlined, 'nav.analytics', 'dashboard.read'),
  _NavItem('/assignments', Icons.swap_horiz, 'nav.assignments', 'pr.assign'),
  _NavItem('/vendors', Icons.storefront_outlined, 'nav.vendors', 'vendor.read'),
  _NavItem('/kpi', Icons.emoji_events_outlined, 'nav.kpi', 'kpi.read'),
  _NavItem('/packages', Icons.inventory_2_outlined, 'nav.packages', 'master.read'),
  _NavItem('/users', Icons.admin_panel_settings_outlined, 'nav.users', 'user.read'),
  _NavItem('/ai-admin', Icons.auto_awesome_outlined, 'nav.ai_admin', 'ai.admin|ai.monitor|ai.kb_manage'),
  _NavItem('/studio', Icons.tune_outlined, 'nav.studio', 'config.read'),
  _NavItem('/about', Icons.info_outline, 'nav.about', null),
];

/// Khung ứng dụng: Sidebar (desktop/tablet) hoặc Drawer (mobile), thanh tìm kiếm toàn cục, đổi theme/ngôn ngữ, footer ghi công.
class AppShell extends StatelessWidget {
  const AppShell({super.key, required this.child, required this.location});
  final Widget child;
  final String location;

  @override
  Widget build(BuildContext context) {
    final state = context.watch<AppState>();
    final user = state.user;
    final visible = _items.where((i) => i.permission == null || i.permission!.split('|').any((p) => user?.can(p) ?? false)).toList();
    final wide = MediaQuery.sizeOf(context).width >= 900;
    final selected = visible.indexWhere((i) => location.startsWith(i.path));

    Widget nav({required bool drawer}) => _Sidebar(
      items: visible,
      selected: selected,
      onTap: (i) {
        if (drawer) Navigator.of(context).pop();
        context.go(visible[i].path);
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
          if (wide) SizedBox(width: 240, child: Material(elevation: 0, child: nav(drawer: false))),
          if (wide) const VerticalDivider(width: 1),
          Expanded(
            child: Stack(
              children: [
                Positioned.fill(
                  child: Column(
                    children: [
                      Expanded(child: child),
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
  const _Sidebar({required this.items, required this.selected, required this.onTap});
  final List<_NavItem> items;
  final int selected;
  final void Function(int) onTap;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return SafeArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Padding(padding: EdgeInsets.fromLTRB(20, 20, 20, 24), child: BrandLogo(size: 36)),
          for (var i = 0; i < items.length; i++)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
              child: ListTile(
                dense: true,
                selected: i == selected,
                selectedTileColor: scheme.primary.withValues(alpha: 0.1),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                leading: Icon(items[i].icon),
                title: Text(context.tr(items[i].labelKey), style: const TextStyle(fontSize: 14)),
                onTap: () => onTap(i),
              ),
            ),
          const Spacer(),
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
