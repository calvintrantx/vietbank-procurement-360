import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import '../widgets/common.dart';
import 'copilot_controller.dart';

/// Nút AI Copilot nổi. Chỉ hiện khi máy chủ báo AI khả dụng cho người dùng ở màn hình hiện tại.
class CopilotFab extends StatefulWidget {
  const CopilotFab({super.key, required this.location});
  final String location;

  @override
  State<CopilotFab> createState() => _CopilotFabState();
}

class _CopilotFabState extends State<CopilotFab> {
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _refresh();
  }

  @override
  void didUpdateWidget(CopilotFab old) {
    super.didUpdateWidget(old);
    if (old.location != widget.location) _refresh();
  }

  void _refresh() {
    final state = context.read<AppState>();
    final user = state.user;
    if (user == null) return;
    final ctl = context.read<CopilotController>();
    final module = copilotContextOf(widget.location).module;
    WidgetsBinding.instance.addPostFrameCallback((_) => ctl.refreshStatus(userId: user.id, module: module, lang: state.locale.languageCode));
  }

  @override
  Widget build(BuildContext context) {
    context.watch<AppState>();
    final ctl = context.watch<CopilotController>();
    if (!ctl.available || ctl.open) return const SizedBox.shrink();
    return FloatingActionButton.extended(
      key: const Key('copilot-fab'),
      tooltip: context.tr('ai.open'),
      onPressed: () => ctl.toggle(true),
      icon: const Icon(Icons.auto_awesome),
      label: Text(context.tr('ai.title')),
    );
  }
}

/// Khoảng trống phía dưới vùng nội dung khi nút Copilot nổi đang hiện, để nút không che nút Lưu / Huỷ ở cuối form.
class CopilotFabSpacer extends StatelessWidget {
  const CopilotFabSpacer({super.key});

  @override
  Widget build(BuildContext context) {
    final ctl = context.watch<CopilotController>();
    return SizedBox(key: const Key('copilot-fab-spacer'), height: ctl.available && !ctl.open ? 72 : 0);
  }
}

/// Khung Copilot: bên phải (màn hình rộng, 400px) hoặc phủ toàn bộ vùng nội dung (màn hình hẹp). Thu gọn được.
class CopilotSidePanel extends StatelessWidget {
  const CopilotSidePanel({super.key, required this.location, this.fullWidth = false});
  final String location;
  final bool fullWidth;

  @override
  Widget build(BuildContext context) {
    final ctl = context.watch<CopilotController>();
    if (!ctl.open || !ctl.available) return const SizedBox.shrink();
    final panel = CopilotPanel(location: location, onClose: () => ctl.toggle(false));
    if (fullWidth) return panel;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        const VerticalDivider(width: 1),
        SizedBox(width: 400, child: panel),
      ],
    );
  }
}

/// Điều hướng từ Copilot; trên màn hình hẹp đóng khung Copilot để thấy màn hình đích.
void copilotGo(BuildContext context, String route) {
  if (!route.startsWith('/')) return; // chỉ điều hướng nội bộ
  final narrow = MediaQuery.sizeOf(context).width < 900;
  final ctl = context.read<CopilotController>();
  context.go(route);
  if (narrow) ctl.toggle(false);
}

class CopilotPanel extends StatefulWidget {
  const CopilotPanel({super.key, required this.location, required this.onClose});
  final String location;
  final VoidCallback onClose;

  @override
  State<CopilotPanel> createState() => _CopilotPanelState();
}

class _CopilotPanelState extends State<CopilotPanel> {
  final _input = TextEditingController();
  final _scroll = ScrollController();

  @override
  void dispose() {
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _send(String text) async {
    final ctl = context.read<CopilotController>();
    _input.clear();
    await ctl.send(text, location: widget.location, lang: context.read<AppState>().locale.languageCode);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent, duration: const Duration(milliseconds: 250), curve: Curves.easeOut);
    });
  }

  Future<void> _history() async {
    final ctl = context.read<CopilotController>();
    try {
      final items = await ctl.history();
      if (!mounted) return;
      final id = await showDialog<String>(
        context: context,
        builder: (dc) => AlertDialog(
          title: Text(context.tr('ai.history')),
          content: SizedBox(
            width: 420,
            child: items.isEmpty
                ? Text(context.tr('ai.history_empty'))
                : ListView(shrinkWrap: true, children: [
                    for (final c in items)
                      ListTile(
                        dense: true,
                        title: Text('${c['title']}', maxLines: 1, overflow: TextOverflow.ellipsis),
                        subtitle: Text(formatDateTime(c['updated_at']?.toString())),
                        onTap: () => Navigator.of(dc).pop(c['id'] as String),
                        trailing: IconButton(
                          tooltip: context.tr('common.delete'),
                          icon: const Icon(Icons.delete_outline),
                          onPressed: () async {
                            await ctl.deleteConversation(c['id'] as String);
                            if (dc.mounted) Navigator.of(dc).pop();
                          },
                        ),
                      ),
                  ]),
          ),
          actions: [TextButton(onPressed: () => Navigator.of(dc).pop(), child: Text(context.tr('common.close')))],
        ),
      );
      if (id != null) await ctl.loadConversation(id);
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ctl = context.watch<CopilotController>();
    final scheme = Theme.of(context).colorScheme;
    final retrieval = ctl.mode == 'RETRIEVAL_ONLY';
    return Material(
      color: scheme.surface,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
            child: Row(
              children: [
                Icon(Icons.auto_awesome, color: scheme.primary),
                const SizedBox(width: 8),
                Expanded(child: Text(context.tr('ai.title'), style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16))),
                _ModeBadge(retrieval: retrieval),
                IconButton(key: const Key('copilot-search'), tooltip: context.tr('ai.search'), icon: const Icon(Icons.manage_search), onPressed: () => showCopilotSearch(context, widget.location)),
                IconButton(tooltip: context.tr('ai.history'), icon: const Icon(Icons.history), onPressed: _history),
                IconButton(tooltip: context.tr('ai.new'), icon: const Icon(Icons.add_comment_outlined), onPressed: ctl.newConversation),
                IconButton(key: const Key('copilot-close'), tooltip: context.tr('common.close'), icon: const Icon(Icons.close), onPressed: widget.onClose),
              ],
            ),
          ),
          const Divider(height: 1),
          Expanded(
            child: ListView(
              controller: _scroll,
              padding: const EdgeInsets.all(12),
              children: [
                if (ctl.messages.isEmpty) ...[
                  Text(context.tr('ai.welcome'), style: TextStyle(color: scheme.onSurfaceVariant)),
                  if (retrieval) ...[const SizedBox(height: 8), _Notice(text: context.tr('ai.retrieval_notice'))],
                  const SizedBox(height: 12),
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final s in ctl.suggestions) ActionChip(label: Text(s, style: const TextStyle(fontSize: 13)), onPressed: () => _send(s)),
                  ]),
                ],
                for (final m in ctl.messages) _MessageView(message: m),
                if (ctl.sending) const Padding(padding: EdgeInsets.all(12), child: Center(child: SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2)))),
                if (ctl.error != null) _Notice(text: context.errorText(ctl.error!), error: true),
              ],
            ),
          ),
          const Divider(height: 1),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('copilot-input'),
                    controller: _input,
                    minLines: 1,
                    maxLines: 4,
                    maxLength: (ctl.status?['max_input_chars'] as num?)?.toInt() ?? 4000,
                    textInputAction: TextInputAction.send,
                    decoration: InputDecoration(hintText: context.tr('ai.placeholder'), counterText: ''),
                    onSubmitted: _send,
                  ),
                ),
                const SizedBox(width: 8),
                IconButton.filled(key: const Key('copilot-send'), tooltip: context.tr('ai.send'), onPressed: ctl.sending ? null : () => _send(_input.text), icon: const Icon(Icons.send)),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
            child: Text(context.tr('ai.disclaimer'), style: TextStyle(fontSize: 11, color: scheme.onSurfaceVariant)),
          ),
        ],
      ),
    );
  }
}

class _ModeBadge extends StatelessWidget {
  const _ModeBadge({required this.retrieval});
  final bool retrieval;

  @override
  Widget build(BuildContext context) {
    final c = retrieval ? Colors.orange : Colors.green;
    return Tooltip(
      message: context.tr(retrieval ? 'ai.mode.RETRIEVAL_ONLY.hint' : 'ai.mode.LLM.hint'),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(color: c.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(12), border: Border.all(color: c.withValues(alpha: 0.5))),
        child: Text(context.tr(retrieval ? 'ai.mode.RETRIEVAL_ONLY' : 'ai.mode.LLM'), style: TextStyle(fontSize: 11, color: c.shade800, fontWeight: FontWeight.w600)),
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.text, this.error = false});
  final String text;
  final bool error;

  @override
  Widget build(BuildContext context) {
    final c = error ? Theme.of(context).colorScheme.error : Colors.orange.shade800;
    return Container(
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(color: c.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(8)),
      child: Text(text, style: TextStyle(color: c, fontSize: 13)),
    );
  }
}

/// Hiển thị văn bản trả lời: hỗ trợ **đậm** và liên kết nội bộ dạng [nhãn](/duong-dan) (hiện nhãn; liên kết nằm ở nút bên dưới).
List<InlineSpan> _spans(String text, TextStyle base) {
  final cleaned = text.replaceAllMapped(RegExp(r'\[([^\]]+)\]\((/[^)\s]*)\)'), (m) => m.group(1)!);
  final out = <InlineSpan>[];
  final re = RegExp(r'\*\*([^*]+)\*\*');
  var i = 0;
  for (final m in re.allMatches(cleaned)) {
    if (m.start > i) out.add(TextSpan(text: cleaned.substring(i, m.start)));
    out.add(TextSpan(text: m.group(1), style: base.copyWith(fontWeight: FontWeight.w700)));
    i = m.end;
  }
  if (i < cleaned.length) out.add(TextSpan(text: cleaned.substring(i)));
  return out;
}

class _MessageView extends StatelessWidget {
  const _MessageView({required this.message});
  final CopilotMessage message;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final user = message.role == 'user';
    final base = TextStyle(fontSize: 14, color: scheme.onSurface, height: 1.4);
    final ctl = context.read<CopilotController>();
    return Align(
      alignment: user ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 6),
        padding: const EdgeInsets.all(10),
        constraints: const BoxConstraints(maxWidth: 360),
        decoration: BoxDecoration(
          color: user ? scheme.primary.withValues(alpha: 0.1) : scheme.surfaceContainerHighest.withValues(alpha: 0.5),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            SelectableText.rich(TextSpan(style: base, children: _spans(message.content, base))),
            for (final card in message.cards) card['type'] == 'action' ? _ActionCard(card: card) : _DataCard(card: card),
            if (message.links.isNotEmpty) ...[
              const SizedBox(height: 6),
              Wrap(spacing: 6, runSpacing: 6, children: [
                for (final l in message.links)
                  ActionChip(
                    avatar: const Icon(Icons.open_in_new, size: 16),
                    label: Text('${l['label']}', style: const TextStyle(fontSize: 12)),
                    onPressed: () => copilotGo(context, l['route'] as String),
                  ),
              ]),
            ],
            if (message.citations.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(context.tr('ai.sources'), style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: scheme.onSurfaceVariant)),
              for (final c in message.citations) _CitationRow(c: c),
            ],
            if (!user && !message.id.startsWith('local-'))
              Row(mainAxisAlignment: MainAxisAlignment.end, children: [
                IconButton(
                  tooltip: context.tr('ai.helpful'),
                  visualDensity: VisualDensity.compact,
                  icon: Icon(message.feedback == 1 ? Icons.thumb_up : Icons.thumb_up_outlined, size: 16),
                  onPressed: () => ctl.feedback(message, 1),
                ),
                IconButton(
                  tooltip: context.tr('ai.not_helpful'),
                  visualDensity: VisualDensity.compact,
                  icon: Icon(message.feedback == -1 ? Icons.thumb_down : Icons.thumb_down_outlined, size: 16),
                  onPressed: () => ctl.feedback(message, -1),
                ),
              ]),
          ],
        ),
      ),
    );
  }
}

class _CitationRow extends StatelessWidget {
  const _CitationRow({required this.c});
  final Map<String, dynamic> c;

  @override
  Widget build(BuildContext context) {
    final parts = <String>[
      '[${c['n'] ?? '-'}] ${c['title']}',
      if (c['version_no'] != null) 'v${c['version_no']}',
      if (c['effective_from'] != null) '${context.tr('ai.effective')} ${formatDate(c['effective_from']?.toString())}',
      if (c['as_of'] != null) '${context.tr('ai.as_of')} ${formatDateTime(c['as_of']?.toString())}',
      if (c['scope'] != null) '${context.tr('ai.scope')}: ${c['scope']}',
    ];
    return InkWell(
      onTap: () {
        if (c['type'] == 'kb') {
          showKbArticle(context, c['ref'] as String);
        } else if (c['route'] is String) {
          copilotGo(context, c['route'] as String);
        }
      },
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Text(parts.join(' · '), style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.primary)),
      ),
    );
  }
}

class _DataCard extends StatelessWidget {
  const _DataCard({required this.card});
  final Map<String, dynamic> card;

  @override
  Widget build(BuildContext context) {
    final cols = ((card['columns'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();
    final rows = ((card['rows'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();
    final lang = context.read<AppState>().locale.languageCode;
    String cell(Map<String, dynamic> col, Object? v) {
      if (col['masked'] == true) return '•••';
      if (v == null) return '—';
      if (col['unit'] == 'VND') return compactVnd(v.toString(), lang);
      return v.toString();
    }

    return Container(
      margin: const EdgeInsets.only(top: 8),
      decoration: BoxDecoration(border: Border.all(color: Theme.of(context).dividerColor), borderRadius: BorderRadius.circular(8)),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 6, 8, 0),
            child: Row(children: [
              Expanded(child: Text('${card['title']}', style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13))),
              if (card['withheld_from_ai'] == true)
                Tooltip(message: context.tr('ai.withheld_hint'), child: const Icon(Icons.shield_outlined, size: 16, color: Colors.green)),
            ]),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: DataTable(
              headingRowHeight: 32,
              dataRowMinHeight: 28,
              dataRowMaxHeight: 36,
              columnSpacing: 16,
              columns: [for (final c in cols) DataColumn(label: Text('${c['label']}', style: const TextStyle(fontSize: 12)))],
              rows: [
                for (final r in rows.take(20)) DataRow(cells: [for (final c in cols) DataCell(Text(cell(c, r[c['key']]), style: const TextStyle(fontSize: 12)))]),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
            child: Text(
              [
                '${context.tr('ai.source')}: ${card['source']}',
                '${context.tr('ai.as_of')} ${formatDateTime(card['as_of']?.toString())}',
                if (card['scope'] != null) '${context.tr('ai.scope')}: ${card['scope']}',
                if (card['truncated'] == true || rows.length > 20) context.tr('ai.truncated'),
                if (card['withheld_from_ai'] == true) context.tr('ai.withheld'),
              ].join(' · '),
              style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.onSurfaceVariant),
            ),
          ),
        ],
      ),
    );
  }
}

/// Thẻ đề xuất hành động Level 2/3: AI chỉ đề xuất, người dùng bấm Xác nhận thì hệ thống mới thực hiện.
class _ActionCard extends StatefulWidget {
  const _ActionCard({required this.card});
  final Map<String, dynamic> card;
  @override
  State<_ActionCard> createState() => _ActionCardState();
}

class _ActionCardState extends State<_ActionCard> {
  bool busy = false;

  Future<void> _decide(bool confirm) async {
    setState(() => busy = true);
    try {
      await context.read<CopilotController>().decideAction(widget.card, confirm: confirm);
      if (mounted) showSnack(context, context.tr(confirm ? 'ai.action.done' : 'ai.action.rejected'));
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.card;
    final p = ((c['payload'] as Map?) ?? const {}).cast<String, dynamic>();
    final status = (c['status'] ?? 'PROPOSED').toString();
    final scheme = Theme.of(context).colorScheme;
    final details = <String>[
      for (final k in ['pr_type', 'expense_type', 'priority', 'required_delivery_date', 'deadline', 'pr_code', 'task_code'])
        if (p[k] != null) '${context.tr('ai.action.f.$k')}: ${p[k]}',
    ];
    final body = (p['description'] ?? p['body'])?.toString();
    return Container(
      key: Key('ai-action-${c['proposal_id']}'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(border: Border.all(color: scheme.primary.withValues(alpha: 0.5)), borderRadius: BorderRadius.circular(8)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Icon(c['level'] == 2 ? Icons.edit_note : Icons.task_alt, size: 18, color: scheme.primary),
          const SizedBox(width: 6),
          Expanded(child: Text(context.tr('ai.action.code.${c['action_code']}'), style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13))),
          Text('Level ${c['level']}', style: TextStyle(fontSize: 11, color: scheme.onSurfaceVariant)),
        ]),
        const SizedBox(height: 4),
        Text('${c['title']}', style: const TextStyle(fontSize: 13)),
        if (body != null && body.isNotEmpty) Text(body, maxLines: 4, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12)),
        if (details.isNotEmpty) Text(details.join(' · '), style: TextStyle(fontSize: 11, color: scheme.onSurfaceVariant)),
        const SizedBox(height: 6),
        if (status == 'PROPOSED') ...[
          Text(context.tr('ai.action.confirm_hint'), style: TextStyle(fontSize: 11, color: scheme.onSurfaceVariant)),
          const SizedBox(height: 4),
          Row(mainAxisAlignment: MainAxisAlignment.end, children: [
            TextButton(key: const Key('ai-action-reject'), onPressed: busy ? null : () => _decide(false), child: Text(context.tr('ai.action.reject'))),
            const SizedBox(width: 6),
            FilledButton(key: const Key('ai-action-confirm'), onPressed: busy ? null : () => _decide(true), child: Text(context.tr('ai.action.confirm'))),
          ]),
        ] else
          Row(children: [
            Expanded(
              child: Text(
                '${context.tr('ai.action.status.$status')}${c['result_code'] != null ? ': ${c['result_code']}' : ''}${c['error_code'] != null ? ' (${context.tr('err.${c['error_code']}')})' : ''}',
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: status == 'CONFIRMED' ? Colors.green : scheme.onSurfaceVariant),
              ),
            ),
            if (status == 'CONFIRMED' && c['route'] is String)
              TextButton(onPressed: () => copilotGo(context, c['route'] as String), child: Text(context.tr('ai.action.open'))),
          ]),
      ]),
    );
  }
}

/// Đọc đầy đủ bài Knowledge Base (phiên bản đang hiệu lực).
Future<void> showKbArticle(BuildContext context, String code) async {
  final api = context.read<AppState>().api;
  try {
    final a = (await api.get('/ai/kb/articles/$code') as Map).cast<String, dynamic>();
    if (!context.mounted) return;
    await showDialog<void>(
      context: context,
      builder: (dc) => AlertDialog(
        title: Text('${a['title']}'),
        content: SizedBox(
          width: 560,
          child: SingleChildScrollView(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${context.tr('ai.version')} ${a['version_no']} · ${context.tr('ai.effective')} ${formatDate(a['effective_from']?.toString())}${a['source_ref'] != null ? ' · ${a['source_ref']}' : ''}',
                  style: TextStyle(fontSize: 12, color: Theme.of(context).colorScheme.onSurfaceVariant)),
              const SizedBox(height: 12),
              SelectableText('${a['body']}'),
            ]),
          ),
        ),
        actions: [
          if (a['route'] is String)
            TextButton(onPressed: () { Navigator.of(dc).pop(); copilotGo(context, a['route'] as String); }, child: Text(context.tr('ai.go_screen'))),
          TextButton(onPressed: () => Navigator.of(dc).pop(), child: Text(context.tr('common.close'))),
        ],
      ),
    );
  } catch (e) {
    if (context.mounted) showSnack(context, context.errorText(e), error: true);
  }
}

/// AI Global Search: tìm trong Knowledge Base và các màn hình được phép (không dùng LLM).
Future<void> showCopilotSearch(BuildContext context, String location) async {
  final api = context.read<AppState>().api;
  final lang = context.read<AppState>().locale.languageCode;
  final module = copilotContextOf(location).module;
  final ctrl = TextEditingController();
  Map<String, dynamic>? res;
  Object? err;
  await showDialog<void>(
    context: context,
    builder: (dc) => StatefulBuilder(
      builder: (dc, setS) => AlertDialog(
        title: Text(context.tr('ai.search')),
        content: SizedBox(
          width: 520,
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            TextField(
              key: const Key('copilot-search-input'),
              controller: ctrl,
              autofocus: true,
              decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: context.tr('ai.search_hint')),
              onSubmitted: (q) async {
                if (q.trim().isEmpty) return;
                try {
                  final r = (await api.get('/ai/search', query: {'q': q.trim(), 'module': module, 'lang': lang}) as Map).cast<String, dynamic>();
                  setS(() { res = r; err = null; });
                } catch (e) {
                  setS(() => err = e);
                }
              },
            ),
            const SizedBox(height: 8),
            if (err != null) Text(context.errorText(err!), style: TextStyle(color: Theme.of(context).colorScheme.error)),
            if (res != null)
              Flexible(
                child: ListView(shrinkWrap: true, children: [
                  for (final s in (res!['screens'] as List))
                    ListTile(dense: true, leading: const Icon(Icons.open_in_new), title: Text('${s['label']}'), onTap: () { Navigator.of(dc).pop(); copilotGo(context, s['route'] as String); }),
                  for (final a in (res!['articles'] as List))
                    ListTile(
                      dense: true,
                      leading: const Icon(Icons.menu_book_outlined),
                      title: Text('${a['title']}'),
                      subtitle: Text('${a['snippet']}', maxLines: 2, overflow: TextOverflow.ellipsis),
                      onTap: () { Navigator.of(dc).pop(); showKbArticle(context, a['code'] as String); },
                    ),
                  if ((res!['screens'] as List).isEmpty && (res!['articles'] as List).isEmpty) Text(context.tr('ai.no_results')),
                ]),
              ),
          ]),
        ),
        actions: [TextButton(onPressed: () => Navigator.of(dc).pop(), child: Text(context.tr('common.close')))],
      ),
    ),
  );
  ctrl.dispose();
}
