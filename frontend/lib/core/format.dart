import 'package:intl/intl.dart';
import 'package:material_ui/material_ui.dart';

import 'theme.dart';

/// Định dạng tiền tệ: VND không có phần thập phân; ngoại tệ 2 chữ số. Dùng dấu phân cách theo ngôn ngữ.
String formatMoney(String? amount, String currency, String lang) {
  if (amount == null) return '';
  final value = num.tryParse(amount);
  if (value == null) return amount;
  final digits = (currency == 'VND' || currency == 'JPY') ? 0 : 2;
  final f = NumberFormat.currency(locale: lang == 'vi' ? 'vi_VN' : 'en_US', symbol: '', decimalDigits: digits);
  return '${f.format(value).trim()} $currency';
}

/// Rút gọn số tiền lớn cho dashboard: 1,2 tỷ / 350 tr (vi) hoặc 1.2B / 350M (en).
String compactVnd(String? amount, String lang) {
  final v = num.tryParse(amount ?? '');
  if (v == null) return '—';
  if (lang == 'vi') {
    if (v >= 1e9) return '${NumberFormat('#,##0.0', 'vi_VN').format(v / 1e9)} tỷ';
    if (v >= 1e6) return '${NumberFormat('#,##0', 'vi_VN').format(v / 1e6)} tr';
    return NumberFormat('#,##0', 'vi_VN').format(v);
  }
  return '${NumberFormat.compact(locale: 'en_US').format(v)} VND';
}

String formatDate(String? iso) {
  if (iso == null || iso.isEmpty) return '—';
  final d = DateTime.tryParse(iso);
  if (d == null) return iso;
  return DateFormat('dd/MM/yyyy').format(d.toLocal());
}

String formatDateTime(String? iso) {
  if (iso == null || iso.isEmpty) return '—';
  final d = DateTime.tryParse(iso);
  if (d == null) return iso;
  return DateFormat('dd/MM/yyyy HH:mm').format(d.toLocal());
}

String isoDate(DateTime d) => DateFormat('yyyy-MM-dd').format(d);

Color statusColor(String status) {
  switch (status) {
    case 'DRAFT':
      return BrandColors.neutral;
    case 'SUBMITTED':
    case 'RFQ':
    case 'QUOTATION':
    case 'EVALUATION':
    case 'NEGOTIATION':
      return BrandColors.info;
    case 'APPROVAL':
      return BrandColors.warning;
    case 'CONTRACTING':
    case 'DELIVERY':
    case 'ACCEPTANCE':
    case 'PAYMENT':
      return const Color(0xFF7B1FA2);
    case 'CLOSED':
    case 'done':
      return BrandColors.success;
    case 'ON_HOLD':
    case 'blocked':
      return BrandColors.warning;
    case 'CANCELLED':
    case 'cancelled':
      return BrandColors.danger;
    case 'in_progress':
      return BrandColors.info;
    default:
      return BrandColors.neutral;
  }
}

Color priorityColor(String p) => switch (p) {
  'critical' => BrandColors.danger,
  'high' => BrandColors.warning,
  'normal' => BrandColors.info,
  _ => BrandColors.neutral,
};
