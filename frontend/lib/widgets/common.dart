import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';

import '../core/format.dart';
import '../core/i18n.dart';

class StatusChip extends StatelessWidget {
  const StatusChip(this.status, {super.key, this.dense = false});
  final String status;
  final bool dense;

  @override
  Widget build(BuildContext context) {
    final c = statusColor(status);
    return Container(
      padding: EdgeInsets.symmetric(horizontal: dense ? 6 : 10, vertical: dense ? 2 : 4),
      decoration: BoxDecoration(
        color: c.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: c.withValues(alpha: 0.4)),
      ),
      child: Text(
        context.label(status),
        style: TextStyle(color: c, fontSize: dense ? 11 : 12, fontWeight: FontWeight.w600),
      ),
    );
  }
}

class PriorityDot extends StatelessWidget {
  const PriorityDot(this.priority, {super.key});
  final String priority;

  @override
  Widget build(BuildContext context) {
    final c = priorityColor(priority);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 8,
          height: 8,
          decoration: BoxDecoration(color: c, shape: BoxShape.circle),
        ),
        const SizedBox(width: 6),
        Text(context.label(priority), style: const TextStyle(fontSize: 13)),
      ],
    );
  }
}

class ProgressCell extends StatelessWidget {
  const ProgressCell(this.value, {super.key, this.width = 90});
  final int value;
  final double width;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: width,
      child: Row(
        children: [
          Expanded(
            child: ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(value: value / 100, minHeight: 6),
            ),
          ),
          const SizedBox(width: 6),
          Text('$value%', style: const TextStyle(fontSize: 12)),
        ],
      ),
    );
  }
}

class KpiCard extends StatelessWidget {
  const KpiCard({super.key, required this.label, required this.value, required this.icon, this.color, this.onTap});
  final String label;
  final String value;
  final IconData icon;
  final Color? color;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final c = color ?? Theme.of(context).colorScheme.primary;
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Row(
            children: [
              Container(
                padding: const EdgeInsets.all(10),
                decoration: BoxDecoration(color: c.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
                child: Icon(icon, color: c),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      value,
                      style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    const SizedBox(height: 2),
                    Text(label, style: TextStyle(color: Theme.of(context).colorScheme.onSurfaceVariant, fontSize: 13), maxLines: 2),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class SectionCard extends StatelessWidget {
  const SectionCard({super.key, required this.title, required this.child, this.trailing});
  final String title;
  final Widget child;
  final Widget? trailing;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
                ),
                ?trailing,
              ],
            ),
            const SizedBox(height: 12),
            child,
          ],
        ),
      ),
    );
  }
}

/// Biểu đồ cột ngang đơn giản (không phụ thuộc thư viện ngoài). Bấm vào cột để drill-down.
class HBarChart extends StatelessWidget {
  const HBarChart({super.key, required this.items, this.onTap});
  final List<({String label, int value, Color color, String? key})> items;
  final void Function(String key)? onTap;

  @override
  Widget build(BuildContext context) {
    if (items.isEmpty) return Padding(padding: const EdgeInsets.all(12), child: Text(context.tr('common.empty')));
    final maxV = items.map((e) => e.value).fold<int>(1, math.max);
    return Column(
      children: [
        for (final it in items)
          InkWell(
            onTap: it.key != null && onTap != null ? () => onTap!(it.key!) : null,
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  SizedBox(
                    width: 140,
                    child: Text(it.label, style: const TextStyle(fontSize: 13), overflow: TextOverflow.ellipsis),
                  ),
                  Expanded(
                    child: LayoutBuilder(
                      builder: (context, c) {
                        final w = math.max(4.0, c.maxWidth * it.value / maxV);
                        return Align(
                          alignment: Alignment.centerLeft,
                          child: Container(
                            height: 18,
                            width: w,
                            decoration: BoxDecoration(color: it.color, borderRadius: BorderRadius.circular(4)),
                          ),
                        );
                      },
                    ),
                  ),
                  SizedBox(
                    width: 36,
                    child: Text(
                      '${it.value}',
                      textAlign: TextAlign.right,
                      style: const TextStyle(fontWeight: FontWeight.w600),
                    ),
                  ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

class LoadingOrError extends StatelessWidget {
  const LoadingOrError({super.key, this.error, required this.onRetry});
  final Object? error;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    if (error == null) {
      return const Center(
        child: Padding(padding: EdgeInsets.all(32), child: CircularProgressIndicator()),
      );
    }
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.error_outline, size: 40, color: Colors.redAccent),
            const SizedBox(height: 8),
            Text(context.errorText(error!), textAlign: TextAlign.center),
            const SizedBox(height: 12),
            OutlinedButton.icon(onPressed: onRetry, icon: const Icon(Icons.refresh), label: Text(context.tr('common.reload'))),
          ],
        ),
      ),
    );
  }
}

/// Hiển thị giá trị hoặc biểu tượng khoá khi trường bị ẩn do phân quyền.
class MaskedValue extends StatelessWidget {
  const MaskedValue({super.key, required this.text, required this.masked});
  final String text;
  final bool masked;

  @override
  Widget build(BuildContext context) {
    if (!masked) return Text(text);
    return Tooltip(
      message: context.tr('common.hidden'),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.lock_outline, size: 14, color: Theme.of(context).colorScheme.outline),
          const SizedBox(width: 4),
          Text('•••••', style: TextStyle(color: Theme.of(context).colorScheme.outline)),
        ],
      ),
    );
  }
}

/// Lỗi trong hộp thoại (snackbar nằm sau lớp phủ hộp thoại nên không đọc được).
Future<void> showErrorDialog(BuildContext context, Object e) => showDialog<void>(
  context: context,
  builder: (ctx) => AlertDialog(
    content: Text(context.errorText(e), key: const Key('error-dialog-text')),
    actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: Text(context.tr('common.close')))],
  ),
);

void showSnack(BuildContext context, String msg, {bool error = false}) {
  ScaffoldMessenger.of(context)
      .showSnackBar(SnackBar(content: Text(msg), backgroundColor: error ? Colors.red.shade700 : null, behavior: SnackBarBehavior.floating));
}

/// Hộp thoại nhập lý do/ghi chú (bắt buộc khi [required]).
Future<String?> askComment(BuildContext context, {required String title, bool required = false, String? label}) {
  final ctrl = TextEditingController();
  final formKey = GlobalKey<FormState>();
  return showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: Form(
        key: formKey,
        child: SizedBox(
          width: 420,
          child: TextFormField(
            controller: ctrl,
            autofocus: true,
            maxLines: 3,
            maxLength: 1000,
            decoration: InputDecoration(labelText: label ?? context.tr('common.comment')),
            validator: (v) => required && (v == null || v.trim().length < 5) ? context.tr('common.required') : null,
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx), child: Text(context.tr('common.cancel'))),
        FilledButton(
          onPressed: () {
            if (formKey.currentState!.validate()) Navigator.pop(ctx, ctrl.text.trim());
          },
          child: Text(context.tr('common.confirm')),
        ),
      ],
    ),
  );
}

/// Hộp thoại nhập 1 dòng văn bản (tên dashboard...). Trả về null khi huỷ.
Future<String?> askText(BuildContext context, {required String title, required String label, String? initial, int minLength = 2, int maxLength = 200}) {
  final ctrl = TextEditingController(text: initial);
  final formKey = GlobalKey<FormState>();
  return showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: Form(
        key: formKey,
        child: SizedBox(
          width: 420,
          child: TextFormField(
            key: const Key('ask-text'),
            controller: ctrl,
            autofocus: true,
            maxLength: maxLength,
            decoration: InputDecoration(labelText: label),
            validator: (v) => v == null || v.trim().length < minLength ? context.tr('common.required') : null,
          ),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx), child: Text(context.tr('common.cancel'))),
        FilledButton(
          key: const Key('ask-ok'),
          onPressed: () {
            if (formKey.currentState!.validate()) Navigator.pop(ctx, ctrl.text.trim());
          },
          child: Text(context.tr('common.confirm')),
        ),
      ],
    ),
  );
}

/// Hộp thoại xác nhận Có / Không.
Future<bool> confirmDialog(BuildContext context, String message) async {
  final r = await showDialog<bool>(
    context: context,
    builder: (ctx) => AlertDialog(
      content: SizedBox(width: 420, child: Text(message)),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(context.tr('common.cancel'))),
        FilledButton(key: const Key('confirm-ok'), onPressed: () => Navigator.pop(ctx, true), child: Text(context.tr('common.confirm'))),
      ],
    ),
  );
  return r ?? false;
}
