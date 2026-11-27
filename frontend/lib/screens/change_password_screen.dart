import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import '../widgets/brand_logo.dart';

/// Kiểm tra chính sách mật khẩu phía client (giống backend `checkPasswordPolicy`). Máy chủ vẫn kiểm tra lại.
bool passwordMeetsPolicy(String v) =>
    v.length >= 12 &&
    v.length <= 128 &&
    RegExp(r'[a-z]').hasMatch(v) &&
    RegExp(r'[A-Z]').hasMatch(v) &&
    RegExp(r'[0-9]').hasMatch(v) &&
    RegExp(r'[^A-Za-z0-9]').hasMatch(v);

/// Đổi mật khẩu. Bắt buộc khi tài khoản có cờ mustChangePassword (Admin ban đầu, user mới tạo).
class ChangePasswordScreen extends StatefulWidget {
  const ChangePasswordScreen({super.key});

  @override
  State<ChangePasswordScreen> createState() => _ChangePasswordScreenState();
}

class _ChangePasswordScreenState extends State<ChangePasswordScreen> {
  final _form = GlobalKey<FormState>();
  final _current = TextEditingController();
  final _next = TextEditingController();
  final _confirm = TextEditingController();
  bool _busy = false;
  bool _obscure = true;
  String? _error;

  @override
  void dispose() {
    _current.dispose();
    _next.dispose();
    _confirm.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await context.read<AppState>().changePassword(_current.text, _next.text);
      // Thành công: AppState đã đăng xuất, router tự chuyển về màn hình đăng nhập.
    } on ApiException catch (e) {
      if (!mounted) return;
      setState(() => _error = e.code == 'INVALID_CREDENTIALS' ? context.tr('pwd.wrong_current') : context.errorText(e));
    } catch (e) {
      if (mounted) setState(() => _error = context.errorText(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  InputDecoration _dec(String label) => InputDecoration(
    labelText: label,
    prefixIcon: const Icon(Icons.lock_outline),
    suffixIcon: IconButton(
      icon: Icon(_obscure ? Icons.visibility_outlined : Icons.visibility_off_outlined),
      onPressed: () => setState(() => _obscure = !_obscure),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final state = context.watch<AppState>();
    final forced = state.user?.mustChangePassword ?? false;
    return Scaffold(
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Card(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Form(
                  key: _form,
                  child: AutofillGroup(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        const BrandLogo(size: 40),
                        const SizedBox(height: 24),
                        Text(
                          context.tr('pwd.title'),
                          style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                        ),
                        if (forced) ...[const SizedBox(height: 8), Text(context.tr('pwd.forced'), key: const Key('pwd-forced'))],
                        const SizedBox(height: 20),
                        TextFormField(
                          key: const Key('pwd-current'),
                          controller: _current,
                          obscureText: _obscure,
                          autofillHints: const [AutofillHints.password],
                          decoration: _dec(context.tr('pwd.current')),
                          validator: (v) => (v == null || v.isEmpty) ? context.tr('login.required') : null,
                        ),
                        const SizedBox(height: 14),
                        TextFormField(
                          key: const Key('pwd-new'),
                          controller: _next,
                          obscureText: _obscure,
                          autofillHints: const [AutofillHints.newPassword],
                          decoration: _dec(context.tr('pwd.new')).copyWith(helperText: context.tr('pwd.policy'), helperMaxLines: 3),
                          validator: (v) => passwordMeetsPolicy(v ?? '') ? null : context.tr('pwd.weak'),
                        ),
                        const SizedBox(height: 14),
                        TextFormField(
                          key: const Key('pwd-confirm'),
                          controller: _confirm,
                          obscureText: _obscure,
                          autofillHints: const [AutofillHints.newPassword],
                          onFieldSubmitted: (_) => _submit(),
                          decoration: _dec(context.tr('pwd.confirm')),
                          validator: (v) => v == _next.text ? null : context.tr('pwd.mismatch'),
                        ),
                        if (_error != null) ...[
                          const SizedBox(height: 14),
                          Container(
                            padding: const EdgeInsets.all(10),
                            decoration: BoxDecoration(color: Colors.red.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8)),
                            child: Text(
                              _error!,
                              key: const Key('pwd-error'),
                              style: TextStyle(color: Colors.red.shade700),
                            ),
                          ),
                        ],
                        const SizedBox(height: 22),
                        FilledButton(
                          key: const Key('pwd-submit'),
                          onPressed: _busy ? null : _submit,
                          style: FilledButton.styleFrom(padding: const EdgeInsets.symmetric(vertical: 16)),
                          child: _busy
                              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                              : Text(context.tr('common.save')),
                        ),
                        const SizedBox(height: 8),
                        // Bắt buộc đổi: chỉ cho phép đăng xuất. Tự nguyện: quay về trang chủ (router chuyển /login -> trang chủ theo vai trò).
                        TextButton(
                          key: const Key('pwd-cancel'),
                          onPressed: _busy ? null : () => forced ? state.logout() : context.go('/login'),
                          child: Text(forced ? context.tr('nav.logout') : context.tr('common.cancel')),
                        ),
                        const SizedBox(height: 16),
                        const Center(child: DesignerCredit()),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
