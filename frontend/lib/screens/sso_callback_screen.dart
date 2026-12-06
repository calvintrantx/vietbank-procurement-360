import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../widgets/brand_logo.dart';

/// Đích quay về sau khi đăng nhập Microsoft: #/sso?ticket=... Đổi vé một lần lấy phiên rồi để router đưa về trang chủ.
class SsoCallbackScreen extends StatefulWidget {
  const SsoCallbackScreen({super.key, required this.ticket});
  final String? ticket;

  @override
  State<SsoCallbackScreen> createState() => _SsoCallbackScreenState();
}

class _SsoCallbackScreenState extends State<SsoCallbackScreen> {
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _exchange());
  }

  Future<void> _exchange() async {
    final t = widget.ticket;
    if (t == null || t.length < 20) {
      setState(() => _error = context.tr('sso.err.SSO_TICKET_INVALID'));
      return;
    }
    try {
      await context.read<AppState>().loginWithSsoTicket(t);
    } on ApiException catch (e) {
      if (mounted) setState(() => _error = e.code == 'SSO_TICKET_INVALID' ? context.tr('sso.err.SSO_TICKET_INVALID') : context.errorText(e));
    } catch (e) {
      if (mounted) setState(() => _error = context.errorText(e));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 400),
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const BrandLogo(size: 44),
                const SizedBox(height: 24),
                if (_error == null) ...[
                  const CircularProgressIndicator(),
                  const SizedBox(height: 16),
                  Text(context.tr('sso.signing_in')),
                ] else ...[
                  Text(_error!, key: const Key('sso-error'), textAlign: TextAlign.center, style: TextStyle(color: Colors.red.shade700)),
                  const SizedBox(height: 16),
                  FilledButton(onPressed: () => context.go('/login'), child: Text(context.tr('sso.back_to_login'))),
                ],
                const SizedBox(height: 28),
                const DesignerCredit(),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
