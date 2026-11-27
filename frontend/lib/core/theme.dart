import 'package:material_ui/material_ui.dart';

/// Brand tokens.
/// PLACEHOLDER: các mã màu dưới đây là tạm thời. Cần thay bằng mã màu trong Brand Guidelines
/// chính thức của Vietbank (do Calvin cung cấp) trước khi Go-live.
class BrandColors {
  static const primary = Color(0xFF0A3D91); // placeholder - xanh đậm
  static const primaryDark = Color(0xFF062A66);
  static const accent = Color(0xFFF5A623); // placeholder - vàng cam
  static const success = Color(0xFF1E8E3E);
  static const warning = Color(0xFFE37400);
  static const danger = Color(0xFFC5221F);
  static const info = Color(0xFF1A73E8);
  static const neutral = Color(0xFF5F6368);
}

ThemeData buildTheme(Brightness brightness) {
  final isDark = brightness == Brightness.dark;
  final scheme = ColorScheme.fromSeed(
    seedColor: BrandColors.primary,
    brightness: brightness,
    primary: isDark ? const Color(0xFF8AB4F8) : BrandColors.primary,
    secondary: BrandColors.accent,
    surface: isDark ? const Color(0xFF15181E) : Colors.white,
  );
  final base = ThemeData(useMaterial3: true, colorScheme: scheme, brightness: brightness, fontFamily: 'BeVietnamPro');
  return base.copyWith(
    scaffoldBackgroundColor: isDark ? const Color(0xFF0E1116) : const Color(0xFFF4F6FA),
    appBarTheme: AppBarTheme(
      backgroundColor: isDark ? const Color(0xFF15181E) : Colors.white,
      foregroundColor: isDark ? Colors.white : const Color(0xFF1F2937),
      elevation: 0,
      scrolledUnderElevation: 1,
    ),
    cardTheme: CardThemeData(
      elevation: 0,
      color: isDark ? const Color(0xFF15181E) : Colors.white,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: isDark ? const Color(0xFF2A2F3A) : const Color(0xFFE3E7EF)),
      ),
      margin: EdgeInsets.zero,
    ),
    inputDecorationTheme: InputDecorationTheme(
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)),
      isDense: true,
      filled: true,
      fillColor: isDark ? const Color(0xFF1B1F27) : const Color(0xFFF9FAFC),
    ),
    dataTableTheme: DataTableThemeData(
      headingRowColor: WidgetStatePropertyAll(isDark ? const Color(0xFF1B1F27) : const Color(0xFFF1F4F9)),
      headingTextStyle: TextStyle(fontWeight: FontWeight.w600, color: isDark ? Colors.white70 : const Color(0xFF374151)),
    ),
  );
}
