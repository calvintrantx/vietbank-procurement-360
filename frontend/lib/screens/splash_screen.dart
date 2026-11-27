import 'package:material_ui/material_ui.dart';

import '../core/theme.dart';
import '../widgets/brand_logo.dart';

/// Màn hình khởi động (hiển thị logo) trước khi vào màn hình đăng nhập.
class SplashScreen extends StatelessWidget {
  const SplashScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const Scaffold(
      backgroundColor: BrandColors.primary,
      body: Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            BrandLogo(size: 72, light: true),
            SizedBox(height: 32),
            SizedBox(width: 28, height: 28, child: CircularProgressIndicator(color: Colors.white, strokeWidth: 2.5)),
            SizedBox(height: 48),
            DesignerCredit(light: true),
          ],
        ),
      ),
    );
  }
}
