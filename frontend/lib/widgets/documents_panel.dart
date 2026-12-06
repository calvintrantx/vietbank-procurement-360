import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/app_state.dart';
import '../core/file_saver.dart';
import '../core/format.dart';
import '../core/i18n.dart';
import 'common.dart';
import 'forms.dart';

/// Loại tài liệu cho phép theo hồ sơ (khớp backend `KINDS`).
const documentKinds = {
  'pr': ['TTNS', 'SPEC', 'QUOTATION', 'INTAKE_DOC', 'OTHER'],
  'ttms': ['TTMS_DRAFT', 'TTMS_APPROVED_PDF', 'TTMS_SIGNED', 'COMPARISON', 'OTHER'],
  'contract': ['CONTRACT_SIGNED', 'APPENDIX_SIGNED', 'PO_SIGNED', 'GUARANTEE', 'ACCEPTANCE', 'OTHER'],
  'payment': ['PAYMENT_EVIDENCE', 'INVOICE', 'ACCEPTANCE', 'OTHER'],
};

/// Tài liệu đính kèm của một hồ sơ: tải lên (quét mã độc phía máy chủ), tải về, link chia sẻ có thời hạn cho PDF.
class DocumentsPanel extends StatefulWidget {
  const DocumentsPanel({super.key, required this.entity, required this.entityId, this.canUpload = true});
  final String entity;
  final String entityId;
  final bool canUpload;

  @override
  State<DocumentsPanel> createState() => _DocumentsPanelState();
}

class _DocumentsPanelState extends State<DocumentsPanel> {
  List<Map<String, dynamic>>? _items;
  bool _canDownload = true;
  Object? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    final api = context.read<AppState>().api;
    try {
      final r = await api.get('/documents', query: {'entity': widget.entity, 'entity_id': widget.entityId}) as Map;
      if (!mounted) return;
      setState(() {
        _items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
        _canDownload = r['can_download'] != false;
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  Future<void> _upload() async {
    final picked = await FilePicker.pickFiles(type: FileType.custom, allowedExtensions: const ['pdf', 'png', 'jpg', 'jpeg', 'docx', 'xlsx']);
    if (picked.isEmpty) return;
    final file = picked.first;
    final bytes = await file.readAsBytes();
    if (!mounted) return;
    final kinds = documentKinds[widget.entity]!;
    final form = await showFormDialog(context, title: context.tr('doc.upload'), note: file.name, fields: [
      FieldSpec('doc_kind', context.tr('doc.kind'), type: FieldType.select, required: true, initial: kinds.last, options: [for (final k in kinds) (k, context.label(k))]),
    ]);
    if (form == null || !mounted) return;
    setState(() => _busy = true);
    try {
      await context.read<AppState>().api.upload('/documents', {'entity': widget.entity, 'entity_id': widget.entityId, 'doc_kind': form['doc_kind']!}, file.name, bytes);
      if (!mounted) return;
      showSnack(context, context.tr('doc.uploaded'));
      await _load();
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  /// Xem trước PDF đã đóng dấu người xem (AT-MN-22): cùng quyền với tải về, mỗi lần xem được ghi nhật ký.
  Future<void> _preview(Map<String, dynamic> d) async {
    final api = context.read<AppState>().api;
    try {
      final saved = await previewPdf(d['filename'] as String, () => api.getBytes('/documents/${d['id']}/preview'));
      if (mounted && saved != null) showSnack(context, '${context.tr('doc.saved_to')} $saved');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _download(Map<String, dynamic> d) async {
    setState(() => _busy = true);
    try {
      final bytes = await context.read<AppState>().api.getBytes('/documents/${d['id']}/download');
      final saved = await saveBytesFile(d['filename'] as String, bytes, mime: d['mime_type'] as String);
      if (mounted) showSnack(context, saved == null ? context.tr('doc.downloaded') : '${context.tr('doc.saved_to')} $saved');
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _share(Map<String, dynamic> d) async {
    final f = await showFormDialog(context, title: context.tr('doc.share'), note: context.tr('doc.share_note'), fields: [
      FieldSpec('ttl_hours', context.tr('doc.share_ttl'), type: FieldType.number, required: true, initial: '24'),
      FieldSpec('max_downloads', context.tr('doc.share_max'), type: FieldType.number, required: true, initial: '3'),
      FieldSpec('note', context.tr('doc.share_label'), maxLength: 200),
    ]);
    if (f == null || !mounted) return;
    final api = context.read<AppState>().api;
    try {
      final r = await api.post('/documents/${d['id']}/share-links', {
        'ttl_hours': int.tryParse(f['ttl_hours']!.split('.').first) ?? 24,
        'max_downloads': int.tryParse(f['max_downloads']!.split('.').first) ?? 3,
        if (f['note'] != null) 'note': f['note'],
      }) as Map;
      final url = '${api.baseUrl}/shared-documents/${r['token']}';
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: Text(ctx.tr('doc.share_created')),
          content: SizedBox(
            width: 520,
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(ctx.tr('doc.share_once')),
              const SizedBox(height: 8),
              SelectableText(url, key: const Key('share-url')),
            ]),
          ),
          actions: [
            TextButton(
              onPressed: () async {
                await Clipboard.setData(ClipboardData(text: url));
                if (ctx.mounted) showSnack(ctx, ctx.tr('doc.copied'));
              },
              child: Text(ctx.tr('doc.copy')),
            ),
            FilledButton(onPressed: () => Navigator.pop(ctx), child: Text(ctx.tr('common.close'))),
          ],
        ),
      );
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  Future<void> _links(Map<String, dynamic> d) async {
    final api = context.read<AppState>().api;
    try {
      final r = await api.get('/documents/${d['id']}/share-links') as Map;
      final items = (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => StatefulBuilder(
          builder: (ctx, setS) => AlertDialog(
            title: Text(ctx.tr('doc.links')),
            content: SizedBox(
              width: 520,
              child: items.isEmpty
                  ? Text(ctx.tr('doc.no_links'))
                  : Column(mainAxisSize: MainAxisSize.min, children: [
                      for (final l in items)
                        ListTile(
                          dense: true,
                          title: Text('${l['download_count']}/${l['max_downloads']} · ${formatDateTime(l['expires_at'] as String?)}'),
                          subtitle: Text('${l['created_by_name']}${l['note'] != null ? ' · ${l['note']}' : ''}'),
                          leading: Tag(ctx.tr(l['revoked_at'] != null ? 'doc.link_revoked' : (l['active'] == true ? 'doc.link_active' : 'doc.link_expired')), status: l['active'] == true ? 'ACTIVE' : 'CANCELLED'),
                          trailing: l['active'] == true
                              ? TextButton(
                                  onPressed: () async {
                                    try {
                                      await api.delete('/documents/${d['id']}/share-links/${l['id']}');
                                      l['active'] = false;
                                      l['revoked_at'] = DateTime.now().toIso8601String();
                                      setS(() {});
                                    } catch (e) {
                                      if (ctx.mounted) showSnack(ctx, ctx.errorText(e), error: true);
                                    }
                                  },
                                  child: Text(ctx.tr('doc.revoke')),
                                )
                              : null,
                        ),
                    ]),
            ),
            actions: [FilledButton(onPressed: () => Navigator.pop(ctx), child: Text(ctx.tr('common.close')))],
          ),
        ),
      );
    } catch (e) {
      if (mounted) showSnack(context, context.errorText(e), error: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = _items;
    return SectionCard(
      title: context.tr('doc.title'),
      trailing: widget.canUpload
          ? OutlinedButton.icon(key: const Key('doc-upload'), onPressed: _busy ? null : _upload, icon: const Icon(Icons.upload_file, size: 18), label: Text(context.tr('doc.upload')))
          : null,
      child: _error != null
          ? Text(context.errorText(_error!), style: TextStyle(color: Theme.of(context).colorScheme.error))
          : items == null
              ? const Padding(padding: EdgeInsets.all(8), child: LinearProgressIndicator())
              : items.isEmpty
                  ? Text(context.tr('doc.empty'))
                  : Column(children: [
                      for (final d in items)
                        ListTile(
                          key: Key('doc-${d['id']}'),
                          dense: true,
                          contentPadding: EdgeInsets.zero,
                          leading: Icon(d['mime_type'] == 'application/pdf' ? Icons.picture_as_pdf : Icons.insert_drive_file_outlined),
                          title: Text(d['filename'] as String, overflow: TextOverflow.ellipsis),
                          subtitle: Text('${context.label(d['doc_kind'] as String)} · ${d['uploaded_by_name']} · ${formatDateTime(d['uploaded_at'] as String?)}'
                              '${d['scan_status'] == 'CLEAN' ? ' · ${context.tr('doc.scan_clean')}' : ''}${d['is_confidential'] == true ? ' · ${context.tr('doc.confidential')}' : ''}'),
                          trailing: Wrap(spacing: 0, children: [
                            if (_canDownload && d['mime_type'] == 'application/pdf')
                              IconButton(key: Key('doc-preview-${d['id']}'), tooltip: context.tr('doc.preview'), icon: const Icon(Icons.visibility_outlined), onPressed: () => _preview(d)),
                            if (_canDownload) IconButton(tooltip: context.tr('doc.download'), icon: const Icon(Icons.download), onPressed: _busy ? null : () => _download(d)),
                            if (_canDownload && widget.canUpload && d['mime_type'] == 'application/pdf') ...[
                              IconButton(key: Key('doc-share-${d['id']}'), tooltip: context.tr('doc.share'), icon: const Icon(Icons.link), onPressed: () => _share(d)),
                              IconButton(tooltip: context.tr('doc.links'), icon: const Icon(Icons.list_alt), onPressed: () => _links(d)),
                            ],
                          ]),
                        ),
                    ]),
    );
  }
}
