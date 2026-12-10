import 'dart:async';

import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';

/// Đường dẫn trong app cho thực thể của thông báo (chỉ các màn hình đã có).
String? notificationRoute(Map<String, dynamic> n) {
  if (n['event'] == 'ATTENTION_DIGEST') return '/attention';
  final id = n['entity_id']?.toString();
  if (id == null || id.isEmpty) return null;
  return switch (n['entity']) {
    'pr' || 'purchase_request' => '/prs/$id',
    'task' => '/tasks?open=$id',
    'ttms' => '/ttms?open=$id',
    'contract' => '/contracts?open=$id',
    'kpi_evaluation' => '/kpi/evaluations/$id',
    'dashboard' => '/analytics/$id',
    'report' => '/analytics/reports',
    _ => null,
  };
}

/// Chuông thông báo trên thanh trên: số chưa đọc (làm mới mỗi 60 giây), bấm để mở hộp thư.
class NotificationBell extends StatefulWidget {
  const NotificationBell({super.key});

  @override
  State<NotificationBell> createState() => _NotificationBellState();
}

class _NotificationBellState extends State<NotificationBell> {
  int _unread = 0;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _poll();
    _timer = Timer.periodic(const Duration(seconds: 60), (_) => _poll());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _poll() async {
    final state = context.read<AppState>();
    if (!state.isLoggedIn) return;
    try {
      final r = await state.api.get('/notifications/me', query: {'unread': 'true', 'limit': 1}) as Map;
      if (mounted) setState(() => _unread = (r['unread'] as num?)?.toInt() ?? 0);
    } catch (_) {
      // Không làm phiền người dùng khi không lấy được số thông báo.
    }
  }

  @override
  Widget build(BuildContext context) {
    return IconButton(
      key: const Key('notif-bell'),
      tooltip: context.tr('nav.notifications'),
      onPressed: () async {
        await context.push('/notifications');
        _poll();
      },
      icon: Badge(
        isLabelVisible: _unread > 0,
        label: Text(_unread > 99 ? '99+' : '$_unread'),
        child: const Icon(Icons.notifications_outlined),
      ),
    );
  }
}

class NotificationsScreen extends StatefulWidget {
  const NotificationsScreen({super.key});

  @override
  State<NotificationsScreen> createState() => _NotificationsScreenState();
}

class _NotificationsScreenState extends State<NotificationsScreen> {
  List<Map<String, dynamic>>? _items;
  int _unread = 0;
  bool _onlyUnread = false;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final r = await context.read<AppState>().api.get('/notifications/me', query: {'limit': 200, if (_onlyUnread) 'unread': 'true'}) as Map;
      if (!mounted) return;
      setState(() {
        _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _unread = (r['unread'] as num?)?.toInt() ?? 0;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _markRead(Map<String, dynamic> n) async {
    if (n['read_at'] != null) return;
    try {
      await context.read<AppState>().api.post('/notifications/me/${n['id']}/read');
      if (mounted) {
        setState(() {
          n['read_at'] = DateTime.now().toIso8601String();
          _unread = (_unread - 1).clamp(0, 1 << 30);
        });
      }
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _readAll() async {
    try {
      await context.read<AppState>().api.post('/notifications/me/read-all');
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _toTask(Map<String, dynamic> n) async {
    try {
      final t = await context.read<AppState>().api.post('/notifications/me/${n['id']}/task', {}) as Map;
      if (!mounted) return;
      showSnack(context, context.tr('notif.task_created'));
      setState(() => n['task_id'] = t['id']);
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_items == null) return LoadingOrError(error: _error, onRetry: _load);
    final scheme = Theme.of(context).colorScheme;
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
              Text(context.tr('nav.notifications'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(width: 8),
              Text(context.tr('notif.unread', {'n': _unread}), style: TextStyle(color: scheme.onSurfaceVariant)),
              FilterChip(
                label: Text(context.tr('notif.only_unread')),
                selected: _onlyUnread,
                onSelected: (v) {
                  setState(() => _onlyUnread = v);
                  _load();
                },
              ),
              if (_unread > 0) TextButton.icon(key: const Key('notif-read-all'), onPressed: _readAll, icon: const Icon(Icons.done_all), label: Text(context.tr('notif.read_all'))),
            ],
          ),
          const SizedBox(height: 12),
          if (_items!.isEmpty) Padding(padding: const EdgeInsets.all(24), child: Text(context.tr('notif.empty'))),
          for (final n in _items!)
            Card(
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                leading: Icon(n['read_at'] == null ? Icons.mark_email_unread_outlined : Icons.drafts_outlined, color: n['read_at'] == null ? scheme.primary : scheme.outline),
                title: Text('${n['title'] ?? ''}', style: TextStyle(fontWeight: n['read_at'] == null ? FontWeight.w700 : FontWeight.w500)),
                subtitle: Text('${n['body'] ?? ''}\n${formatDateTime('${n['created_at']}')}', maxLines: 4, overflow: TextOverflow.ellipsis),
                isThreeLine: true,
                trailing: PopupMenuButton<String>(
                  onSelected: (v) => switch (v) {
                    'read' => _markRead(n),
                    'task' => _toTask(n),
                    _ => null,
                  },
                  itemBuilder: (_) => [
                    if (n['read_at'] == null) PopupMenuItem(value: 'read', child: Text(context.tr('notif.mark_read'))),
                    if (n['task_id'] == null) PopupMenuItem(value: 'task', child: Text(context.tr('notif.to_task'))),
                  ],
                ),
                onTap: () async {
                  await _markRead(n);
                  final route = notificationRoute(n);
                  if (route != null && context.mounted) context.go(route);
                },
              ),
            ),
        ],
      ),
    );
  }
}
