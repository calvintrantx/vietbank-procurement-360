import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import 'ai/copilot_controller.dart';
import 'core/api_client.dart';
import 'core/app_state.dart';
import 'core/config.dart';
import 'core/credential_vault.dart';
import 'core/server_book.dart';
import 'core/site_config.dart';
import 'core/theme.dart';
import 'screens/budget_screens.dart';
import 'screens/plan_import_screen.dart';
import 'screens/procurement_package_screens.dart';
import 'screens/ttns_screen.dart';
import 'screens/ai_admin_screen.dart';
import 'screens/assignment_screens.dart';
import 'screens/analytics_screens.dart';
import 'screens/dashboard_screen.dart';
import 'screens/change_password_screen.dart';
import 'screens/contract_screens.dart';
import 'screens/cash_flow_screens.dart';
import 'screens/kpi_screens.dart';
import 'screens/package_screens.dart';
import 'screens/rfq_screens.dart';
import 'screens/benchmark_screen.dart';
import 'screens/savings_screen.dart';
import 'screens/vendor_mn6_screens.dart';
import 'screens/vendor_mn6b_screens.dart';
import 'screens/vendor_screens.dart';
import 'screens/plan_screens.dart';
import 'screens/ttms_screens.dart';
import 'screens/login_screen.dart';
import 'screens/sso_callback_screen.dart';
import 'screens/notification_screens.dart';
import 'screens/pr_detail_screen.dart';
import 'screens/pr_form_screen.dart';
import 'screens/pr_list_screen.dart';
import 'screens/splash_screen.dart';
import 'screens/task_screens.dart';
import 'screens/security_screen.dart';
import 'screens/studio_screens.dart';
import 'screens/users_about_screens.dart';
import 'screens/menu_config_screen.dart';
import 'screens/org_structure_screen.dart';
import 'widgets/app_shell.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Ứng dụng Windows / Android / iOS: cho phép lưu nhiều địa chỉ máy chủ. Web dùng cùng địa chỉ với trang.
  // Máy chủ theo nơi cài đặt (tệp vbp360_site.json do bộ cài ghi) được ưu tiên hơn cấu hình lúc build.
  final site = kIsWeb
      ? const SiteConfig()
      : (await SiteConfig.loadFile()).mergedOver(const SiteConfig(presets: AppConfig.serverPresets, defaultServer: AppConfig.defaultServer));
  final servers = ServerBook(
    builtInUrl: AppConfig.apiBaseUrl,
    enabled: !kIsWeb,
    presets: site.presets,
    defaultServer: site.defaultServer,
  );
  await servers.load();
  // Ghi nhớ mật khẩu: chỉ ứng dụng cài đặt (kho an toàn của hệ điều hành); Web không hỗ trợ.
  runApp(VbpApp(state: AppState(ApiClient(), servers: servers, vault: CredentialVault(supported: !kIsWeb))));
}

class VbpApp extends StatefulWidget {
  const VbpApp({super.key, required this.state, this.splashDuration = const Duration(milliseconds: 1200)});
  final AppState state;
  final Duration splashDuration;

  @override
  State<VbpApp> createState() => _VbpAppState();
}

class _VbpAppState extends State<VbpApp> {
  late final GoRouter _router;
  late final CopilotController _copilot = CopilotController(widget.state.api);
  bool _splashDone = false;

  @override
  void dispose() {
    _copilot.dispose();
    super.dispose();
  }

  @override
  void initState() {
    super.initState();
    Future.delayed(widget.splashDuration, () {
      if (mounted) setState(() => _splashDone = true);
      _router.refresh();
    });
    _router = GoRouter(
      initialLocation: '/splash',
      refreshListenable: widget.state,
      redirect: (context, s) {
        final loc = s.matchedLocation;
        // Quay về từ đăng nhập Microsoft: giữ nguyên #/sso?ticket=... (không đẩy qua splash làm mất vé).
        if (loc == '/sso' && widget.state.user == null) return null;
        if (!_splashDone) return loc == '/splash' ? null : '/splash';
        final user = widget.state.user;
        if (user == null) return loc == '/login' ? null : '/login';
        // Tài khoản bắt buộc đổi mật khẩu: chỉ được ở màn hình đổi mật khẩu.
        if (user.mustChangePassword) return loc == '/change-password' ? null : '/change-password';
        // SUPER_ADMIN bắt buộc MFA (D-22): chưa bật thì chỉ được ở trang Bảo mật tài khoản.
        if (user.mfaEnrollmentRequired) return loc == '/security' ? null : '/security';
        if (loc == '/login' || loc == '/splash' || loc == '/' || loc == '/sso') return _home(user);
        return null;
      },
      routes: [
        GoRoute(path: '/splash', builder: (_, _) => const SplashScreen()),
        GoRoute(path: '/login', builder: (_, _) => const LoginScreen()),
        GoRoute(path: '/sso', builder: (_, s) => SsoCallbackScreen(ticket: s.uri.queryParameters['ticket'])),
        GoRoute(path: '/change-password', builder: (_, _) => const ChangePasswordScreen()),
        ShellRoute(
          builder: (context, state, child) => AppShell(location: state.uri.toString(), child: child),
          routes: [
            GoRoute(path: '/dashboard', builder: (_, _) => const DashboardScreen()),
            GoRoute(
              path: '/prs',
              builder: (_, s) => PrListScreen(initialQuery: s.uri.queryParameters),
            ),
            GoRoute(path: '/prs/new', builder: (_, _) => const PrFormScreen()),
            GoRoute(
              path: '/prs/:id',
              builder: (_, s) => PrDetailScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!),
            ),
            GoRoute(
              path: '/prs/:id/edit',
              builder: (_, s) => PrFormScreen(id: s.pathParameters['id']),
            ),
            GoRoute(
              path: '/tasks',
              builder: (_, s) => TaskListScreen(key: ValueKey(s.uri.toString()), initialQuery: s.uri.queryParameters),
            ),
            GoRoute(path: '/analytics', builder: (_, _) => const AnalyticsHomeScreen()),
            GoRoute(path: '/analytics/reports', builder: (_, _) => const ReportsScreen()),
            GoRoute(
              path: '/analytics/:id',
              builder: (_, s) => DashboardViewScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!),
            ),
            GoRoute(
              path: '/kpi',
              builder: (_, s) => KpiHomeScreen(key: ValueKey(s.uri.toString()), initialPeriod: s.uri.queryParameters['period']),
            ),
            GoRoute(
              path: '/kpi/evaluations/:id',
              builder: (_, s) => KpiEvaluationScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!),
            ),
            GoRoute(path: '/plans', builder: (_, s) => PlansScreen(key: ValueKey(s.uri.toString()), openId: s.uri.queryParameters['open'])),
            GoRoute(path: '/ttms', builder: (_, s) => TtmsListScreen(key: ValueKey(s.uri.toString()), openId: s.uri.queryParameters['open'])),
            GoRoute(path: '/contracts', builder: (_, s) => ContractsScreen(key: ValueKey(s.uri.toString()), openId: s.uri.queryParameters['open'])),
            GoRoute(path: '/contracts/renewals', builder: (_, _) => const ContractRenewalsScreen()),
            GoRoute(path: '/cash-flow', builder: (_, _) => const CashFlowScreen()),
            GoRoute(path: '/package-overview', builder: (_, _) => const PackageOverviewScreen()),
            GoRoute(path: '/package-dashboard', builder: (_, _) => const PackageDashboardScreen()),
            GoRoute(path: '/assignments', builder: (_, _) => const AssignmentsScreen()),
            GoRoute(path: '/rfqs', builder: (_, s) => RfqListScreen(key: ValueKey(s.uri.toString()), kind: s.uri.queryParameters['kind'])),
            GoRoute(path: '/savings', builder: (_, _) => const SavingsScreen()),
            GoRoute(path: '/benchmark', builder: (_, _) => const BenchmarkScreen()),
            GoRoute(path: '/rfqs/:id', builder: (_, s) => RfqDetailScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!)),
            GoRoute(path: '/vendors', builder: (_, _) => const VendorsScreen()),
            GoRoute(path: '/vendors/contacts', builder: (_, _) => const VendorSignatoriesScreen()),
            GoRoute(path: '/vendors/history', builder: (_, _) => const VendorRelationshipsScreen()),
            GoRoute(path: '/vendors/due-diligence', builder: (_, _) => const VendorDueDiligenceScreen()),
            GoRoute(path: '/vendors/scorecards', builder: (_, _) => const VendorScorecardsScreen()),
            GoRoute(path: '/vendors/status-requests', builder: (_, _) => const VendorStatusRequestsScreen()),
            GoRoute(path: '/vendor-types', builder: (_, _) => const VendorTypesScreen()),
            GoRoute(path: '/documents', builder: (_, _) => const DocumentLibraryScreen()),
            GoRoute(path: '/packages', builder: (_, _) => const PackageTypesScreen()),
            GoRoute(
              path: '/procurement-packages',
              builder: (_, s) => ProcurementPackagesScreen(key: ValueKey(s.uri.toString()), initialQuery: s.uri.queryParameters),
            ),
            GoRoute(
              path: '/procurement-packages/:id',
              builder: (_, s) => PackageDetailScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!),
            ),
            GoRoute(path: '/notifications', builder: (_, _) => const NotificationsScreen()),
            GoRoute(path: '/users', builder: (_, _) => const UsersScreen()),
            GoRoute(path: '/security', builder: (_, _) => const SecurityScreen()),
            GoRoute(path: '/studio', builder: (_, s) => StudioScreen(key: ValueKey(s.uri.toString()), kind: s.uri.queryParameters['kind'])),
            GoRoute(path: '/studio/items/:id', builder: (_, s) => StudioItemScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!)),
            GoRoute(path: '/studio/versions/:id', builder: (_, s) => StudioVersionScreen(key: ValueKey(s.pathParameters['id']), id: s.pathParameters['id']!)),
            GoRoute(path: '/about', builder: (_, _) => const AboutScreen()),
            GoRoute(path: '/admin/menus', builder: (_, _) => const MenuConfigScreen()),
            GoRoute(path: '/org-structure', builder: (_, _) => const OrgStructureScreen()),
            GoRoute(path: '/budgets', builder: (_, _) => const BudgetsScreen()),
            GoRoute(path: '/plan-import', builder: (_, _) => const PlanImportScreen()),
            GoRoute(path: '/ttns', builder: (_, s) => TtnsScreen(key: ValueKey(s.uri.toString()), openId: s.uri.queryParameters['id'])),
            GoRoute(path: '/ai-admin', builder: (_, _) => const AiAdminScreen()),
          ],
        ),
      ],
    );
  }

  /// Trang chủ theo vai trò.
  String _home(CurrentUser u) {
    if (u.can('dashboard.read')) return '/dashboard';
    if (u.can('pr.read')) return '/prs';
    if (u.can('user.manage')) return '/users';
    return '/about';
  }

  @override
  Widget build(BuildContext context) {
    return MultiProvider(
      providers: [
        ChangeNotifierProvider.value(value: widget.state),
        // AI Copilot: trạng thái riêng, lỗi AI không ảnh hưởng các màn hình nghiệp vụ.
        ChangeNotifierProvider.value(value: _copilot),
      ],
      child: Consumer<AppState>(
        builder: (context, state, _) => MaterialApp.router(
          title: AppConfig.appName,
          debugShowCheckedModeBanner: false,
          theme: buildTheme(Brightness.light),
          darkTheme: buildTheme(Brightness.dark),
          themeMode: state.themeMode,
          locale: state.locale,
          supportedLocales: const [Locale('vi'), Locale('en')],
          localizationsDelegates: GlobalMaterialLocalizations.delegates,
          routerConfig: _router,
        ),
      ),
    );
  }
}
