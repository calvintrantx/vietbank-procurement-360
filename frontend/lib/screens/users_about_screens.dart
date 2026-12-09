import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/config.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/approval_matrix_tab.dart';
import '../widgets/audit_tab.dart';
import '../widgets/brand_logo.dart';
import '../widgets/common.dart';
import '../widgets/forms.dart';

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

  List<(String, String)> _roleOptions() {
    final isVi = context.read<AppState>().isVi;
    return [
      for (final r in (_roles!['roles'] as List).cast<Map>()) (r['code'] as String, '${r['code']} · ${(isVi ? r['name_vi'] : r['name_en'])}'),
    ];
  }

  void _toast(String msg) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));

  Future<void> _create() async {
    final app = context.read<AppState>();
    final deps = masterOptions(app.master?['departments'] as List? ?? const [], app.locale.languageCode);
    final v = await showFormDialog(
      context,
      title: context.tr('users.add'),
      note: context.tr('users.add.note'),
      fields: [
        FieldSpec('username', context.tr('login.username'), required: true, maxLength: 60),
        FieldSpec('email', 'Email', required: true, maxLength: 200),
        FieldSpec('full_name', context.tr('users.fullname'), required: true, maxLength: 200),
        FieldSpec('title', context.tr('users.jobtitle'), maxLength: 200),
        FieldSpec('password', context.tr('users.initial_password'), required: true, maxLength: 128),
        FieldSpec('department_id', context.tr('users.department'), type: FieldType.select, options: deps),
        FieldSpec('role', context.tr('users.roles'), type: FieldType.select, required: true, options: _roleOptions()),
      ],
    );
    if (v == null || !mounted) return;
    try {
      await app.api.post('/users', {
        'username': v['username'],
        'email': v['email'],
        'full_name': v['full_name'],
        if (v['title'] != null) 'title': v['title'],
        'password': v['password'],
        if (v['department_id'] != null) 'department_id': v['department_id'],
        'roles': [v['role']],
      });
      if (!mounted) return;
      _toast(context.tr('common.saved'));
      await _load();
    } catch (e) {
      if (mounted) _toast(context.errorText(e));
    }
  }

  Future<void> _resetMfa(Map<String, dynamic> u) async {
    final app = context.read<AppState>();
    final reason = await askComment(context, title: '${context.tr('mfa.reset')}: ${u['username']}', required: true, label: context.tr('common.reason'));
    if (reason == null || !mounted) return;
    try {
      await app.api.post('/users/${u['id']}/mfa-reset', {'reason': reason});
      if (!mounted) return;
      showSnack(context, context.tr('mfa.reset_ok'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _edit(Map<String, dynamic> u) async {
    final app = context.read<AppState>();
    final roles = (u['roles'] as List).cast<String>();
    final single = roles.length == 1;
    final v = await showFormDialog(
      context,
      title: '${context.tr('common.edit')}: ${u['username']}',
      note: single ? null : context.tr('users.edit.multirole'),
      fields: [
        FieldSpec('full_name', context.tr('users.fullname'), required: true, initial: u['full_name'] as String, maxLength: 200),
        FieldSpec('title', context.tr('users.jobtitle'), initial: u['title'] as String?, maxLength: 200),
        FieldSpec('status', context.tr('pr.status'), type: FieldType.select, required: true, initial: u['status'] as String, options: [
          ('active', context.tr('users.status.active')),
          ('locked', context.tr('users.status.locked')),
          ('disabled', context.tr('users.status.disabled')),
        ]),
        if (single) FieldSpec('role', context.tr('users.roles'), type: FieldType.select, required: true, initial: roles.first, options: _roleOptions()),
      ],
    );
    if (v == null || !mounted) return;
    final body = <String, dynamic>{
      if (v['full_name'] != u['full_name']) 'full_name': v['full_name'],
      if ((v['title'] ?? '') != (u['title'] ?? '')) 'title': v['title'] ?? '',
      if (v['status'] != u['status']) 'status': v['status'],
      if (single && v['role'] != roles.first) 'roles': [v['role']],
      if (v['status'] == 'active' && u['status'] == 'locked') 'unlock': true,
    };
    if (body.isEmpty) return;
    try {
      await app.api.patch('/users/${u['id']}', body);
      if (!mounted) return;
      _toast(context.tr('common.saved'));
      await _load();
    } catch (e) {
      if (mounted) _toast(context.errorText(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_users == null) return LoadingOrError(error: _error, onRetry: _load);
    final isVi = context.watch<AppState>().isVi;
    final roles = (_roles!['roles'] as List).cast<Map>();
    final perms = (_roles!['permissions'] as List).cast<Map>();
    final canManage = context.watch<AppState>().user!.can('user.manage');
    final canAudit = context.watch<AppState>().user!.can('audit.read');
    final canMatrix = context.watch<AppState>().user!.can('master.read');
    return DefaultTabController(
      length: 2 + (canMatrix ? 1 : 0) + (canAudit ? 1 : 0),
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(child: Text(context.tr('users.title'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700))),
                if (canManage) FilledButton.icon(key: const Key('user-add'), onPressed: _create, icon: const Icon(Icons.person_add_alt_1, size: 18), label: Text(context.tr('users.add'))),
              ],
            ),
            TabBar(
              isScrollable: true,
              tabs: [
                Tab(text: context.tr('nav.users')),
                Tab(text: context.tr('users.matrix')),
                if (canMatrix) Tab(text: context.tr('matrix.title')),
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
                            if (canManage) const DataColumn(label: Text('')),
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
                                  if (canManage)
                                    DataCell(Row(mainAxisSize: MainAxisSize.min, children: [
                                      IconButton(key: Key('user-edit-${u['username']}'), tooltip: context.tr('common.edit'), icon: const Icon(Icons.edit_outlined, size: 18), onPressed: () => _edit(u)),
                                      if (u['mfa_enabled'] == true && u['id'] != context.read<AppState>().user?.id)
                                        IconButton(key: Key('user-mfa-reset-${u['username']}'), tooltip: context.tr('mfa.reset'), icon: const Icon(Icons.phonelink_erase, size: 18), onPressed: () => _resetMfa(u)),
                                    ])),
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
                  if (canMatrix) const ApprovalMatrixTab(),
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
                    Text('${context.tr('srv.server')}: ${context.read<AppState>().servers.active.displayName} (${context.read<AppState>().api.baseUrl})',
                        key: const Key('about-server')),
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
