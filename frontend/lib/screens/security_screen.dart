import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../core/app_state.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';

/// Bảo mật tài khoản: bật / tắt xác thực 2 lớp (TOTP) cho chính người dùng.
/// Mã QR chỉ hiển thị trên màn hình này, bí mật không được ghi log.
class SecurityScreen extends StatefulWidget {
  const SecurityScreen({super.key});

  @override
  State<SecurityScreen> createState() => _SecurityScreenState();
}

class _SecurityScreenState extends State<SecurityScreen> {
  bool? _enabled;
  Object? _error;
  bool _busy = false;
  Map<String, dynamic>? _setup; // {secret, otpauthUrl}
  final _otp = TextEditingController();
  final _password = TextEditingController();

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    _otp.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final me = await context.read<AppState>().api.get('/auth/me') as Map;
      if (mounted) setState(() { _enabled = me['mfaEnabled'] == true; _error = null; });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<void> Function() call) async {
    setState(() => _busy = true);
    try {
      await call();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _start() => _run(() async {
    final r = await context.read<AppState>().api.post('/auth/mfa/setup') as Map;
    if (mounted) setState(() { _setup = r.cast<String, dynamic>(); _otp.clear(); });
  });

  Future<void> _enable() => _run(() async {
    await context.read<AppState>().api.post('/auth/mfa/enable', {'otp': _otp.text.trim()});
    if (!mounted) return;
    setState(() { _enabled = true; _setup = null; _otp.clear(); });
    showSnack(context, context.tr('mfa.enabled_ok'));
    await context.read<AppState>().reloadAfterMfa();
  });

  Future<void> _disable() => _run(() async {
    await context.read<AppState>().api.post('/auth/mfa/disable', {'password': _password.text, 'otp': _otp.text.trim()});
    if (!mounted) return;
    setState(() { _enabled = false; _otp.clear(); _password.clear(); });
    showSnack(context, context.tr('mfa.disabled_ok'));
  });

  @override
  Widget build(BuildContext context) {
    final enabled = _enabled;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(context.tr('mfa.title'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 12),
        if (enabled == null)
          SizedBox(height: 160, child: LoadingOrError(error: _error, onRetry: _load))
        else
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 640),
            child: SectionCard(
              title: enabled ? context.tr('mfa.on') : context.tr('mfa.off'),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(context.tr('mfa.intro')),
                const SizedBox(height: 12),
                if (!enabled && _setup == null) FilledButton(key: const Key('mfa-start'), onPressed: _busy ? null : _start, child: Text(context.tr('mfa.start'))),
                if (!enabled && _setup != null) ...[
                  Text(context.tr('mfa.scan')),
                  const SizedBox(height: 8),
                  Center(child: QrImageView(key: const Key('mfa-qr'), data: _setup!['otpauthUrl'] as String, size: 200, backgroundColor: Colors.white)),
                  const SizedBox(height: 8),
                  Text(context.tr('mfa.manual_key')),
                  Row(children: [
                    Expanded(child: SelectableText(_setup!['secret'] as String, key: const Key('mfa-secret'), style: const TextStyle(fontFamily: 'monospace', fontSize: 16))),
                    IconButton(
                      tooltip: context.tr('doc.copy'),
                      icon: const Icon(Icons.copy, size: 18),
                      onPressed: () async {
                        await Clipboard.setData(ClipboardData(text: _setup!['secret'] as String));
                        if (context.mounted) showSnack(context, context.tr('doc.copied'));
                      },
                    ),
                  ]),
                  const SizedBox(height: 8),
                  TextField(key: const Key('mfa-otp'), controller: _otp, keyboardType: TextInputType.number, maxLength: 6, decoration: InputDecoration(labelText: context.tr('mfa.otp'))),
                  const SizedBox(height: 8),
                  Row(children: [
                    FilledButton(key: const Key('mfa-enable'), onPressed: _busy ? null : _enable, child: Text(context.tr('mfa.enable'))),
                    const SizedBox(width: 8),
                    TextButton(onPressed: _busy ? null : () => setState(() => _setup = null), child: Text(context.tr('common.cancel'))),
                  ]),
                ],
                if (enabled && (context.read<AppState>().user?.isSuperAdmin ?? false)) Text(context.tr('mfa.mandatory_note')),
                if (enabled && !(context.read<AppState>().user?.isSuperAdmin ?? false)) ...[
                  Text(context.tr('mfa.disable_hint')),
                  const SizedBox(height: 8),
                  TextField(key: const Key('mfa-password'), controller: _password, obscureText: true, decoration: InputDecoration(labelText: context.tr('pwd.current'))),
                  const SizedBox(height: 8),
                  TextField(key: const Key('mfa-otp'), controller: _otp, keyboardType: TextInputType.number, maxLength: 6, decoration: InputDecoration(labelText: context.tr('mfa.otp'))),
                  const SizedBox(height: 8),
                  OutlinedButton(key: const Key('mfa-disable'), onPressed: _busy ? null : _disable, child: Text(context.tr('mfa.disable'))),
                ],
              ]),
            ),
          ),
      ],
    );
  }
}
