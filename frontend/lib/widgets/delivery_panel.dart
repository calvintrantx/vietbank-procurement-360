import 'dart:async';

import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import 'common.dart';
import 'forms.dart';

/// Giao hàng và nghiệm thu của một hợp đồng. Ghi nhận giao hàng theo dòng (không vượt số lượng đặt);
/// biên bản nghiệm thu do người này lập, người khác (Maker-Checker) quyết định.
class DeliveryPanel extends StatefulWidget {
  const DeliveryPanel({super.key, required this.contractId, required this.contractStatus, this.milestones = const []});
  final String contractId;
  final String contractStatus;
  final List milestones;

  @override
  State<DeliveryPanel> createState() => _DeliveryPanelState();
}

class _DeliveryPanelState extends State<DeliveryPanel> {
  Map<String, dynamic>? _data;
  Object? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final r = await context.read<AppState>().api.get('/deliveries/contract/${widget.contractId}') as Map;
      if (mounted) setState(() { _data = r.cast<String, dynamic>(); _error = null; });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _run(Future<void> Function() call) async {
    setState(() => _busy = true);
    try {
      await call();
      if (!mounted) return;
      showSnack(context, context.tr('common.saved'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _record() async {
    final lines = (_data!['lines'] as List).cast<Map>().where((l) => double.parse('${l['remaining']}') > 0).toList();
    if (lines.isEmpty) {
      showSnack(context, context.tr('dlv.fully_received'), error: true);
      return;
    }
    final f = await showFormDialog(context, title: context.tr('dlv.record'), fields: [
      FieldSpec('delivery_date', context.tr('dlv.date'), type: FieldType.date, required: true, initial: isoDate(DateTime.now())),
      FieldSpec('delivered_by', context.tr('dlv.delivered_by')),
      for (final l in lines) FieldSpec('q_${l['contract_line_id']}', '${l['item_name']} (${context.tr('dlv.remaining')}: ${l['remaining']} ${l['uom']})', type: FieldType.number),
      FieldSpec('condition', context.tr('dlv.condition'), type: FieldType.select, initial: 'GOOD', options: [for (final c in const ['GOOD', 'DAMAGED', 'SHORT_SHIPPED']) (c, context.label(c))]),
      FieldSpec('note', context.tr('common.note'), type: FieldType.multiline, maxLength: 1000),
    ]);
    if (f == null || !mounted) return;
    final picked = [
      for (final l in lines)
        if (f['q_${l['contract_line_id']}'] != null) {'contract_line_id': l['contract_line_id'], 'quantity': f['q_${l['contract_line_id']}'], 'condition': f['condition'] ?? 'GOOD'},
    ];
    if (picked.isEmpty) {
      showSnack(context, context.tr('dlv.need_qty'), error: true);
      return;
    }
    await _run(() async {
      await context.read<AppState>().api.post('/deliveries/contract/${widget.contractId}/deliveries', {
        'delivery_date': f['delivery_date'],
        if (f['delivered_by'] != null) 'delivered_by': f['delivered_by'],
        if (f['note'] != null) 'note': f['note'],
        'lines': picked,
      });
    });
  }

  Future<void> _cancelDelivery(Map d) async {
    final reason = await askComment(context, title: context.tr('dlv.cancel'), required: true);
    if (reason == null) return;
    await _run(() async => await context.read<AppState>().api.post('/deliveries/${d['id']}/cancel', {'reason': reason}));
  }

  Future<void> _raiseAcceptance() async {
    final taken = {for (final a in (_data!['acceptances'] as List).cast<Map>().where((a) => a['status'] == 'SUBMITTED' || a['status'] == 'ACCEPTED')) ...(a['delivery_ids'] as List).cast<String>()};
    final free = (_data!['deliveries'] as List).cast<Map>().where((d) => d['status'] == 'RECORDED' && !taken.contains(d['id'])).toList();
    final f = await showFormDialog(context, title: context.tr('dlv.raise_acceptance'), fields: [
      FieldSpec('acceptance_type', context.tr('dlv.type'), type: FieldType.select, required: true, initial: 'GOODS', options: [for (final t in const ['GOODS', 'SERVICE']) (t, context.tr('dlv.type.$t'))]),
      FieldSpec('delivery_id', context.tr('dlv.delivery'), type: FieldType.select, options: [for (final d in free) ('${d['id']}', '${d['code']} · ${formatDate('${d['delivery_date']}')}')]),
      FieldSpec('milestone_id', context.tr('dlv.milestone'), type: FieldType.select, options: [for (final m in widget.milestones.cast<Map>()) ('${m['id']}', '#${m['seq']} ${m['description']}')]),
      FieldSpec('note', context.tr('common.note'), type: FieldType.multiline, maxLength: 1000),
    ]);
    if (f == null || !mounted) return;
    await _run(() async {
      await context.read<AppState>().api.post('/deliveries/contract/${widget.contractId}/acceptances', {
        'acceptance_type': f['acceptance_type'],
        if (f['delivery_id'] != null) 'delivery_ids': [f['delivery_id']],
        if (f['milestone_id'] != null) 'milestone_id': f['milestone_id'],
        if (f['note'] != null) 'note': f['note'],
      });
    });
  }

  Future<void> _decide(Map a, String decision) async {
    final comment = await askComment(context, title: context.tr('dlv.$decision'), required: decision == 'reject');
    if (comment == null) return;
    await _run(() async => await context.read<AppState>().api.post('/deliveries/acceptances/${a['id']}/decision', {'decision': decision, if (comment.isNotEmpty) 'comment': comment}));
  }

  @override
  Widget build(BuildContext context) {
    final user = context.watch<AppState>().user!;
    if (!user.can('delivery.read')) return const SizedBox.shrink();
    final d = _data;
    final active = widget.contractStatus == 'ACTIVE';
    return SectionCard(
      title: context.tr('dlv.title'),
      trailing: d != null && active && user.can('delivery.record') && !_busy
          ? Wrap(spacing: 8, children: [
              OutlinedButton(key: const Key('dlv-record'), onPressed: _record, child: Text(context.tr('dlv.record'))),
              OutlinedButton(key: const Key('dlv-accept-new'), onPressed: _raiseAcceptance, child: Text(context.tr('dlv.raise_acceptance'))),
            ])
          : null,
      child: _error != null
          ? Text(context.errorText(_error!), style: TextStyle(color: Theme.of(context).colorScheme.error))
          : d == null
              ? const LinearProgressIndicator()
              : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  for (final l in (d['lines'] as List).cast<Map>()) Text('${l['item_name']}: ${l['received']} / ${l['ordered']} ${l['uom']} (${context.tr('dlv.remaining')}: ${l['remaining']})'),
                  const SizedBox(height: 8),
                  Text(context.tr('dlv.deliveries'), style: const TextStyle(fontWeight: FontWeight.w700)),
                  if ((d['deliveries'] as List).isEmpty) Text(context.tr('common.empty')),
                  for (final x in (d['deliveries'] as List).cast<Map>())
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Text('${x['code']} · ${formatDate('${x['delivery_date']}')}${x['delivered_by'] != null ? ' · ${x['delivered_by']}' : ''}'),
                      subtitle: Text('${x['recorded_by_name']}${x['status'] == 'CANCELLED' ? ' · ${context.tr('dlv.cancelled')}: ${x['cancel_reason']}' : ''}'),
                      trailing: x['status'] == 'RECORDED' && active && user.can('delivery.record') && !_busy
                          ? TextButton(key: Key('dlv-cancel-${x['code']}'), onPressed: () => _cancelDelivery(x), child: Text(context.tr('dlv.cancel')))
                          : null,
                    ),
                  const SizedBox(height: 8),
                  Text(context.tr('dlv.acceptances'), style: const TextStyle(fontWeight: FontWeight.w700)),
                  if ((d['acceptances'] as List).isEmpty) Text(context.tr('common.empty')),
                  for (final a in (d['acceptances'] as List).cast<Map>())
                    ListTile(
                      dense: true,
                      contentPadding: EdgeInsets.zero,
                      title: Wrap(spacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
                        Text('${a['code']} · ${context.tr('dlv.type.${a['acceptance_type']}')}'),
                        Tag(context.tr('dlv.st.${a['status']}'), status: '${a['status']}'),
                      ]),
                      subtitle: Text('${a['created_by_name']}${a['decided_by_name'] != null ? ' › ${a['decided_by_name']}' : ''}${a['decision_comment'] != null ? ' · ${a['decision_comment']}' : ''}'),
                      trailing: a['status'] == 'SUBMITTED' && user.can('delivery.accept') && a['created_by'] != user.id && !_busy
                          ? Wrap(children: [
                              TextButton(key: Key('acc-accept-${a['code']}'), onPressed: () => _decide(a, 'accept'), child: Text(context.tr('dlv.accept'))),
                              TextButton(key: Key('acc-reject-${a['code']}'), onPressed: () => _decide(a, 'reject'), child: Text(context.tr('dlv.reject'))),
                            ])
                          : null,
                    ),
                ]),
    );
  }
}
