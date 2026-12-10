import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/browser_nav.dart';
import '../core/config.dart';
import '../core/i18n.dart';
import '../core/theme.dart';
import '../widgets/brand_logo.dart';
import '../widgets/server_picker.dart';

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _form = GlobalKey<FormState>();
  final _user = TextEditingController();
  final _pass = TextEditingController();
  final _otp = TextEditingController();
  bool _busy = false;
  bool _needOtp = false;
  bool _obscure = true;
  String? _error;
  bool _ssoEnabled = false;
  bool _checkingServer = false;

  /// Ô "Ghi nhớ mật khẩu" (chỉ ứng dụng cài đặt, khi máy chủ cho phép).
  bool _remember = false;

  /// Máy chủ đã hỏi chính sách ghi nhớ / đã điền mật khẩu đã lưu (đổi máy chủ thì hỏi lại).
  String? _optionsFor;

  /// Mã lỗi SSO backend trả về qua #/login?sso_error=... (xem backend/src/modules/sso/routes.ts).
  static const ssoErrors = {
    'SSO_INVALID_STATE', 'SSO_CANCELLED', 'SSO_TOKEN_INVALID', 'SSO_IDP_UNAVAILABLE', 'SSO_NO_ACCOUNT',
    'SSO_ACCOUNT_LOCKED', 'SSO_ACCOUNT_INACTIVE', 'SSO_NOT_ALLOWED_FOR_ROLE', 'SSO_ACCOUNT_LINKED_ELSEWHERE',
  };

  @override
  void initState() {
    super.initState();
    if (kIsWeb) {
      final code = Uri.tryParse(Uri.base.fragment)?.queryParameters['sso_error'];
      if (code != null) _error = 'sso.err.${ssoErrors.contains(code) ? code : 'GENERIC'}';
      _loadSsoConfig();
    }
    if (context.read<AppState>().servers.enabled) {
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        await _checkServer();
        await _loadRemembered();
      });
    }
  }

  /// Hỏi máy chủ có cho ghi nhớ mật khẩu không; có thì điền tài khoản + mật khẩu đã lưu cho máy chủ này.
  Future<void> _loadRemembered() async {
    if (!mounted) return;
    final app = context.read<AppState>();
    if (!app.vault.supported) return;
    final url = app.api.baseUrl;
    _optionsFor = url;
    final allowed = await app.loadLoginOptions();
    if (!mounted || app.api.baseUrl != url) return;
    final saved = allowed ? await app.savedCredential() : null;
    if (!mounted || app.api.baseUrl != url) return;
    setState(() {
      if (saved != null) {
        _user.text = saved.username;
        _pass.text = saved.password;
        _remember = true;
      } else {
        _remember = false;
        // Đổi sang máy chủ khác: không giữ mật khẩu đã điền sẵn của máy chủ trước.
        if (_prefilled) _pass.clear();
      }
      _prefilled = saved != null;
    });
  }

  bool _prefilled = false;

  /// Ứng dụng cài đặt: kiểm tra máy chủ đang dùng, tự chuyển sang địa chỉ đã lưu khác nếu không phản hồi.
  Future<bool> _checkServer() async {
    if (!mounted) return false;
    setState(() => _checkingServer = true);
    var switched = false;
    try {
      switched = await context.read<AppState>().ensureReachableServer();
    } finally {
      if (mounted) setState(() => _checkingServer = false);
    }
    return switched;
  }

  Future<void> _loadSsoConfig() async {
    try {
      final cfg = await context.read<AppState>().api.get('/auth/sso/config') as Map;
      if (mounted) setState(() => _ssoEnabled = cfg['enabled'] == true);
    } catch (_) {
      // Không lấy được cấu hình SSO: chỉ hiển thị đăng nhập bằng tài khoản ứng dụng.
    }
  }

  void _ssoLogin() {
    setState(() => _busy = true);
    if (!openInSameTab('${AppConfig.apiBaseUrl}/auth/sso/entra/start')) setState(() => _busy = false);
  }

  @override
  void dispose() {
    _user.dispose();
    _pass.dispose();
    _otp.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final app = context.read<AppState>()..loginNotice = null;
      await app.login(_user.text, _pass.text, otp: _needOtp ? _otp.text : null, remember: _remember && app.rememberPasswordAllowed == true);
    } on ApiException catch (e) {
      if (!mounted) return;
      final app = context.read<AppState>();
      if ((e.code == 'NETWORK_ERROR' || e.code == 'TIMEOUT') && app.servers.enabled) {
        // Mất kết nối (vd. vừa đổi mạng): thử các địa chỉ đã lưu; không tự gửi lại mật khẩu sang máy chủ khác.
        final switched = await _checkServer();
        if (!mounted) return;
        setState(() => _error = switched
            ? context.tr('srv.retry_switched', {'n': app.servers.active.displayName})
            : context.tr('srv.unreachable_all', {'n': app.servers.active.displayName}));
        app.serverSwitchNotice = null;
        return;
      }
      setState(() {
        if (e.code == 'MFA_REQUIRED') {
          _needOtp = true;
        } else {
          _error = context.errorText(e);
        }
      });
    } catch (e) {
      if (mounted) setState(() => _error = context.errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = context.watch<AppState>();
    if (state.vault.supported && _optionsFor != null && _optionsFor != state.api.baseUrl) {
      _optionsFor = state.api.baseUrl;
      WidgetsBinding.instance.addPostFrameCallback((_) => _loadRemembered());
    }
    final wide = MediaQuery.sizeOf(context).width >= 900;
    final form = _buildForm(context, state);
    return Scaffold(
      body: wide
          ? Row(
              children: [
                Expanded(child: _BrandPanel()),
                Expanded(
                  child: Center(
                    child: SingleChildScrollView(padding: const EdgeInsets.all(32), child: form),
                  ),
                ),
              ],
            )
          : Center(
              child: SingleChildScrollView(padding: const EdgeInsets.all(20), child: form),
            ),
    );
  }

  Widget _buildForm(BuildContext context, AppState state) {
    return ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 400),
      child: Form(
        key: _form,
        child: AutofillGroup(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  // Màn hình hẹp (điện thoại, tiếng Anh): thu nhỏ logo thay vì tràn hàng.
                  const Flexible(
                    child: FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: BrandLogo(size: 44)),
                  ),
                  TextButton(
                    onPressed: () => state.setLocale(state.isVi ? 'en' : 'vi'),
                    child: Text(state.isVi ? 'English' : 'Tiếng Việt'),
                  ),
                ],
              ),
              const SizedBox(height: 32),
              Text(context.tr('login.title'), style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(height: 4),
              Text(context.tr('app.tagline'), style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant)),
              const SizedBox(height: 24),
              if (state.servers.enabled) ...[
                ServerPickerTile(checking: _checkingServer),
                if (state.serverSwitchNotice != null && _error == null) ...[
                  const SizedBox(height: 8),
                  Text(
                    context.tr('srv.switched', {'n': state.serverSwitchNotice!}),
                    key: const Key('server-switch-notice'),
                    style: TextStyle(fontSize: 13, color: Colors.orange.shade900),
                  ),
                ],
                const SizedBox(height: 16),
              ],
              TextFormField(
                key: const Key('login-username'),
                controller: _user,
                autofillHints: const [AutofillHints.username],
                textInputAction: TextInputAction.next,
                decoration: InputDecoration(labelText: context.tr('login.username'), prefixIcon: const Icon(Icons.person_outline)),
                validator: (v) => (v == null || v.trim().isEmpty) ? context.tr('login.required') : null,
              ),
              const SizedBox(height: 14),
              TextFormField(
                key: const Key('login-password'),
                controller: _pass,
                obscureText: _obscure,
                autofillHints: const [AutofillHints.password],
                onFieldSubmitted: (_) => _submit(),
                decoration: InputDecoration(
                  labelText: context.tr('login.password'),
                  prefixIcon: const Icon(Icons.lock_outline),
                  suffixIcon: IconButton(
                    icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
                    onPressed: () => setState(() => _obscure = !_obscure),
                  ),
                ),
                validator: (v) => (v == null || v.isEmpty) ? context.tr('login.required') : null,
              ),
              if (state.vault.supported && state.rememberPasswordAllowed == true) ...[
                const SizedBox(height: 6),
                CheckboxListTile(
                  key: const Key('login-remember'),
                  value: _remember,
                  dense: true,
                  contentPadding: EdgeInsets.zero,
                  controlAffinity: ListTileControlAffinity.leading,
                  title: Text(context.tr('login.remember')),
                  subtitle: Text(context.tr('login.remember_hint'), style: const TextStyle(fontSize: 12)),
                  onChanged: _busy
                      ? null
                      : (v) {
                          setState(() => _remember = v == true);
                          // Bỏ tick: xoá ngay mật khẩu đã lưu cho máy chủ này.
                          if (v != true) context.read<AppState>().forgetSavedPassword();
                        },
                ),
              ],
              if (_needOtp) ...[
                const SizedBox(height: 14),
                Text(context.tr('login.mfa_hint'), style: const TextStyle(fontSize: 13)),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _otp,
                  autofocus: true,
                  keyboardType: TextInputType.number,
                  maxLength: 6,
                  onFieldSubmitted: (_) => _submit(),
                  decoration: InputDecoration(labelText: context.tr('login.otp'), prefixIcon: const Icon(Icons.pin_outlined)),
                  validator: (v) => (v == null || !RegExp(r'^\d{6}$').hasMatch(v)) ? context.tr('login.required') : null,
                ),
              ],
              if (_error == null && state.loginNotice != null) ...[
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(color: Colors.green.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8)),
                  child: Text(
                    context.tr(state.loginNotice!),
                    key: const Key('login-notice'),
                    style: TextStyle(color: Colors.green.shade800),
                  ),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 14),
                Container(
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(color: Colors.red.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8)),
                  child: Text(
                    _error!.startsWith('sso.err.') ? context.tr(_error!) : _error!,
                    key: const Key('login-error'),
                    style: TextStyle(color: Colors.red.shade700),
                  ),
                ),
              ],
              const SizedBox(height: 22),
              FilledButton(
                key: const Key('login-submit'),
                onPressed: _busy ? null : _submit,
                style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
                child: _busy
                    ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : Text(context.tr('login.submit')),
              ),
              if (_ssoEnabled) ...[
                const SizedBox(height: 12),
                Row(children: [
                  const Expanded(child: Divider()),
                  Padding(padding: const EdgeInsets.symmetric(horizontal: 8), child: Text(context.tr('login.or'), style: const TextStyle(fontSize: 12))),
                  const Expanded(child: Divider()),
                ]),
                const SizedBox(height: 12),
                OutlinedButton.icon(
                  key: const Key('login-sso-microsoft'),
                  onPressed: _busy ? null : _ssoLogin,
                  icon: const Icon(Icons.business_outlined),
                  label: Text(context.tr('login.sso_microsoft')),
                  style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 14)),
                ),
              ],
              if (AppConfig.demoMode) ...[
                const SizedBox(height: 18),
                ExpansionTile(
                  tilePadding: EdgeInsets.zero,
                  title: Text(context.tr('login.demo'), style: const TextStyle(fontSize: 13)),
                  children: [
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        for (final u in const [
                          'director',
                          'manager',
                          'lead.it',
                          'buyer1',
                          'admin',
                          'auditor',
                          'committee',
                          'finance',
                          'legal',
                          'requestor',
                          'guest',
                        ])
                          ActionChip(
                            label: Text(u, style: const TextStyle(fontSize: 12)),
                            onPressed: () => setState(() => _user.text = u),
                          ),
                      ],
                    ),
                  ],
                ),
              ],
              const SizedBox(height: 28),
              const Center(child: DesignerCredit()),
            ],
          ),
        ),
      ),
    );
  }
}

class _BrandPanel extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Container(
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          colors: [BrandColors.primary, BrandColors.primaryDark],
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
      ),
      padding: const EdgeInsets.all(48),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const BrandLogo(size: 56, light: true),
          const Spacer(),
          Text(
            AppConfig.appName,
            style: const TextStyle(color: Colors.white, fontSize: 30, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 12),
          Text(context.tr('about.desc'), style: const TextStyle(color: Colors.white70, fontSize: 15, height: 1.5)),
          const Spacer(),
          const DesignerCredit(light: true),
        ],
      ),
    );
  }
}
