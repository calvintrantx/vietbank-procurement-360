import 'dart:math' as math;

import 'package:intl/intl.dart' hide TextDirection;
import 'package:material_ui/material_ui.dart';

import '../core/format.dart';
import '../core/i18n.dart';
import '../core/theme.dart';

/// Biểu đồ cho dashboard phân tích, vẽ bằng CustomPainter / widget (không phụ thuộc thư viện ngoài).
/// Đầu vào là kết quả `POST /analytics/query` (cột chiều / chỉ số + các dòng). Không có số liệu cứng.

const chartPalette = <Color>[
  BrandColors.primary,
  BrandColors.accent,
  Color(0xFF1E8E3E),
  Color(0xFF7B1FA2),
  Color(0xFF00838F),
  Color(0xFFC5221F),
  Color(0xFF5D4037),
  Color(0xFF3949AB),
  Color(0xFF9E9D24),
  Color(0xFFD81B60),
];

Color seriesColor(int i) => chartPalette[i % chartPalette.length];

/// Một cột của kết quả truy vấn.
class QCol {
  QCol(Map<String, dynamic> j)
    : key = j['key'] as String,
      isMeasure = j['kind'] == 'measure',
      labelVi = (j['label'] as List)[0].toString(),
      labelEn = (j['label'] as List)[1].toString(),
      type = j['type'] as String?,
      unit = j['unit'] as String?,
      grain = j['grain'] as String?,
      masked = j['masked'] == true,
      partial = j['partial'] == true;

  final String key;
  final bool isMeasure;
  final String labelVi;
  final String labelEn;
  final String? type;
  final String? unit;
  final String? grain;
  final bool masked;
  final bool partial;

  String label(String lang) => lang == 'en' ? labelEn : labelVi;

  /// Khoá chiều gốc (bỏ hậu tố __grain) dùng cho drill-down.
  String get baseKey => grain != null && key.endsWith('__$grain') ? key.substring(0, key.length - grain!.length - 2) : key;
}

/// Kết quả truy vấn phân tích.
class QResult {
  QResult(Map<String, dynamic> j)
    : dataset = j['dataset'] as String,
      cols = (j['columns'] as List).map((e) => QCol((e as Map).cast<String, dynamic>())).toList(),
      rows = (j['rows'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList(),
      truncated = j['truncated'] == true,
      financial = j['financial'] as String? ?? 'N/A';

  final String dataset;
  final List<QCol> cols;
  final List<Map<String, dynamic>> rows;
  final bool truncated;
  final String financial;

  List<QCol> get dims => cols.where((c) => !c.isMeasure).toList();
  List<QCol> get measures => cols.where((c) => c.isMeasure).toList();
  bool get hasCompare => rows.isNotEmpty && measures.isNotEmpty && rows.first.containsKey('${measures.first.key}__prev');
}

double? toNum(dynamic v) {
  if (v == null) return null;
  if (v is num) return v.toDouble();
  return double.tryParse(v.toString());
}

String _numFmt(String pattern, String lang, num v) => NumberFormat(pattern, lang == 'vi' ? 'vi_VN' : 'en_US').format(v);

/// Định dạng giá trị chỉ số theo đơn vị (COUNT, VND, PERCENT, DAYS, HOURS, NUMBER, SCORE).
String formatMeasure(dynamic raw, String? unit, String lang, {bool compact = true}) {
  final v = toNum(raw);
  if (v == null) return '—';
  switch (unit) {
    case 'VND':
      if (!compact) return '${_numFmt('#,##0', lang, v)} VND';
      final s = compactVnd(v.abs().toString(), lang);
      return v < 0 ? '-$s' : s;
    case 'PERCENT':
      return '${_numFmt('#,##0.##', lang, v)}%';
    case 'DAYS':
      return '${_numFmt('#,##0.#', lang, v)} ${lang == 'vi' ? 'ngày' : 'days'}';
    case 'HOURS':
      return '${_numFmt('#,##0.#', lang, v)} ${lang == 'vi' ? 'giờ' : 'h'}';
    case 'COUNT':
      return _numFmt('#,##0', lang, v);
    default:
      return _numFmt('#,##0.##', lang, v);
  }
}

/// Định dạng giá trị chiều (ngày, có/không, trống).
String formatDim(dynamic v, QCol c, String lang) {
  if (v == null || (v is String && v.isEmpty)) return lang == 'vi' ? '(trống)' : '(blank)';
  if (c.type == 'boolean' || v is bool) {
    final b = v == true || v == 'true';
    return lang == 'vi' ? (b ? 'Có' : 'Không') : (b ? 'Yes' : 'No');
  }
  if (c.type == 'date' && c.grain == null) return formatDate(v.toString());
  if (c.type == 'date' && c.grain == 'day') return formatDate(v.toString());
  // Mã liệt kê (trạng thái, loại...) hiển thị theo nhãn song ngữ
  if (v is String) return enumLabel(lang, v);
  return v.toString();
}

/// Điểm dữ liệu được chọn để drill-down: danh sách {key, grain, value}.
typedef PointCallback = void Function(List<Map<String, dynamic>> point, String caption);

List<Map<String, dynamic>> pointOf(QResult r, Map<String, dynamic> row) => [
  for (final d in r.dims) {'key': d.baseKey, 'grain': ?d.grain, 'value': row[d.key]},
];

String captionOf(QResult r, Map<String, dynamic> row, String lang) {
  final parts = <String>[
    for (final d in r.dims) formatDim(row[d.key], d, lang),
    for (final m in r.measures)
      if (!m.masked) '${m.label(lang)}: ${formatMeasure(row[m.key], m.unit, lang)}',
  ];
  return parts.join(' · ');
}

/// Vẽ 1 widget dashboard theo loại biểu đồ.
class AnalyticsChart extends StatelessWidget {
  const AnalyticsChart({super.key, required this.chart, required this.result, this.onPoint, this.maxCategories = 30});
  final String chart;
  final QResult result;
  final PointCallback? onPoint;
  final int maxCategories;

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final r = result;
    final visibleMeasures = r.measures.where((m) => !m.masked).toList();
    if (r.measures.isNotEmpty && visibleMeasures.isEmpty) return const _MaskedNotice();
    if (r.rows.isEmpty) return Center(child: Text(context.tr('common.empty')));

    final notes = <String>[
      if (r.measures.any((m) => m.masked)) context.tr('an.note_masked'),
      if (r.measures.any((m) => m.partial)) context.tr('an.note_partial'),
      if (r.truncated) context.tr('an.note_truncated'),
    ];
    Widget body;
    final dims = r.dims;
    switch (chart) {
      case 'kpi_card':
        body = _KpiValue(r: r, lang: lang, onPoint: onPoint);
      case 'gauge':
        body = _Gauge(r: r, lang: lang, onPoint: onPoint);
      case 'table':
        body = AnalyticsTable(r: r, onPoint: onPoint);
      case 'pivot':
        body = dims.length >= 2 ? _Pivot(r: r, lang: lang, onPoint: onPoint) : AnalyticsTable(r: r, onPoint: onPoint);
      case 'pie' || 'donut':
        body = dims.isEmpty ? _KpiValue(r: r, lang: lang, onPoint: onPoint) : _Pie(r: r, lang: lang, donut: chart == 'donut', onPoint: onPoint, maxSlices: 12);
      case 'funnel':
        body = dims.isEmpty ? _KpiValue(r: r, lang: lang, onPoint: onPoint) : _Funnel(r: r, lang: lang, onPoint: onPoint);
      case 'heatmap':
        body = dims.length >= 2 ? _Heatmap(r: r, lang: lang, onPoint: onPoint) : _bars(context, r, lang, stacked: false);
      case 'treemap':
        body = dims.isEmpty ? _KpiValue(r: r, lang: lang, onPoint: onPoint) : _Treemap(r: r, lang: lang, onPoint: onPoint);
      case 'scatter':
        body = visibleMeasures.length >= 2 && dims.isNotEmpty ? _Scatter(r: r, lang: lang, onPoint: onPoint) : _bars(context, r, lang, stacked: false);
      case 'calendar':
        body = dims.isNotEmpty && dims.first.type == 'date' && (dims.first.grain == null || dims.first.grain == 'day')
            ? _CalendarView(r: r, lang: lang, onPoint: onPoint)
            : AnalyticsTable(r: r, onPoint: onPoint);
      case 'kanban':
        body = dims.isEmpty ? _KpiValue(r: r, lang: lang, onPoint: onPoint) : _Kanban(r: r, lang: lang, onPoint: onPoint);
      case 'line' || 'area' || 'combo' || 'waterfall':
        body = dims.isEmpty ? _KpiValue(r: r, lang: lang, onPoint: onPoint) : _cartesian(context, r, lang, chart);
      case 'bar' || 'stacked_bar':
        body = dims.isEmpty ? _KpiValue(r: r, lang: lang, onPoint: onPoint) : _bars(context, r, lang, stacked: chart == 'stacked_bar');
      default: // gantt và loại chưa có hình vẽ riêng: hiển thị bảng
        body = AnalyticsTable(r: r, onPoint: onPoint);
    }
    if (notes.isEmpty) return body;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(child: body),
        const SizedBox(height: 4),
        for (final n in notes)
          Text(n, style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.outline), maxLines: 2, overflow: TextOverflow.ellipsis),
      ],
    );
  }

  Widget _bars(BuildContext context, QResult r, String lang, {required bool stacked}) {
    if (r.dims.isEmpty) return _KpiValue(r: r, lang: lang, onPoint: onPoint);
    final model = _SeriesModel.build(r, lang, maxCategories);
    // Trục thời gian: cột đứng; danh mục chữ: cột ngang (nhãn tiếng Việt dài)
    if (r.dims.first.type == 'date') return _cartesianFrom(context, model, lang, stacked ? 'stacked' : 'bar');
    return _HBars(model: model, lang: lang, stacked: stacked, onPoint: onPoint);
  }

  Widget _cartesian(BuildContext context, QResult r, String lang, String chart) {
    final model = _SeriesModel.build(r, lang, maxCategories);
    return _cartesianFrom(context, model, lang, chart);
  }

  Widget _cartesianFrom(BuildContext context, _SeriesModel model, String lang, String mode) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (model.series.length > 1) _Legend(names: [for (final s in model.series) s.name]),
        Expanded(
          child: _CartesianChart(model: model, mode: mode, lang: lang, onPoint: onPoint),
        ),
        if (model.clipped) _ClippedNote(n: model.categories.length),
      ],
    );
  }
}

class _MaskedNotice extends StatelessWidget {
  const _MaskedNotice();

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme.outline;
    return Center(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.lock_outline, color: c),
          const SizedBox(height: 6),
          Text(context.tr('an.masked'), textAlign: TextAlign.center, style: TextStyle(color: c, fontSize: 13)),
        ],
      ),
    );
  }
}

class _ClippedNote extends StatelessWidget {
  const _ClippedNote({required this.n});
  final int n;

  @override
  Widget build(BuildContext context) =>
      Text(context.tr('an.note_clipped', {'n': n}), style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.outline));
}

class _Legend extends StatelessWidget {
  const _Legend({required this.names});
  final List<String> names;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Wrap(
        spacing: 12,
        runSpacing: 4,
        children: [
          for (var i = 0; i < names.length; i++)
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 10,
                  height: 10,
                  decoration: BoxDecoration(color: seriesColor(i), borderRadius: BorderRadius.circular(2)),
                ),
                const SizedBox(width: 4),
                ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 180),
                  child: Text(names[i], style: const TextStyle(fontSize: 11), overflow: TextOverflow.ellipsis),
                ),
              ],
            ),
        ],
      ),
    );
  }
}

/// Mô hình chuỗi số liệu: danh mục = giá trị chiều 1; chuỗi = các chỉ số, hoặc giá trị chiều 2 (khi 2 chiều + 1 chỉ số).
class _Series {
  _Series(this.name, this.unit, this.values, this.measureKey, this.dim2Value);
  final String name;
  final String? unit;
  final List<double?> values;
  final String measureKey;
  final Object? dim2Value;
}

class _SeriesModel {
  _SeriesModel(this.r, this.categories, this.catRows, this.series, this.clipped);
  final QResult r;
  final List<String> categories;

  /// Giá trị chiều gốc của mỗi danh mục (để drill-down).
  final List<Object?> catRows;
  final List<_Series> series;
  final bool clipped;

  static _SeriesModel build(QResult r, String lang, int maxCategories) {
    final d0 = r.dims.first;
    final measures = r.measures.where((m) => !m.masked).toList();
    final catKeys = <Object?>[];
    final seen = <String>{};
    for (final row in r.rows) {
      final k = '${row[d0.key]}';
      if (seen.add(k)) catKeys.add(row[d0.key]);
    }
    // Trục thời gian: sắp tăng dần theo giá trị (YYYY-MM, YYYY-"Q"Q, ... sắp được theo chuỗi)
    if (d0.type == 'date') {
      // Nhóm "(trống)" (không có ngày) luôn đứng cuối trục thời gian
      catKeys.sort((a, b) => a == null ? (b == null ? 0 : 1) : (b == null ? -1 : a.toString().compareTo(b.toString())));
    }
    final clipped = catKeys.length > maxCategories;
    final cats = clipped ? catKeys.sublist(catKeys.length - maxCategories) : catKeys;
    if (clipped && d0.type != 'date') {
      cats
        ..clear()
        ..addAll(catKeys.take(maxCategories));
    }
    final idx = {for (var i = 0; i < cats.length; i++) '${cats[i]}': i};
    final series = <_Series>[];
    if (r.dims.length >= 2 && measures.length == 1) {
      final d1 = r.dims[1];
      final m = measures.first;
      final s2 = <String, _Series>{};
      for (final row in r.rows) {
        final i = idx['${row[d0.key]}'];
        if (i == null) continue;
        final name = formatDim(row[d1.key], d1, lang);
        final s = s2.putIfAbsent(name, () => _Series(name, m.unit, List<double?>.filled(cats.length, null), m.key, row[d1.key]));
        s.values[i] = (s.values[i] ?? 0) + (toNum(row[m.key]) ?? 0);
      }
      series.addAll(s2.values.take(10));
    } else {
      for (final m in measures) {
        final vals = List<double?>.filled(cats.length, null);
        for (final row in r.rows) {
          final i = idx['${row[d0.key]}'];
          if (i == null) continue;
          final v = toNum(row[m.key]);
          if (v != null) vals[i] = (vals[i] ?? 0) + v;
        }
        series.add(_Series(m.label(lang), m.unit, vals, m.key, null));
      }
    }
    return _SeriesModel(r, [for (final c in cats) formatDim(c, d0, lang)], cats, series, clipped);
  }

  List<Map<String, dynamic>> pointAt(int i, [int? seriesIndex]) {
    final d0 = r.dims.first;
    final pt = <Map<String, dynamic>>[
      {'key': d0.baseKey, 'grain': ?d0.grain, 'value': catRows[i]},
    ];
    if (seriesIndex != null && r.dims.length >= 2 && series[seriesIndex].dim2Value != null) {
      final d1 = r.dims[1];
      pt.add({'key': d1.baseKey, 'grain': ?d1.grain, 'value': series[seriesIndex].dim2Value});
    }
    return pt;
  }

  String captionAt(int i, String lang) =>
      [categories[i], for (final s in series) '${s.name}: ${formatMeasure(s.values[i], s.unit, lang)}'].join(' · ');
}

// ---------------- Thẻ KPI & đồng hồ ----------------

class _KpiValue extends StatelessWidget {
  const _KpiValue({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final ms = r.measures.where((m) => !m.masked).toList();
    final row = r.rows.first;
    final theme = Theme.of(context);
    return InkWell(
      onTap: onPoint == null ? null : () => onPoint!(r.dims.isEmpty ? const [] : pointOf(r, row), captionOf(r, row, lang)),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final m in ms.take(3)) ...[
            FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text(
                formatMeasure(row[m.key], m.unit, lang),
                style: theme.textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.w700, color: theme.colorScheme.primary),
              ),
            ),
            if (ms.length > 1) Text(m.label(lang), style: TextStyle(fontSize: 12, color: theme.colorScheme.onSurfaceVariant)),
            if (row['${m.key}__delta_pct'] != null) _Delta(pct: toNum(row['${m.key}__delta_pct'])!),
          ],
          if (r.dims.isNotEmpty)
            Text(
              r.dims.map((d) => formatDim(row[d.key], d, lang)).join(' · '),
              style: TextStyle(fontSize: 12, color: theme.colorScheme.onSurfaceVariant),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
        ],
      ),
    );
  }
}

class _Delta extends StatelessWidget {
  const _Delta({required this.pct});
  final double pct;

  @override
  Widget build(BuildContext context) {
    final up = pct >= 0;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(up ? Icons.arrow_upward : Icons.arrow_downward, size: 14, color: up ? BrandColors.success : BrandColors.danger),
        Text(
          '${_numFmt('#,##0.##', context.lang, pct.abs())}% ${context.tr('an.vs_prev')}',
          style: TextStyle(fontSize: 12, color: up ? BrandColors.success : BrandColors.danger),
        ),
      ],
    );
  }
}

class _Gauge extends StatelessWidget {
  const _Gauge({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final m = r.measures.firstWhere((m) => !m.masked);
    if (m.unit != 'PERCENT' && m.unit != 'SCORE') return _KpiValue(r: r, lang: lang, onPoint: onPoint);
    final row = r.rows.first;
    final v = toNum(row[m.key]);
    final scheme = Theme.of(context).colorScheme;
    return InkWell(
      onTap: onPoint == null ? null : () => onPoint!(r.dims.isEmpty ? const [] : pointOf(r, row), captionOf(r, row, lang)),
      child: LayoutBuilder(
        builder: (context, c) {
          return Stack(
            alignment: Alignment.bottomCenter,
            children: [
              Positioned.fill(
                child: CustomPaint(
                  painter: _GaugePainter(value: v, track: scheme.surfaceContainerHighest, color: scheme.primary),
                ),
              ),
              Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Text(
                  formatMeasure(v, m.unit, lang),
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

class _GaugePainter extends CustomPainter {
  _GaugePainter({required this.value, required this.track, required this.color});
  final double? value;
  final Color track;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final stroke = math.max(8.0, math.min(size.width, size.height) * 0.12);
    final radius = math.max(0.0, math.min(size.width / 2, size.height - 4) - stroke / 2);
    final center = Offset(size.width / 2, size.height - 4);
    final rect = Rect.fromCircle(center: center, radius: radius);
    final p = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = stroke
      ..strokeCap = StrokeCap.round;
    canvas.drawArc(rect, math.pi, math.pi, false, p..color = track);
    final v = ((value ?? 0).clamp(0, 100)) / 100;
    if (v > 0) canvas.drawArc(rect, math.pi, math.pi * v, false, p..color = color);
  }

  @override
  bool shouldRepaint(_GaugePainter o) => o.value != value || o.color != color || o.track != track;
}

// ---------------- Cột ngang (danh mục chữ) ----------------

class _HBars extends StatelessWidget {
  const _HBars({required this.model, required this.lang, required this.stacked, this.onPoint});
  final _SeriesModel model;
  final String lang;
  final bool stacked;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final s = model.series;
    final n = model.categories.length;
    double maxV = 0;
    for (var i = 0; i < n; i++) {
      if (stacked) {
        maxV = math.max(maxV, s.fold<double>(0, (a, e) => a + math.max(0, e.values[i] ?? 0)));
      } else {
        for (final e in s) {
          maxV = math.max(maxV, (e.values[i] ?? 0).abs());
        }
      }
    }
    if (maxV == 0) maxV = 1;
    final outline = Theme.of(context).colorScheme.onSurfaceVariant;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (s.length > 1) _Legend(names: [for (final e in s) e.name]),
        Expanded(
          child: ListView.builder(
            itemCount: n,
            itemBuilder: (context, i) {
              final total = s.fold<double>(0, (a, e) => a + (e.values[i] ?? 0));
              final valueText = stacked || s.length == 1
                  ? formatMeasure(stacked ? total : s.first.values[i], s.first.unit, lang)
                  : s.map((e) => formatMeasure(e.values[i], e.unit, lang)).join(' / ');
              return InkWell(
                onTap: onPoint == null ? null : () => onPoint!(model.pointAt(i), model.captionAt(i, lang)),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: Row(
                    children: [
                      SizedBox(
                        width: 130,
                        child: Tooltip(
                          message: model.categories[i],
                          child: Text(model.categories[i], style: const TextStyle(fontSize: 12), overflow: TextOverflow.ellipsis),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: LayoutBuilder(
                          builder: (context, c) {
                            final w = c.maxWidth;
                            if (stacked) {
                              return Row(
                                children: [
                                  for (var k = 0; k < s.length; k++)
                                    if ((s[k].values[i] ?? 0) > 0)
                                      Container(
                                        height: 16,
                                        width: math.max(1.0, w * (s[k].values[i]!) / maxV),
                                        color: seriesColor(k),
                                      ),
                                ],
                              );
                            }
                            return Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                for (var k = 0; k < s.length; k++)
                                  Container(
                                    margin: const EdgeInsets.symmetric(vertical: 1),
                                    height: s.length == 1 ? 16 : 9,
                                    width: math.max(2.0, w * (s[k].values[i] ?? 0).abs() / maxV),
                                    decoration: BoxDecoration(color: seriesColor(k), borderRadius: BorderRadius.circular(3)),
                                  ),
                              ],
                            );
                          },
                        ),
                      ),
                      const SizedBox(width: 6),
                      ConstrainedBox(
                        constraints: const BoxConstraints(minWidth: 48, maxWidth: 140),
                        child: Text(
                          valueText,
                          textAlign: TextAlign.right,
                          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: outline),
                          overflow: TextOverflow.ellipsis,
                        ),
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
        ),
        if (model.clipped) _ClippedNote(n: n),
      ],
    );
  }
}

// ---------------- Biểu đồ trục X/Y: cột đứng, cột chồng, đường, vùng, kết hợp, thác nước ----------------

class _CartesianChart extends StatefulWidget {
  const _CartesianChart({required this.model, required this.mode, required this.lang, this.onPoint});
  final _SeriesModel model;

  /// bar | stacked | line | area | combo | waterfall
  final String mode;
  final String lang;
  final PointCallback? onPoint;

  @override
  State<_CartesianChart> createState() => _CartesianChartState();
}

class _CartesianChartState extends State<_CartesianChart> {
  int? _hover;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final m = widget.model;
    return LayoutBuilder(
      builder: (context, c) {
        final painter = _CartesianPainter(
          model: m,
          mode: widget.mode,
          lang: widget.lang,
          text: scheme.onSurfaceVariant,
          grid: scheme.outlineVariant.withValues(alpha: 0.5),
          highlight: _hover,
        );
        int? indexAt(Offset p) {
          final plot = painter.plotRect(Size(c.maxWidth, c.maxHeight));
          if (!plot.contains(Offset(p.dx, plot.center.dy)) || m.categories.isEmpty) return null;
          final i = ((p.dx - plot.left) / (plot.width / m.categories.length)).floor();
          return i >= 0 && i < m.categories.length ? i : null;
        }

        return MouseRegion(
          onHover: (e) {
            final i = indexAt(e.localPosition);
            if (i != _hover) setState(() => _hover = i);
          },
          onExit: (_) => setState(() => _hover = null),
          child: GestureDetector(
            onTapUp: (d) {
              final i = indexAt(d.localPosition);
              if (i == null) return;
              setState(() => _hover = i);
              widget.onPoint?.call(m.pointAt(i), m.captionAt(i, widget.lang));
            },
            child: Tooltip(
              message: _hover != null && _hover! < m.categories.length ? m.captionAt(_hover!, widget.lang) : '',
              child: CustomPaint(size: Size(c.maxWidth, c.maxHeight), painter: painter),
            ),
          ),
        );
      },
    );
  }
}

/// Khoảng chia trục "đẹp" (1, 2, 5 × 10^n).
double niceStep(double range, int ticks) {
  if (range <= 0) return 1;
  final raw = range / ticks;
  final mag = math.pow(10, (math.log(raw) / math.ln10).floor()).toDouble();
  final f = raw / mag;
  final nice = f <= 1
      ? 1
      : f <= 2
      ? 2
      : f <= 5
      ? 5
      : 10;
  return nice * mag;
}

class _Axis {
  _Axis(double lo, double hi) {
    if (hi <= lo) hi = lo + 1;
    step = niceStep(hi - lo, 4);
    min = (lo / step).floor() * step;
    max = (hi / step).ceil() * step;
    if (max == min) max = min + step;
  }
  late double min;
  late double max;
  late double step;
  double frac(double v) => (v - min) / (max - min);
}

class _CartesianPainter extends CustomPainter {
  _CartesianPainter({required this.model, required this.mode, required this.lang, required this.text, required this.grid, this.highlight});
  final _SeriesModel model;
  final String mode;
  final String lang;
  final Color text;
  final Color grid;
  final int? highlight;

  static const _left = 56.0;
  static const _right = 12.0;
  static const _top = 8.0;
  static const _bottom = 30.0;

  bool get _secondary => mode == 'combo' && model.series.length > 1 && model.series[1].unit != model.series[0].unit;

  Rect plotRect(Size s) => Rect.fromLTRB(_left, _top, math.max(_left + 1, s.width - (_secondary ? _left : _right)), math.max(_top + 1, s.height - _bottom));

  void _label(Canvas canvas, String s, Offset at, {TextAlign align = TextAlign.center, double maxWidth = 80, bool bold = false}) {
    final tp = TextPainter(
      text: TextSpan(text: s, style: TextStyle(fontSize: 10, color: text, fontWeight: bold ? FontWeight.w600 : FontWeight.normal)),
      textDirection: TextDirection.ltr,
      maxLines: 1,
      ellipsis: '…',
    )..layout(maxWidth: maxWidth);
    final dx = switch (align) {
      TextAlign.right => at.dx - tp.width,
      TextAlign.left => at.dx,
      _ => at.dx - tp.width / 2,
    };
    tp.paint(canvas, Offset(dx, at.dy - tp.height / 2));
  }

  @override
  void paint(Canvas canvas, Size size) {
    final s = model.series;
    final n = model.categories.length;
    if (n == 0 || s.isEmpty) return;
    final plot = plotRect(size);
    final primary = _secondary ? [s.first] : s;
    final second = _secondary ? s.sublist(1) : <_Series>[];

    // Miền giá trị
    double lo = 0, hi = 0;
    if (mode == 'stacked') {
      for (var i = 0; i < n; i++) {
        double pos = 0, neg = 0;
        for (final e in s) {
          final v = e.values[i] ?? 0;
          v >= 0 ? pos += v : neg += v;
        }
        hi = math.max(hi, pos);
        lo = math.min(lo, neg);
      }
    } else if (mode == 'waterfall') {
      double cum = 0;
      for (var i = 0; i < n; i++) {
        cum += s.first.values[i] ?? 0;
        hi = math.max(hi, cum);
        lo = math.min(lo, cum);
      }
    } else {
      for (final e in primary) {
        for (final v in e.values) {
          if (v == null) continue;
          hi = math.max(hi, v);
          lo = math.min(lo, v);
        }
      }
    }
    final ax = _Axis(lo, hi);
    _Axis? ax2;
    if (second.isNotEmpty) {
      double lo2 = 0, hi2 = 0;
      for (final e in second) {
        for (final v in e.values) {
          if (v == null) continue;
          hi2 = math.max(hi2, v);
          lo2 = math.min(lo2, v);
        }
      }
      ax2 = _Axis(lo2, hi2);
    }
    double y(double v, [_Axis? a]) => plot.bottom - (a ?? ax).frac(v) * plot.height;

    // Lưới + nhãn trục Y
    final gp = Paint()
      ..color = grid
      ..strokeWidth = 1;
    for (var v = ax.min; v <= ax.max + ax.step / 2; v += ax.step) {
      final yy = y(v);
      canvas.drawLine(Offset(plot.left, yy), Offset(plot.right, yy), gp);
      _label(canvas, formatMeasure(v, primary.first.unit, lang), Offset(plot.left - 4, yy), align: TextAlign.right, maxWidth: _left - 6);
    }
    if (ax2 != null) {
      for (var v = ax2.min; v <= ax2.max + ax2.step / 2; v += ax2.step) {
        _label(canvas, formatMeasure(v, second.first.unit, lang), Offset(plot.right + 4, y(v, ax2)), align: TextAlign.left, maxWidth: _left - 6);
      }
    }

    final slot = plot.width / n;
    if (highlight != null && highlight! < n) {
      canvas.drawRect(Rect.fromLTWH(plot.left + slot * highlight!, plot.top, slot, plot.height), Paint()..color = grid.withValues(alpha: 0.35));
    }

    // Nhãn trục X (bỏ bớt khi chật)
    final every = math.max(1, (64 / slot).ceil());
    for (var i = 0; i < n; i += every) {
      _label(canvas, model.categories[i], Offset(plot.left + slot * (i + 0.5), plot.bottom + 12), maxWidth: math.max(slot * every - 4, 24));
    }

    final zero = y(math.max(ax.min, math.min(0, ax.max)));
    final barPaint = Paint()..style = PaintingStyle.fill;

    void drawBars(List<_Series> series, int colorOffset) {
      final groupW = math.min(slot * 0.72, 56.0 * series.length);
      final bw = groupW / series.length;
      for (var k = 0; k < series.length; k++) {
        for (var i = 0; i < n; i++) {
          final v = series[k].values[i];
          if (v == null) continue;
          final x = plot.left + slot * i + (slot - groupW) / 2 + bw * k;
          final top = y(v);
          barPaint.color = seriesColor(k + colorOffset);
          canvas.drawRRect(
            RRect.fromRectAndRadius(Rect.fromLTRB(x + 1, math.min(top, zero), x + bw - 1, math.max(top, zero)), const Radius.circular(2)),
            barPaint,
          );
        }
      }
    }

    void drawLine(_Series e, int colorIndex, {bool area = false, _Axis? a}) {
      final pts = <Offset>[];
      final path = Path();
      for (var i = 0; i < n; i++) {
        final v = e.values[i];
        if (v == null) continue;
        final pt = Offset(plot.left + slot * (i + 0.5), y(v, a));
        pts.isEmpty ? path.moveTo(pt.dx, pt.dy) : path.lineTo(pt.dx, pt.dy);
        pts.add(pt);
      }
      if (pts.isEmpty) return;
      final color = seriesColor(colorIndex);
      if (area && pts.length > 1) {
        final fill = Path.from(path)
          ..lineTo(pts.last.dx, zero)
          ..lineTo(pts.first.dx, zero)
          ..close();
        canvas.drawPath(fill, Paint()..color = color.withValues(alpha: 0.15));
      }
      canvas.drawPath(
        path,
        Paint()
          ..color = color
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2,
      );
      final dot = Paint()..color = color;
      for (final p in pts) {
        canvas.drawCircle(p, n > 40 ? 1.5 : 3, dot);
      }
    }

    switch (mode) {
      case 'stacked':
        final bw = math.min(slot * 0.6, 56.0);
        for (var i = 0; i < n; i++) {
          double pos = 0, neg = 0;
          for (var k = 0; k < s.length; k++) {
            final v = s[k].values[i] ?? 0;
            if (v == 0) continue;
            final from = v >= 0 ? pos : neg;
            final to = from + v;
            v >= 0 ? pos = to : neg = to;
            final x = plot.left + slot * i + (slot - bw) / 2;
            barPaint.color = seriesColor(k);
            canvas.drawRect(Rect.fromLTRB(x, math.min(y(from), y(to)), x + bw, math.max(y(from), y(to))), barPaint);
          }
        }
      case 'waterfall':
        double cum = 0;
        final bw = math.min(slot * 0.6, 56.0);
        for (var i = 0; i < n; i++) {
          final v = s.first.values[i] ?? 0;
          final from = cum;
          cum += v;
          final x = plot.left + slot * i + (slot - bw) / 2;
          barPaint.color = v >= 0 ? BrandColors.success : BrandColors.danger;
          canvas.drawRect(Rect.fromLTRB(x, math.min(y(from), y(cum)), x + bw, math.max(y(from), y(cum)) + 0.5), barPaint);
          if (i < n - 1) canvas.drawLine(Offset(x + bw, y(cum)), Offset(x + slot, y(cum)), gp);
        }
      case 'line' || 'area':
        for (var k = 0; k < s.length; k++) {
          drawLine(s[k], k, area: mode == 'area');
        }
      case 'combo':
        drawBars([s.first], 0);
        for (var k = 1; k < s.length; k++) {
          drawLine(s[k], k, a: ax2);
        }
      default:
        drawBars(s, 0);
    }
    canvas.drawLine(Offset(plot.left, zero), Offset(plot.right, zero), gp..color = text.withValues(alpha: 0.4));
  }

  @override
  bool shouldRepaint(_CartesianPainter o) => o.model != model || o.mode != mode || o.highlight != highlight || o.text != text || o.lang != lang;
}

// ---------------- Tròn / vành khuyên ----------------

class _Pie extends StatelessWidget {
  const _Pie({required this.r, required this.lang, required this.donut, this.onPoint, this.maxSlices = 12});
  final QResult r;
  final String lang;
  final bool donut;
  final PointCallback? onPoint;
  final int maxSlices;

  @override
  Widget build(BuildContext context) {
    final m = r.measures.firstWhere((m) => !m.masked);
    final d0 = r.dims.first;
    final rows = r.rows.where((row) => (toNum(row[m.key]) ?? 0) > 0).toList()
      ..sort((a, b) => (toNum(b[m.key]) ?? 0).compareTo(toNum(a[m.key]) ?? 0));
    final shown = rows.take(maxSlices).toList();
    final otherSum = rows.skip(maxSlices).fold<double>(0, (a, row) => a + (toNum(row[m.key]) ?? 0));
    final values = [for (final row in shown) toNum(row[m.key])!, if (otherSum > 0) otherSum];
    final labels = [for (final row in shown) formatDim(row[d0.key], d0, lang), if (otherSum > 0) context.tr('an.other')];
    final total = values.fold<double>(0, (a, b) => a + b);
    if (total <= 0) return Center(child: Text(context.tr('common.empty')));

    void tapIndex(int i) {
      if (onPoint == null || i >= shown.length) return;
      onPoint!(pointOf(r, shown[i]), captionOf(r, shown[i], lang));
    }

    final pct = NumberFormat('#,##0.#', lang == 'vi' ? 'vi_VN' : 'en_US');
    return LayoutBuilder(
      builder: (context, c) {
        final wide = c.maxWidth > c.maxHeight * 1.3;
        final side = math.min(wide ? c.maxWidth * 0.45 : c.maxWidth, wide ? c.maxHeight : c.maxHeight * 0.55);
        final chart = SizedBox(
          width: side,
          height: side,
          child: GestureDetector(
            onTapUp: (d) {
              final center = Offset(side / 2, side / 2);
              final v = d.localPosition - center;
              final radius = side / 2;
              if (v.distance > radius || (donut && v.distance < radius * 0.55)) return;
              var ang = math.atan2(v.dy, v.dx) + math.pi / 2;
              if (ang < 0) ang += 2 * math.pi;
              var acc = 0.0;
              for (var i = 0; i < values.length; i++) {
                acc += values[i] / total * 2 * math.pi;
                if (ang <= acc) return tapIndex(i);
              }
            },
            child: CustomPaint(
              painter: _PiePainter(values: values, donut: donut, gap: Theme.of(context).cardTheme.color ?? Colors.white),
              child: donut
                  ? Center(
                      child: Padding(
                        padding: EdgeInsets.all(side * 0.2),
                        child: FittedBox(
                          child: Text(formatMeasure(total, m.unit, lang), style: const TextStyle(fontWeight: FontWeight.w700)),
                        ),
                      ),
                    )
                  : null,
            ),
          ),
        );
        final legend = ListView(
          shrinkWrap: true,
          children: [
            for (var i = 0; i < values.length; i++)
              InkWell(
                onTap: () => tapIndex(i),
                child: Padding(
                  padding: const EdgeInsets.symmetric(vertical: 2),
                  child: Row(
                    children: [
                      Container(width: 10, height: 10, color: seriesColor(i)),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(labels[i], style: const TextStyle(fontSize: 12), overflow: TextOverflow.ellipsis),
                      ),
                      Text(
                        '${formatMeasure(values[i], m.unit, lang)} (${pct.format(values[i] / total * 100)}%)',
                        style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                      ),
                    ],
                  ),
                ),
              ),
          ],
        );
        return wide
            ? Row(
                children: [
                  chart,
                  const SizedBox(width: 16),
                  Expanded(child: legend),
                ],
              )
            : Column(
                children: [
                  chart,
                  const SizedBox(height: 8),
                  Expanded(child: legend),
                ],
              );
      },
    );
  }
}

class _PiePainter extends CustomPainter {
  _PiePainter({required this.values, required this.donut, required this.gap});
  final List<double> values;
  final bool donut;
  final Color gap;

  @override
  void paint(Canvas canvas, Size size) {
    final total = values.fold<double>(0, (a, b) => a + b);
    if (total <= 0) return;
    final radius = math.min(size.width, size.height) / 2;
    final center = Offset(size.width / 2, size.height / 2);
    final rect = Rect.fromCircle(center: center, radius: radius);
    var start = -math.pi / 2;
    for (var i = 0; i < values.length; i++) {
      final sweep = values[i] / total * 2 * math.pi;
      canvas.drawArc(rect, start, sweep, true, Paint()..color = seriesColor(i));
      if (values.length > 1) {
        canvas.drawArc(
          rect,
          start,
          sweep,
          true,
          Paint()
            ..color = gap
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.5,
        );
      }
      start += sweep;
    }
    if (donut) canvas.drawCircle(center, radius * 0.55, Paint()..color = gap);
  }

  @override
  bool shouldRepaint(_PiePainter o) => o.values != values || o.donut != donut || o.gap != gap;
}

// ---------------- Phễu ----------------

class _Funnel extends StatelessWidget {
  const _Funnel({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final m = r.measures.firstWhere((m) => !m.masked);
    final d0 = r.dims.first;
    final rows = r.rows.take(12).toList();
    final first = toNum(rows.first[m.key]) ?? 0;
    final maxV = rows.fold<double>(0, (a, row) => math.max(a, toNum(row[m.key]) ?? 0));
    final pct = NumberFormat('#,##0.#', lang == 'vi' ? 'vi_VN' : 'en_US');
    return ListView(
      children: [
        for (var i = 0; i < rows.length; i++)
          InkWell(
            onTap: onPoint == null ? null : () => onPoint!(pointOf(r, rows[i]), captionOf(r, rows[i], lang)),
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 2),
              child: LayoutBuilder(
                builder: (context, c) {
                  final v = toNum(rows[i][m.key]) ?? 0;
                  final w = maxV > 0 ? math.max(c.maxWidth * 0.08, c.maxWidth * v / maxV) : c.maxWidth * 0.08;
                  return Center(
                    child: Container(
                      width: w,
                      padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 8),
                      decoration: BoxDecoration(color: seriesColor(i).withValues(alpha: 0.85), borderRadius: BorderRadius.circular(4)),
                      child: Text(
                        '${formatDim(rows[i][d0.key], d0, lang)}: ${formatMeasure(v, m.unit, lang)}'
                        '${first > 0 && i > 0 ? ' (${pct.format(v / first * 100)}%)' : ''}',
                        textAlign: TextAlign.center,
                        style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w600),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  );
                },
              ),
            ),
          ),
      ],
    );
  }
}

// ---------------- Bản đồ nhiệt (2 chiều) ----------------

class _Heatmap extends StatelessWidget {
  const _Heatmap({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final m = r.measures.firstWhere((m) => !m.masked);
    final d0 = r.dims[0], d1 = r.dims[1];
    final rowKeys = <String, Object?>{};
    final colKeys = <String, Object?>{};
    final cells = <String, Map<String, dynamic>>{};
    for (final row in r.rows) {
      rowKeys.putIfAbsent('${row[d0.key]}', () => row[d0.key]);
      colKeys.putIfAbsent('${row[d1.key]}', () => row[d1.key]);
      cells['${row[d0.key]}|${row[d1.key]}'] = row;
    }
    final cols = colKeys.keys.toList();
    if (d1.type == 'date') cols.sort();
    final rowsK = rowKeys.keys.take(30).toList();
    final maxV = r.rows.fold<double>(0, (a, row) => math.max(a, (toNum(row[m.key]) ?? 0).abs()));
    final base = Theme.of(context).colorScheme.primary;
    return SingleChildScrollView(
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Table(
          defaultColumnWidth: const FixedColumnWidth(72),
          columnWidths: const {0: FixedColumnWidth(140)},
          children: [
            TableRow(
              children: [
                const SizedBox(),
                for (final ck in cols)
                  Padding(
                    padding: const EdgeInsets.all(4),
                    child: Text(formatDim(colKeys[ck], d1, lang), style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w600), maxLines: 2),
                  ),
              ],
            ),
            for (final rk in rowsK)
              TableRow(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(4),
                    child: Text(formatDim(rowKeys[rk], d0, lang), style: const TextStyle(fontSize: 11), overflow: TextOverflow.ellipsis),
                  ),
                  for (final ck in cols)
                    Builder(
                      builder: (context) {
                        final row = cells['$rk|$ck'];
                        final v = row == null ? null : toNum(row[m.key]);
                        final a = v == null || maxV == 0 ? 0.0 : 0.12 + 0.78 * (v.abs() / maxV);
                        return InkWell(
                          onTap: row == null || onPoint == null ? null : () => onPoint!(pointOf(r, row), captionOf(r, row, lang)),
                          child: Container(
                            margin: const EdgeInsets.all(1),
                            height: 30,
                            alignment: Alignment.center,
                            color: v == null ? Colors.transparent : base.withValues(alpha: a),
                            child: Text(
                              v == null ? '' : formatMeasure(v, m.unit, lang),
                              style: TextStyle(fontSize: 11, color: a > 0.5 ? Colors.white : null),
                            ),
                          ),
                        );
                      },
                    ),
                ],
              ),
          ],
        ),
      ),
    );
  }
}

// ---------------- Treemap (chia đôi đệ quy theo tổng) ----------------

class _Treemap extends StatelessWidget {
  const _Treemap({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  static void _layout(List<int> idx, List<double> v, Rect rect, Map<int, Rect> out) {
    if (idx.isEmpty) return;
    if (idx.length == 1) {
      out[idx.first] = rect;
      return;
    }
    final total = idx.fold<double>(0, (a, i) => a + v[i]);
    var acc = 0.0;
    var cut = 1;
    for (var k = 0; k < idx.length - 1; k++) {
      acc += v[idx[k]];
      cut = k + 1;
      if (acc >= total / 2) break;
    }
    final left = idx.sublist(0, cut), right = idx.sublist(cut);
    final f = total > 0 ? left.fold<double>(0, (a, i) => a + v[i]) / total : 0.5;
    if (rect.width >= rect.height) {
      final w = rect.width * f;
      _layout(left, v, Rect.fromLTWH(rect.left, rect.top, w, rect.height), out);
      _layout(right, v, Rect.fromLTWH(rect.left + w, rect.top, rect.width - w, rect.height), out);
    } else {
      final h = rect.height * f;
      _layout(left, v, Rect.fromLTWH(rect.left, rect.top, rect.width, h), out);
      _layout(right, v, Rect.fromLTWH(rect.left, rect.top + h, rect.width, rect.height - h), out);
    }
  }

  @override
  Widget build(BuildContext context) {
    final m = r.measures.firstWhere((m) => !m.masked);
    final d0 = r.dims.first;
    final rows = r.rows.where((row) => (toNum(row[m.key]) ?? 0) > 0).toList()
      ..sort((a, b) => (toNum(b[m.key]) ?? 0).compareTo(toNum(a[m.key]) ?? 0));
    final shown = rows.take(20).toList();
    if (shown.isEmpty) return Center(child: Text(context.tr('common.empty')));
    final v = [for (final row in shown) toNum(row[m.key])!];
    return LayoutBuilder(
      builder: (context, c) {
        final out = <int, Rect>{};
        _layout(List.generate(shown.length, (i) => i), v, Offset.zero & Size(c.maxWidth, c.maxHeight), out);
        return Stack(
          children: [
            for (final e in out.entries)
              Positioned.fromRect(
                rect: e.value.deflate(1),
                child: Tooltip(
                  message: captionOf(r, shown[e.key], lang),
                  child: InkWell(
                    onTap: onPoint == null ? null : () => onPoint!(pointOf(r, shown[e.key]), captionOf(r, shown[e.key], lang)),
                    child: Container(
                      color: seriesColor(e.key).withValues(alpha: 0.85),
                      padding: const EdgeInsets.all(4),
                      child: e.value.width > 50 && e.value.height > 28
                          ? Text(
                              '${formatDim(shown[e.key][d0.key], d0, lang)}\n${formatMeasure(v[e.key], m.unit, lang)}',
                              style: const TextStyle(color: Colors.white, fontSize: 11, fontWeight: FontWeight.w600),
                              overflow: TextOverflow.fade,
                            )
                          : null,
                    ),
                  ),
                ),
              ),
          ],
        );
      },
    );
  }
}

// ---------------- Phân tán (2 chỉ số) ----------------

class _Scatter extends StatelessWidget {
  const _Scatter({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final ms = r.measures.where((m) => !m.masked).toList();
    final mx = ms[0], my = ms[1];
    final pts = [
      for (final row in r.rows)
        if (toNum(row[mx.key]) != null && toNum(row[my.key]) != null) (row: row, x: toNum(row[mx.key])!, y: toNum(row[my.key])!),
    ];
    if (pts.isEmpty) return Center(child: Text(context.tr('common.empty')));
    final scheme = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('${my.label(lang)} × ${mx.label(lang)}', style: TextStyle(fontSize: 11, color: scheme.onSurfaceVariant)),
        Expanded(
          child: LayoutBuilder(
            builder: (context, c) {
              final ax = _Axis(math.min(0, pts.map((p) => p.x).reduce(math.min)), pts.map((p) => p.x).reduce(math.max));
              final ay = _Axis(math.min(0, pts.map((p) => p.y).reduce(math.min)), pts.map((p) => p.y).reduce(math.max));
              final plot = Rect.fromLTRB(56, 6, math.max(57, c.maxWidth - 8), math.max(7, c.maxHeight - 24));
              Offset at(double x, double y) => Offset(plot.left + ax.frac(x) * plot.width, plot.bottom - ay.frac(y) * plot.height);
              return GestureDetector(
                onTapUp: (d) {
                  var best = -1;
                  var bestD = 18.0;
                  for (var i = 0; i < pts.length; i++) {
                    final dd = (at(pts[i].x, pts[i].y) - d.localPosition).distance;
                    if (dd < bestD) {
                      bestD = dd;
                      best = i;
                    }
                  }
                  if (best >= 0 && onPoint != null) onPoint!(pointOf(r, pts[best].row), captionOf(r, pts[best].row, lang));
                },
                child: CustomPaint(
                  size: Size(c.maxWidth, c.maxHeight),
                  painter: _ScatterPainter(
                    points: [for (final p in pts) at(p.x, p.y)],
                    plot: plot,
                    xLabels: [for (var v = ax.min; v <= ax.max + ax.step / 2; v += ax.step) (at(v, ay.min).dx, formatMeasure(v, mx.unit, lang))],
                    yLabels: [for (var v = ay.min; v <= ay.max + ay.step / 2; v += ay.step) (at(ax.min, v).dy, formatMeasure(v, my.unit, lang))],
                    color: scheme.primary,
                    text: scheme.onSurfaceVariant,
                    grid: scheme.outlineVariant.withValues(alpha: 0.5),
                  ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }
}

class _ScatterPainter extends CustomPainter {
  _ScatterPainter({
    required this.points,
    required this.plot,
    required this.xLabels,
    required this.yLabels,
    required this.color,
    required this.text,
    required this.grid,
  });
  final List<Offset> points;
  final Rect plot;
  final List<(double, String)> xLabels;
  final List<(double, String)> yLabels;
  final Color color;
  final Color text;
  final Color grid;

  void _t(Canvas c, String s, Offset at, {bool right = false}) {
    final tp = TextPainter(
      text: TextSpan(text: s, style: TextStyle(fontSize: 10, color: text)),
      textDirection: TextDirection.ltr,
      maxLines: 1,
    )..layout(maxWidth: 60);
    tp.paint(c, Offset(right ? at.dx - tp.width : at.dx - tp.width / 2, at.dy - tp.height / 2));
  }

  @override
  void paint(Canvas canvas, Size size) {
    final gp = Paint()..color = grid;
    for (final (yy, s) in yLabels) {
      canvas.drawLine(Offset(plot.left, yy), Offset(plot.right, yy), gp);
      _t(canvas, s, Offset(plot.left - 4, yy), right: true);
    }
    for (final (xx, s) in xLabels) {
      _t(canvas, s, Offset(xx, plot.bottom + 12));
    }
    final p = Paint()..color = color.withValues(alpha: 0.7);
    for (final pt in points) {
      canvas.drawCircle(pt, 4, p);
    }
  }

  @override
  bool shouldRepaint(_ScatterPainter o) => true;
}

// ---------------- Bảng, bảng tổng hợp chéo ----------------

class AnalyticsTable extends StatelessWidget {
  const AnalyticsTable({super.key, required this.r, this.onPoint, this.maxRows = 200});
  final QResult r;
  final PointCallback? onPoint;
  final int maxRows;

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final cmp = r.hasCompare;
    final cols = <({String label, String key, QCol col, String kind})>[
      for (final d in r.dims) (label: d.label(lang), key: d.key, col: d, kind: 'dim'),
      for (final m in r.measures) ...[
        (label: m.label(lang), key: m.key, col: m, kind: 'm'),
        if (cmp) (label: '${m.label(lang)} (${context.tr('an.prev')})', key: '${m.key}__prev', col: m, kind: 'm'),
        if (cmp) (label: '% ${context.tr('an.change')}', key: '${m.key}__delta_pct', col: m, kind: 'pct'),
      ],
    ];
    final rows = r.rows.take(maxRows).toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Expanded(
          child: SingleChildScrollView(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: DataTable(
                headingRowHeight: 36,
                dataRowMinHeight: 32,
                dataRowMaxHeight: 40,
                columnSpacing: 18,
                showCheckboxColumn: false,
                columns: [
                  for (final c in cols)
                    DataColumn(
                      numeric: c.kind != 'dim',
                      label: Text(c.label, style: const TextStyle(fontSize: 12)),
                    ),
                ],
                rows: [
                  for (final row in rows)
                    DataRow(
                      onSelectChanged: onPoint == null ? null : (_) => onPoint!(pointOf(r, row), captionOf(r, row, lang)),
                      cells: [
                        for (final c in cols)
                          DataCell(
                            c.kind == 'dim'
                                ? ConstrainedBox(
                                    constraints: const BoxConstraints(maxWidth: 260),
                                    child: Text(formatDim(row[c.key], c.col, lang), style: const TextStyle(fontSize: 12), overflow: TextOverflow.ellipsis),
                                  )
                                : c.col.masked
                                ? Icon(Icons.lock_outline, size: 14, color: Theme.of(context).colorScheme.outline)
                                : Text(
                                    c.kind == 'pct' ? formatMeasure(row[c.key], 'PERCENT', lang) : formatMeasure(row[c.key], c.col.unit, lang, compact: false),
                                    style: const TextStyle(fontSize: 12),
                                  ),
                          ),
                      ],
                    ),
                ],
              ),
            ),
          ),
        ),
        if (r.rows.length > maxRows) Text(context.tr('an.note_rows', {'n': maxRows, 'total': r.rows.length}), style: const TextStyle(fontSize: 11)),
      ],
    );
  }
}

class _Pivot extends StatelessWidget {
  const _Pivot({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final m = r.measures.firstWhere((m) => !m.masked);
    final d0 = r.dims[0], d1 = r.dims[1];
    // Chỉ cộng tổng cho chỉ số cộng được (số lượng, tiền); tỷ lệ / trung bình không cộng.
    final additive = m.unit == 'COUNT' || m.unit == 'VND';
    final rowKeys = <String, Object?>{};
    final colKeys = <String, Object?>{};
    final cells = <String, Map<String, dynamic>>{};
    for (final row in r.rows) {
      rowKeys.putIfAbsent('${row[d0.key]}', () => row[d0.key]);
      colKeys.putIfAbsent('${row[d1.key]}', () => row[d1.key]);
      cells['${row[d0.key]}|${row[d1.key]}'] = row;
    }
    final cols = colKeys.keys.toList();
    if (d1.type == 'date') cols.sort();
    final rowsK = rowKeys.keys.toList();
    if (d0.type == 'date') rowsK.sort();
    double sumRow(String rk) => cols.fold(0, (a, ck) => a + (toNum(cells['$rk|$ck']?[m.key]) ?? 0));
    double sumCol(String ck) => rowsK.fold(0, (a, rk) => a + (toNum(cells['$rk|$ck']?[m.key]) ?? 0));
    const bold = TextStyle(fontSize: 12, fontWeight: FontWeight.w700);
    return SingleChildScrollView(
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: DataTable(
          headingRowHeight: 36,
          dataRowMinHeight: 32,
          dataRowMaxHeight: 40,
          columnSpacing: 18,
          columns: [
            DataColumn(label: Text('${d0.label(lang)} / ${d1.label(lang)}', style: const TextStyle(fontSize: 12))),
            for (final ck in cols)
              DataColumn(numeric: true, label: Text(formatDim(colKeys[ck], d1, lang), style: const TextStyle(fontSize: 12))),
            if (additive) DataColumn(numeric: true, label: Text(context.tr('an.total'), style: bold)),
          ],
          rows: [
            for (final rk in rowsK)
              DataRow(
                cells: [
                  DataCell(Text(formatDim(rowKeys[rk], d0, lang), style: const TextStyle(fontSize: 12))),
                  for (final ck in cols)
                    DataCell(
                      Text(formatMeasure(cells['$rk|$ck']?[m.key], m.unit, lang, compact: false), style: const TextStyle(fontSize: 12)),
                      onTap: cells['$rk|$ck'] == null || onPoint == null
                          ? null
                          : () => onPoint!(pointOf(r, cells['$rk|$ck']!), captionOf(r, cells['$rk|$ck']!, lang)),
                    ),
                  if (additive) DataCell(Text(formatMeasure(sumRow(rk), m.unit, lang, compact: false), style: bold)),
                ],
              ),
            if (additive)
              DataRow(
                cells: [
                  DataCell(Text(context.tr('an.total'), style: bold)),
                  for (final ck in cols) DataCell(Text(formatMeasure(sumCol(ck), m.unit, lang, compact: false), style: bold)),
                  DataCell(Text(formatMeasure(rowsK.fold<double>(0, (a, rk) => a + sumRow(rk)), m.unit, lang, compact: false), style: bold)),
                ],
              ),
          ],
        ),
      ),
    );
  }
}

// ---------------- Lịch (chiều ngày) ----------------

class _CalendarView extends StatelessWidget {
  const _CalendarView({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final m = r.measures.firstWhere((m) => !m.masked);
    final d0 = r.dims.first;
    final byDay = <String, Map<String, dynamic>>{};
    for (final row in r.rows) {
      final s = row[d0.key]?.toString();
      if (s != null && s.length >= 10) byDay[s.substring(0, 10)] = row;
    }
    if (byDay.isEmpty) return AnalyticsTable(r: r, onPoint: onPoint);
    final months = byDay.keys.map((k) => k.substring(0, 7)).toSet().toList()..sort();
    final shown = months.length > 3 ? months.sublist(months.length - 3) : months;
    final maxV = byDay.values.fold<double>(0, (a, row) => math.max(a, toNum(row[m.key]) ?? 0));
    final base = Theme.of(context).colorScheme.primary;
    final wd = lang == 'vi' ? const ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'] : const ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
    return ListView(
      children: [
        for (final ym in shown.reversed) ...[
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Text('${ym.substring(5)}/${ym.substring(0, 4)}', style: const TextStyle(fontWeight: FontWeight.w600)),
          ),
          Builder(
            builder: (context) {
              final y = int.parse(ym.substring(0, 4)), mo = int.parse(ym.substring(5, 7));
              final first = DateTime(y, mo, 1);
              final days = DateTime(y, mo + 1, 0).day;
              final lead = first.weekday - 1; // Thứ Hai đầu tuần
              final cells = <Widget>[
                for (final w in wd)
                  Center(
                    child: Text(w, style: const TextStyle(fontSize: 10, fontWeight: FontWeight.w600)),
                  ),
                for (var i = 0; i < lead; i++) const SizedBox(),
                for (var d = 1; d <= days; d++)
                  Builder(
                    builder: (context) {
                      final key = '$ym-${d.toString().padLeft(2, '0')}';
                      final row = byDay[key];
                      final v = row == null ? null : toNum(row[m.key]);
                      final a = v == null || maxV == 0 ? 0.0 : 0.15 + 0.75 * (v / maxV);
                      return Tooltip(
                        message: row == null ? formatDate(key) : '${formatDate(key)}: ${formatMeasure(v, m.unit, lang)}',
                        child: InkWell(
                          onTap: row == null || onPoint == null ? null : () => onPoint!(pointOf(r, row), captionOf(r, row, lang)),
                          child: Container(
                            margin: const EdgeInsets.all(1),
                            alignment: Alignment.center,
                            decoration: BoxDecoration(color: v == null ? null : base.withValues(alpha: a), borderRadius: BorderRadius.circular(3)),
                            child: Text('$d', style: TextStyle(fontSize: 10, color: a > 0.5 ? Colors.white : null)),
                          ),
                        ),
                      );
                    },
                  ),
              ];
              return GridView.count(
                crossAxisCount: 7,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                childAspectRatio: 1.6,
                children: cells,
              );
            },
          ),
        ],
      ],
    );
  }
}

// ---------------- Kanban (cột theo chiều 1) ----------------

class _Kanban extends StatelessWidget {
  const _Kanban({required this.r, required this.lang, this.onPoint});
  final QResult r;
  final String lang;
  final PointCallback? onPoint;

  @override
  Widget build(BuildContext context) {
    final m = r.measures.firstWhere((m) => !m.masked);
    final d0 = r.dims.first;
    final d1 = r.dims.length > 1 ? r.dims[1] : null;
    final groups = <String, List<Map<String, dynamic>>>{};
    for (final row in r.rows) {
      groups.putIfAbsent(formatDim(row[d0.key], d0, lang), () => []).add(row);
    }
    final scheme = Theme.of(context).colorScheme;
    return ListView(
      scrollDirection: Axis.horizontal,
      children: [
        for (final g in groups.entries)
          Container(
            width: 200,
            margin: const EdgeInsets.only(right: 8),
            padding: const EdgeInsets.all(6),
            decoration: BoxDecoration(color: scheme.surfaceContainerHighest.withValues(alpha: 0.5), borderRadius: BorderRadius.circular(8)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(g.key, style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 12), overflow: TextOverflow.ellipsis),
                const SizedBox(height: 4),
                Expanded(
                  child: ListView(
                    children: [
                      for (final row in g.value)
                        Card(
                          child: InkWell(
                            onTap: onPoint == null ? null : () => onPoint!(pointOf(r, row), captionOf(r, row, lang)),
                            child: Padding(
                              padding: const EdgeInsets.all(8),
                              child: Text(
                                '${d1 == null ? '' : '${formatDim(row[d1.key], d1, lang)}: '}${formatMeasure(row[m.key], m.unit, lang)}',
                                style: const TextStyle(fontSize: 12),
                              ),
                            ),
                          ),
                        ),
                    ],
                  ),
                ),
              ],
            ),
          ),
      ],
    );
  }
}
