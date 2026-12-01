import 'package:material_ui/material_ui.dart';
import 'package:provider/provider.dart';

import '../core/api_client.dart';
import '../core/app_state.dart';
import '../core/i18n.dart';
import 'custom_fields_panel.dart' show fieldLabel;
import 'form_layout.dart';

/// Xem trước form của một bộ Custom Field theo vai trò (Administration Studio).
/// Server tính trường nào hiện / sửa được theo quyền của vai trò trong DB; không đọc dữ liệu nghiệp vụ.
Future<void> previewFieldSet(BuildContext context, Map<String, dynamic> payload) =>
    showDialog<void>(context: context, builder: (_) => FormPreviewDialog(payload: payload));

class FormPreviewDialog extends StatefulWidget {
  const FormPreviewDialog({super.key, required this.payload});
  final Map<String, dynamic> payload;

  @override
  State<FormPreviewDialog> createState() => _FormPreviewDialogState();
}

class _FormPreviewDialogState extends State<FormPreviewDialog> {
  List<Map<String, dynamic>>? _roles;
  String? _role;
  Map<String, dynamic>? _preview;
  String? _error;
  bool _loading = false;

  ApiClient get _api => context.read<AppState>().api;

  @override
  void initState() {
    super.initState();
    _loadRoles();
  }

  Future<void> _loadRoles() async {
    try {
      final r = (await _api.get('/config/form-preview/roles') as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
      if (mounted) setState(() => _roles = r);
    } catch (e) {
      if (mounted) setState(() => _error = context.errorText(e));
    }
  }

  Future<void> _pick(String? role) async {
    if (role == null) return;
    setState(() { _role = role; _loading = true; _error = null; _preview = null; });
    try {
      final r = await _api.post('/config/form-preview', {'payload': widget.payload, 'role': role}) as Map;
      if (mounted) setState(() => _preview = r.cast<String, dynamic>());
    } on ApiException catch (e) {
      if (!mounted) return;
      final details = e.details is List ? (e.details as List).whereType<Map>().map((d) => '${d['path']}: ${d['message']}').join('\n') : '';
      setState(() => _error = details.isEmpty ? context.errorText(e) : '${context.errorText(e)}\n$details');
    } catch (e) {
      if (mounted) setState(() => _error = context.errorText(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  /// Quyền trên hồ sơ gốc (PR / Task) của vai trò: không đọc được thì không thấy form; không cập nhật được thì chỉ xem.
  String _recordNote(Map r) {
    if (r['read'] != true) return context.tr('fp.no_record_read');
    if (r['update'] != true) return context.tr('fp.no_record_update', {'r': context.tr('fp.scope.${r['read_scope']}')});
    return context.tr('fp.record_scope', {'r': context.tr('fp.scope.${r['read_scope']}'), 'u': context.tr('fp.scope.${r['update_scope']}')});
  }

  Widget _field(Map<String, dynamic> f) {
    final editable = f['editable'] == true;
    final theme = Theme.of(context);
    return InputDecorator(
      key: Key('fp-field-${f['key']}'),
      decoration: InputDecoration(
        labelText: '${fieldLabel(context, f)}${f['required'] == true && editable ? ' *' : ''}',
        helperText: f['visible_if'] != null ? '${context.tr('fp.conditional')}: ${f['visible_if']}' : null,
        suffixIcon: Icon(editable ? Icons.edit_outlined : Icons.lock_outline, size: 18, color: editable ? theme.colorScheme.primary : theme.colorScheme.onSurfaceVariant),
      ),
      child: Text(
        '${context.tr('fse.t.${f['type']}')} · ${context.tr(editable ? 'fp.editable' : 'fp.read_only')}',
        style: theme.textTheme.bodySmall,
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final en = context.read<AppState>().locale.languageCode == 'en';
    final p = _preview;
    final fields = ((p?['fields'] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();
    final visible = fields.where((f) => f['visible'] == true).toList();
    final hidden = fields.where((f) => f['visible'] != true).toList();
    return AlertDialog(
      title: Text('${context.tr('fp.title')} · ${widget.payload['entity'] ?? ''}'),
      content: SizedBox(
        width: 720,
        height: 560,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(context.tr('fp.hint'), style: Theme.of(context).textTheme.bodySmall),
          const SizedBox(height: 8),
          DropdownButtonFormField<String>(
            key: const Key('fp-role'),
            initialValue: _role,
            isExpanded: true,
            decoration: InputDecoration(labelText: context.tr('fp.role')),
            items: [
              for (final r in _roles ?? const <Map<String, dynamic>>[])
                DropdownMenuItem(value: '${r['code']}', child: Text('${(en ? r['name_en'] : null) ?? r['name_vi'] ?? r['code']} (${r['code']})', overflow: TextOverflow.ellipsis)),
            ],
            onChanged: _roles == null ? null : _pick,
          ),
          const SizedBox(height: 12),
          if (_error != null) Text(_error!, key: const Key('fp-error'), style: TextStyle(color: Theme.of(context).colorScheme.error)),
          if (_loading) const LinearProgressIndicator(),
          if (p != null)
            Expanded(
              child: SingleChildScrollView(
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Text(
                    context.tr('fp.summary', {'v': visible.length, 'e': visible.where((f) => f['editable'] == true).length, 'h': hidden.length}),
                    key: const Key('fp-summary'),
                    style: Theme.of(context).textTheme.labelLarge,
                  ),
                  if (p['record_access'] is Map) Padding(padding: const EdgeInsets.only(top: 4), child: Text(_recordNote(p['record_access'] as Map), key: const Key('fp-record'), style: Theme.of(context).textTheme.bodySmall)),
                  const SizedBox(height: 12),
                  if (visible.isEmpty) Text(context.tr('fp.none_visible')),
                  FieldSections(sections: groupFields(context, (p['groups'] as List?) ?? const [], visible), itemBuilder: _field, keyPrefix: 'fp'),
                  if (hidden.isNotEmpty) ...[
                    const Divider(height: 24),
                    Text(context.tr('fp.hidden'), key: const Key('fp-hidden'), style: Theme.of(context).textTheme.titleSmall),
                    const SizedBox(height: 4),
                    for (final f in hidden)
                      Text('• ${fieldLabel(context, f)} (${f['view_permission'] ?? ''})', key: Key('fp-hidden-${f['key']}'), style: Theme.of(context).textTheme.bodySmall),
                  ],
                ]),
              ),
            ),
        ]),
      ),
      actions: [TextButton(onPressed: () => Navigator.of(context).pop(), child: Text(context.tr('common.close')))],
    );
  }
}
