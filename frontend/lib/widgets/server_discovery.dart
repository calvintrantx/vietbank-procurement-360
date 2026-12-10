import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/i18n.dart';
import '../core/lan_discovery.dart';
import '../core/server_book.dart';

Future<void> showServerDiscovery(BuildContext context, {DiscoveryTransport? transport}) => showDialog<void>(
      context: context,
      builder: (_) => ChangeNotifierProvider.value(value: context.read<AppState>(), child: ServerDiscoveryDialog(transport: transport)),
    );

/// Hộp "Tìm máy chủ": quét mạng LAN, liệt kê máy chủ tìm thấy (đã kiểm tra /health), bấm "Dùng" để lưu vào danh sách và chọn.
class ServerDiscoveryDialog extends StatefulWidget {
  const ServerDiscoveryDialog({super.key, this.transport});
  final DiscoveryTransport? transport;

  @override
  State<ServerDiscoveryDialog> createState() => _ServerDiscoveryDialogState();
}

class _ServerDiscoveryDialogState extends State<ServerDiscoveryDialog> {
  final List<DiscoveredServer> _found = [];
  String _phase = 'broadcast';
  bool _busy = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _scan());
  }

  Future<void> _scan() async {
    if (_busy) return;
    final app = context.read<AppState>();
    setState(() {
      _busy = true;
      _found.clear();
      _error = null;
      _phase = 'broadcast';
    });
    try {
      await discoverServers(
        app.api.httpClient,
        transport: widget.transport,
        onFound: (s) {
          if (mounted) setState(() => _found.add(s));
        },
        onPhase: (p) {
          if (mounted) setState(() => _phase = p);
        },
      );
    } catch (_) {
      _error = 'srv.discover_failed';
    }
    if (mounted) setState(() => _busy = false);
  }

  Future<void> _use(DiscoveredServer s) async {
    final app = context.read<AppState>();
    final book = app.servers;
    try {
      final existing = book.find(s.url);
      if (existing == null) {
        await book.add(s.url, label: s.name);
      } else if (existing.label.trim().isEmpty && !existing.builtIn) {
        await book.update(s.url, input: s.url, label: s.name);
      }
      await app.switchServer(s.url);
      await book.recordCheck(s.url, ProbeResult(true, version: s.version));
      if (mounted) Navigator.of(context).pop();
    } on StateError catch (e) {
      if (mounted) setState(() => _error = e.message == 'LIMIT' ? 'srv.limit' : 'srv.discover_failed');
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final book = context.watch<AppState>().servers;
    return AlertDialog(
      key: const Key('discover-dialog'),
      title: Text(context.tr('srv.discover_title')),
      content: SizedBox(
        width: 480,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(context.tr('srv.discover_hint'), style: TextStyle(fontSize: 13, color: scheme.onSurfaceVariant)),
            const SizedBox(height: 12),
            if (_busy)
              Row(children: [
                const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                const SizedBox(width: 10),
                Expanded(child: Text(context.tr(_phase == 'sweep' ? 'srv.discover_sweep' : 'srv.discover_broadcast'), key: const Key('discover-phase'))),
              ]),
            if (!_busy && _found.isEmpty)
              Text(context.tr('srv.discover_none'), key: const Key('discover-none'), style: TextStyle(color: scheme.error)),
            if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(context.tr(_error!), style: TextStyle(color: scheme.error))),
            const SizedBox(height: 8),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                children: [
                  for (final s in _found)
                    Card(
                      key: Key('discover-row-${s.url}'),
                      margin: const EdgeInsets.only(bottom: 8),
                      child: ListTile(
                        leading: const Icon(Icons.check_circle, color: Colors.green),
                        title: Text(s.name, style: const TextStyle(fontWeight: FontWeight.w600)),
                        subtitle: Text([s.hostPort, if (s.version != null && s.version!.isNotEmpty) 'v${s.version}'].join(' · ')),
                        trailing: book.activeUrl == s.url
                            ? Text(context.tr('srv.in_use'), style: TextStyle(color: scheme.primary))
                            : FilledButton(key: Key('discover-use-${s.url}'), onPressed: () => _use(s), child: Text(context.tr('srv.use'))),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('srv.close'))),
        OutlinedButton.icon(
          key: const Key('discover-again'),
          onPressed: _busy ? null : _scan,
          icon: const Icon(Icons.refresh),
          label: Text(context.tr('srv.discover_again')),
        ),
      ],
    );
  }
}
