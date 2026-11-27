import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/config.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/audit_tab.dart';
import '../widgets/brand_logo.dart';
import '../widgets/common.dart';

/// Danh sách người dùng + Ma trận phân quyền hiện hành (đọc từ API /roles).
class UsersScreen extends StatefulWidget {
  const UsersScreen({super.key});

  @override
  State<UsersScreen> createState() => _UsersScreenState();
}

class _UsersScreenState extends State<UsersScreen> {
  List<Map<String, dynamic>>? _users;
  Map<String, dynamic>? _roles;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    final api = context.read<AppState>().api;
    try {
      final manage = context.read<AppState>().user!.can('user.manage');
      final u = await api.get('/users', query: {if (manage) 'include_inactive': 'true'}) as Map;
      final r = await api.get('/roles') as Map;
      if (!mounted) return;
      setState(() {
        _users = (u['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _roles = r.cast<String, dynamic>();
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_users == null) return LoadingOrError(error: _error, onRetry: _load);
    final isVi = context.watch<AppState>().isVi;
    final roles = (_roles!['roles'] as List).cast<Map>();
    final perms = (_roles!['permissions'] as List).cast<Map>();
    final canAudit = context.watch<AppState>().user!.can('audit.read');
    return DefaultTabController(
      length: canAudit ? 3 : 2,
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(context.tr('users.title'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
            TabBar(
              isScrollable: true,
              tabs: [
                Tab(text: context.tr('nav.users')),
                Tab(text: context.tr('users.matrix')),
                if (canAudit) Tab(text: context.tr('nav.audit')),
              ],
            ),
            const SizedBox(height: 8),
            Expanded(
              child: TabBarView(
                children: [
                  Card(
                    clipBehavior: Clip.antiAlias,
                    child: SingleChildScrollView(
                      child: SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: DataTable(
                          columns: [
                            DataColumn(label: Text(context.tr('login.username'))),
                            const DataColumn(label: Text('Họ tên / Name')),
                            const DataColumn(label: Text('Team')),
                            DataColumn(label: Text(context.tr('users.roles'))),
                            DataColumn(label: Text(context.tr('pr.status'))),
                            const DataColumn(label: Text('MFA')),
                            const DataColumn(label: Text('Last login')),
                          ],
                          rows: [
                            for (final u in _users!)
                              DataRow(
                                cells: [
                                  DataCell(Text(u['username'] as String)),
                                  DataCell(Text(u['full_name'] as String)),
                                  DataCell(Text((u['team_name'] ?? u['department_name'] ?? '—') as String)),
                                  DataCell(Text((u['roles'] as List).join(', '))),
                                  DataCell(Text(u['status'] as String)),
                                  DataCell(Icon(u['mfa_enabled'] == true ? Icons.verified_user : Icons.remove, size: 16)),
                                  DataCell(Text(formatDateTime(u['last_login_at'] as String?))),
                                ],
                              ),
                          ],
                        ),
                      ),
                    ),
                  ),
                  Card(
                    clipBehavior: Clip.antiAlias,
                    child: SingleChildScrollView(
                      child: SingleChildScrollView(
                        scrollDirection: Axis.horizontal,
                        child: DataTable(
                          columnSpacing: 14,
                          columns: [
                            const DataColumn(label: Text('Permission')),
                            for (final r in roles)
                              DataColumn(
                                label: Tooltip(
                                  message: (isVi ? r['name_vi'] : r['name_en']).toString(),
                                  child: Text(r['code'] as String, style: const TextStyle(fontSize: 11)),
                                ),
                              ),
                          ],
                          rows: [
                            for (final p in perms)
                              DataRow(
                                cells: [
                                  DataCell(
                                    Tooltip(
                                      message: (p['description'] ?? '').toString(),
                                      child: Text(p['code'] as String, style: const TextStyle(fontSize: 12)),
                                    ),
                                  ),
                                  for (final r in roles)
                                    DataCell(
                                      Text(
                                        ((r['permissions'] as Map)[p['code']] ?? '') as String,
                                        style: TextStyle(
                                          fontSize: 11,
                                          color: (r['permissions'] as Map)[p['code']] == 'all' ? Colors.green.shade700 : null,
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
                  if (canAudit) const AuditTab(),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class AboutScreen extends StatelessWidget {
  const AboutScreen({super.key});

  @override
  Widget build(BuildContext context) {
    context.watch<AppState>();
    return ListView(
      padding: const EdgeInsets.all(24),
      children: [
        Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 720),
            child: Card(
              child: Padding(
                padding: const EdgeInsets.all(28),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const BrandLogo(size: 56),
                    const SizedBox(height: 24),
                    Text(AppConfig.appName, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w800)),
                    const SizedBox(height: 8),
                    Text(context.tr('about.desc'), style: const TextStyle(height: 1.5)),
                    const SizedBox(height: 16),
                    Text('${context.tr('about.version')}: ${AppConfig.version}'),
                    const SizedBox(height: 4),
                    const Text('Flutter · Node.js/TypeScript REST API · PostgreSQL · Docker'),
                    const Divider(height: 32),
                    Text(context.tr('about.brand_note'), style: const TextStyle(fontSize: 13)),
                    const SizedBox(height: 6),
                    Text(context.tr('about.demo_note'), style: const TextStyle(fontSize: 13)),
                    const SizedBox(height: 24),
                    const Text(AppConfig.designer, style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
                  ],
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}
