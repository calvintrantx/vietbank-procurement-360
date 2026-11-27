import 'package:material_ui/material_ui.dart';

import '../core/config.dart';
import '../core/theme.dart';

/// PLACEHOLDER LOGO.
/// Logo Vietbank chính thức chưa được cung cấp. Khi có file logo (SVG/PNG) và Brand Guidelines:
///  1. đặt file vào assets/brand/ (vd. assets/brand/vietbank_logo.png) và khai báo trong pubspec.yaml;
///  2. thay phần `_PlaceholderMark` bằng Image.asset(...).
/// Widget này được dùng tại Splash, Login, Sidebar/Dashboard và About.
class BrandLogo extends StatelessWidget {
  const BrandLogo({super.key, this.size = 40, this.showText = true, this.light = false});
  final double size;
  final bool showText;
  final bool light;

  @override
  Widget build(BuildContext context) {
    final textColor = light ? Colors.white : Theme.of(context).colorScheme.onSurface;
    return Semantics(
      label: 'Vietbank Procurement 360 logo (placeholder)',
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          _PlaceholderMark(size: size),
          if (showText) ...[
            SizedBox(width: size * 0.3),
            Flexible(
              child: FittedBox(
                fit: BoxFit.scaleDown,
                alignment: Alignment.centerLeft,
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'VIETBANK',
                      style: TextStyle(
                        fontSize: size * 0.42,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 1.2,
                        color: textColor,
                        height: 1.1,
                      ),
                    ),
                    Text(
                      'PROCUREMENT 360',
                      style: TextStyle(
                        fontSize: size * 0.24,
                        fontWeight: FontWeight.w600,
                        letterSpacing: 2,
                        color: light ? Colors.white70 : BrandColors.accent,
                        height: 1.2,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _PlaceholderMark extends StatelessWidget {
  const _PlaceholderMark({required this.size});
  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: [BrandColors.primary, BrandColors.primaryDark],
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.circular(size * 0.22),
        border: Border.all(color: BrandColors.accent, width: size * 0.05),
      ),
      alignment: Alignment.center,
      child: Text(
        'VB',
        style: TextStyle(color: Colors.white, fontWeight: FontWeight.w900, fontSize: size * 0.4, letterSpacing: -0.5),
      ),
    );
  }
}

/// Dòng ghi công bắt buộc: "Designed by Calvin Tran" (Login, Footer, About).
class DesignerCredit extends StatelessWidget {
  const DesignerCredit({super.key, this.light = false});
  final bool light;

  @override
  Widget build(BuildContext context) {
    final color = light ? Colors.white70 : Theme.of(context).colorScheme.onSurfaceVariant;
    return Text(AppConfig.designer, style: TextStyle(fontSize: 12, color: color, letterSpacing: 0.3));
  }
}
