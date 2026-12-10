import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../core/lan_discovery.dart';
import '../core/server_book.dart';
import 'server_discovery.dart';

/// Dòng "Máy chủ: …  [Đổi]" ở màn hình đăng nhập (chỉ ứng dụng Windows / Android / iOS).
class ServerPickerTile extends StatelessWidget {
  const ServerPickerTile({super.key, this.checking = false});
  final bool checking;

  @override
  Widget build(BuildContext context) {
    final state = context.watch<AppState>();
    final book = state.servers;
    final e = book.active;
    final scheme = Theme.of(context).colorScheme;
    return Container(
      key: const Key('server-tile'),
      padding: const EdgeInsets.fromLTRB(12, 6, 4, 6),
      decoration: BoxDecoration(border: Border.all(color: scheme.outlineVariant), borderRadius: BorderRadius.circular(10)),
      child: Row(
        children: [
          SizedBox(width: 20, height: 20, child: checking ? const CircularProgressIndicator(strokeWidth: 2) : _StatusIcon(entry: e)),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${context.tr('srv.server')}: ${e.displayName}',
                    key: const Key('server-active-name'), style: const TextStyle(fontWeight: FontWeight.w600), overflow: TextOverflow.ellipsis),
                Text(e.hostPort, style: TextStyle(fontSize: 12, color: scheme.onSurfaceVariant), overflow: TextOverflow.ellipsis),
              ],
            ),
          ),
          if (lanDiscoverySupported)
            IconButton(
              key: const Key('server-discover'),
              tooltip: context.tr('srv.discover'),
              icon: const Icon(Icons.wifi_find),
              onPressed: () => showServerDiscovery(context),
            ),
          TextButton(key: const Key('server-change'), onPressed: () => showServerManager(context), child: Text(context.tr('srv.change'))),
        ],
      ),
    );
  }
}

class _StatusIcon extends StatelessWidget {
  const _StatusIcon({required this.entry});
  final ServerEntry entry;

  @override
  Widget build(BuildContext context) {
    if (entry.lastOk == true) return const Icon(Icons.check_circle, color: Colors.green, size: 20);
    if (entry.lastOk == false) return Icon(Icons.error_outline, color: Colors.red.shade700, size: 20);
    return const Icon(Icons.dns_outlined, size: 20);
  }
}

Future<void> showServerManager(BuildContext context) =>
    showDialog<void>(context: context, builder: (_) => ChangeNotifierProvider.value(value: context.read<AppState>(), child: const ServerManagerDialog()));

/// Danh sách địa chỉ máy chủ: chọn, thêm, sửa, xoá, kiểm tra kết nối, xem lịch sử.
class ServerManagerDialog extends StatefulWidget {
  const ServerManagerDialog({super.key});

  @override
  State<ServerManagerDialog> createState() => _ServerManagerDialogState();
}

class _ServerManagerDialogState extends State<ServerManagerDialog> {
  final Set<String> _checking = {};

  Future<void> _test(String url) async {
    final app = context.read<AppState>();
    setState(() => _checking.add(url));
    final r = await probeServer(app.api.httpClient, url);
    await app.servers.recordCheck(url, r);
    if (mounted) setState(() => _checking.remove(url));
  }

  Future<void> _use(ServerEntry e) async {
    final app = context.read<AppState>();
    await app.switchServer(e.url);
    if (mounted) Navigator.of(context).pop();
    // Kiểm tra ngay địa chỉ vừa chọn để biểu tượng trạng thái đúng.
    final r = await probeServer(app.api.httpClient, e.url);
    await app.servers.recordCheck(e.url, r);
  }

  Future<void> _delete(ServerEntry e) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        content: Text(context.tr('srv.confirm_delete', {'n': e.displayName})),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: Text(context.tr('srv.cancel'))),
          FilledButton(key: const Key('server-delete-confirm'), onPressed: () => Navigator.pop(c, true), child: Text(context.tr('srv.delete'))),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    final app = context.read<AppState>();
    await app.servers.remove(e.url);
    app.api.baseUrl = app.servers.activeUrl;
  }

  Future<void> _edit([ServerEntry? e]) async {
    await showDialog<void>(
      context: context,
      builder: (_) => ChangeNotifierProvider.value(value: context.read<AppState>(), child: ServerEditDialog(entry: e)),
    );
  }

  String _history(BuildContext context, ServerEntry e) {
    final used = e.lastUsedAt == null
        ? context.tr('srv.never_used')
        : context.tr('srv.last_used', {'t': formatDateTime(e.lastUsedAt!.toIso8601String()), 'n': e.useCount});
    final String check;
    if (e.lastCheckedAt == null) {
      check = context.tr('srv.unchecked');
    } else if (e.lastOk == true) {
      check = context.tr('srv.ok_at', {'t': formatDateTime(e.lastCheckedAt!.toIso8601String())}) + (e.lastVersion != null ? ' · v${e.lastVersion}' : '');
    } else {
      final ok = e.lastOkAt == null ? '' : ' · ${context.tr('srv.ok_at', {'t': formatDateTime(e.lastOkAt!.toIso8601String())})}';
      check = context.tr('srv.fail_at', {'t': formatDateTime(e.lastCheckedAt!.toIso8601String())}) + ok;
    }
    return '$used\n$check';
  }

  @override
  Widget build(BuildContext context) {
    final app = context.watch<AppState>();
    final book = app.servers;
    final scheme = Theme.of(context).colorScheme;
    return AlertDialog(
      title: Text(context.tr('srv.manage_title')),
      content: SizedBox(
        width: 520,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(context.tr('srv.manage_hint'), style: TextStyle(fontSize: 13, color: scheme.onSurfaceVariant)),
            const SizedBox(height: 12),
            Flexible(
              child: ListView(
                shrinkWrap: true,
                children: [
                  for (final e in book.entries)
                    Card(
                      key: Key('server-row-${e.url}'),
                      margin: const EdgeInsets.only(bottom: 8),
                      child: ListTile(
                        onTap: () => _use(e),
                        leading: Icon(e.url == book.activeUrl ? Icons.radio_button_checked : Icons.radio_button_unchecked,
                            color: e.url == book.activeUrl ? scheme.primary : null),
                        title: Wrap(
                          spacing: 6,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text(e.displayName, style: const TextStyle(fontWeight: FontWeight.w600)),
                            if (e.url == book.activeUrl) _Chip(context.tr('srv.in_use'), scheme.primary),
                            if (e.url == book.defaultUrl) _Chip(context.tr('srv.default'), scheme.tertiary),
                            if (e.builtIn && e.url != book.defaultUrl) _Chip(context.tr('srv.built_in'), scheme.outline),
                          ],
                        ),
                        subtitle: Text('${e.url}\n${_history(context, e)}', style: const TextStyle(fontSize: 12)),
                        isThreeLine: true,
                        trailing: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            _checking.contains(e.url)
                                ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                                : _StatusIcon(entry: e),
                            PopupMenuButton<String>(
                              key: Key('server-menu-${e.url}'),
                              onSelected: (v) {
                                if (v == 'test') _test(e.url);
                                if (v == 'edit') _edit(e);
                                if (v == 'delete') _delete(e);
                              },
                              itemBuilder: (_) => [
                                PopupMenuItem(value: 'test', child: Text(context.tr('srv.test'))),
                                PopupMenuItem(value: 'edit', child: Text(context.tr('srv.edit'))),
                                if (!book.isLocked(e.url)) PopupMenuItem(value: 'delete', child: Text(context.tr('srv.delete'))),
                              ],
                            ),
                          ],
                        ),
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
        if (lanDiscoverySupported)
          OutlinedButton.icon(
            key: const Key('server-manager-discover'),
            onPressed: () => showServerDiscovery(context),
            icon: const Icon(Icons.wifi_find),
            label: Text(context.tr('srv.discover')),
          ),
        FilledButton.icon(key: const Key('server-add'), onPressed: () => _edit(), icon: const Icon(Icons.add), label: Text(context.tr('srv.add'))),
      ],
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip(this.text, this.color);
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
        decoration: BoxDecoration(border: Border.all(color: color), borderRadius: BorderRadius.circular(6)),
        child: Text(text, style: TextStyle(fontSize: 11, color: color)),
      );
}

/// Thêm / sửa một địa chỉ. Bấm Lưu: kiểm tra định dạng, kiểm tra kết nối; nếu không kết nối được thì hỏi "Vẫn lưu"
/// (cho phép thêm trước địa chỉ của mạng khác khi chưa ở đó).
class ServerEditDialog extends StatefulWidget {
  const ServerEditDialog({super.key, this.entry});
  final ServerEntry? entry;

  @override
  State<ServerEditDialog> createState() => _ServerEditDialogState();
}

class _ServerEditDialogState extends State<ServerEditDialog> {
  late final _addr = TextEditingController(text: widget.entry == null ? '' : _shortAddress(widget.entry!.url));
  late final _label = TextEditingController(text: widget.entry?.label ?? '');
  bool _busy = false;
  String? _error;
  ProbeResult? _probe;
  String? _probedUrl;

  /// Hiện địa chỉ gọn (bỏ http:// và /api/v1) để dễ sửa.
  static String _shortAddress(String url) {
    var s = url;
    if (s.startsWith('http://')) s = s.substring(7);
    if (s.endsWith('/api/v1')) s = s.substring(0, s.length - 7);
    return s;
  }

  @override
  void dispose() {
    _addr.dispose();
    _label.dispose();
    super.dispose();
  }

  Future<ProbeResult?> _runProbe() async {
    final url = normalizeServerUrl(_addr.text);
    if (url == null) {
      setState(() => _error = context.tr('srv.invalid'));
      return null;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    final r = await probeServer(context.read<AppState>().api.httpClient, url);
    if (!mounted) return null;
    setState(() {
      _busy = false;
      _probe = r;
      _probedUrl = url;
    });
    return r;
  }

  Future<void> _save() async {
    final url = normalizeServerUrl(_addr.text);
    if (url == null) {
      setState(() => _error = context.tr('srv.invalid'));
      return;
    }
    // Lần bấm đầu: kiểm tra kết nối. Không kết nối được thì nút đổi thành "Vẫn lưu".
    var probe = _probedUrl == url ? _probe : null;
    if (probe == null) {
      probe = await _runProbe();
      if (probe == null || !probe.ok) return;
    }
    if (!mounted) return;
    final app = context.read<AppState>();
    try {
      final ServerEntry saved;
      if (widget.entry == null) {
        saved = await app.servers.add(_addr.text, label: _label.text);
      } else {
        saved = await app.servers.update(widget.entry!.url, input: _addr.text, label: _label.text);
        app.api.baseUrl = app.servers.activeUrl;
      }
      await app.servers.recordCheck(saved.url, probe);
      if (mounted) Navigator.of(context).pop();
    } on FormatException {
      if (!mounted) return;
      setState(() => _error = context.tr('srv.invalid'));
    } on StateError catch (e) {
      if (!mounted) return;
      setState(() => _error = context.tr(e.message == 'LIMIT' ? 'srv.limit' : 'srv.duplicate'));
    }
  }

  @override
  Widget build(BuildContext context) {
    final e0 = widget.entry;
    final builtIn = e0 != null && (e0.builtIn || context.read<AppState>().servers.isLocked(e0.url));
    final url = normalizeServerUrl(_addr.text);
    final failedHere = _probe != null && !_probe!.ok && _probedUrl == url;
    return AlertDialog(
      title: Text(context.tr(widget.entry == null ? 'srv.add' : 'srv.edit')),
      content: SizedBox(
        width: 420,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            TextField(
              key: const Key('server-label'),
              controller: _label,
              maxLength: 40,
              decoration: InputDecoration(labelText: context.tr('srv.label'), hintText: context.tr('srv.label_hint')),
            ),
            TextField(
              key: const Key('server-address'),
              controller: _addr,
              enabled: !builtIn,
              autofocus: widget.entry == null,
              keyboardType: TextInputType.url,
              onChanged: (_) => setState(() => _error = null),
              decoration: InputDecoration(
                labelText: context.tr('srv.address'),
                hintText: context.tr('srv.address_hint'),
                helperText: context.tr('srv.address_help'),
                helperMaxLines: 3,
              ),
            ),
            const SizedBox(height: 12),
            if (_busy)
              Row(children: [
                const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)),
                const SizedBox(width: 8),
                Text(context.tr('srv.checking')),
              ])
            else if (_error != null)
              Text(_error!, key: const Key('server-edit-error'), style: TextStyle(color: Colors.red.shade700))
            else if (_probe != null && _probedUrl == url)
              Text(
                _probe!.ok
                    ? (_probe!.version != null ? context.tr('srv.ok_version', {'v': _probe!.version!}) : context.tr('srv.ok'))
                    : context.tr('srv.err.${_probe!.error ?? 'NETWORK_ERROR'}'),
                key: const Key('server-probe-result'),
                style: TextStyle(color: _probe!.ok ? Colors.green.shade800 : Colors.red.shade700),
              ),
          ],
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('srv.cancel'))),
        OutlinedButton(key: const Key('server-test'), onPressed: _busy ? null : _runProbe, child: Text(context.tr('srv.test'))),
        FilledButton(
          key: const Key('server-save'),
          onPressed: _busy ? null : _save,
          child: Text(context.tr(failedHere ? 'srv.save_anyway' : 'srv.save')),
        ),
      ],
    );
  }
}
