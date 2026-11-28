import 'package:material_ui/material_ui.dart';

import '../core/api_client.dart';

/// Ánh xạ đường dẫn màn hình sang mã module (ngữ cảnh cho AI Copilot).
({String module, String? entityType, String? entityId}) copilotContextOf(String location) {
  const map = {
    '/dashboard': 'dashboard', '/prs': 'pr', '/plans': 'plan', '/rfqs': 'rfq', '/ttms': 'ttms', '/contracts': 'contract', '/tasks': 'task',
    '/analytics': 'analytics', '/assignments': 'assignment', '/vendors': 'vendor', '/kpi': 'kpi', '/packages': 'package',
    '/notifications': 'notification', '/users': 'user', '/ai-admin': 'ai',
  };
  var module = 'general';
  for (final e in map.entries) {
    if (location == e.key || location.startsWith('${e.key}/')) module = e.value;
  }
  final m = RegExp(r'^/prs/([0-9a-fA-F-]{36})').firstMatch(location);
  return (module: module, entityType: m != null ? 'pr' : null, entityId: m?.group(1));
}

class CopilotMessage {
  CopilotMessage(this.json);
  final Map<String, dynamic> json;
  String get id => (json['id'] ?? '').toString();
  String get role => json['role'] as String;
  String get content => (json['content'] ?? '').toString();
  List<Map<String, dynamic>> _list(String k) => ((json[k] as List?) ?? const []).map((e) => (e as Map).cast<String, dynamic>()).toList();
  List<Map<String, dynamic>> get citations => _list('citations');
  List<Map<String, dynamic>> get cards => _list('cards');
  List<Map<String, dynamic>> get links => _list('links');
  int? feedback;
}

/// Trạng thái AI Copilot (dùng chung toàn app). Lỗi của AI không bao giờ chặn giao diện chính:
/// mọi lỗi tải trạng thái chỉ ẩn nút Copilot.
class CopilotController extends ChangeNotifier {
  CopilotController(this.api);
  final ApiClient api;

  Map<String, dynamic>? status;
  String? _statusKey;
  bool open = false;
  bool sending = false;
  String? conversationId;
  final List<CopilotMessage> messages = [];
  String? lastMode;
  Object? error;

  bool get available => status?['available'] == true;
  String get mode => (lastMode ?? status?['mode'] ?? 'NONE').toString();
  List<String> get suggestions => ((status?['suggestions'] as List?) ?? const []).map((e) => e.toString()).toList();

  /// Tải trạng thái theo người dùng + module + ngôn ngữ (chỉ gọi lại khi khoá thay đổi).
  Future<void> refreshStatus({required String userId, required String module, required String lang, bool force = false}) async {
    final key = '$userId|$module|$lang';
    if (!force && key == _statusKey) return;
    if (_statusKey != null && !_statusKey!.startsWith('$userId|')) reset();
    _statusKey = key;
    try {
      status = (await api.get('/ai/status', query: {'module': module, 'lang': lang}) as Map).cast<String, dynamic>();
    } catch (_) {
      status = null;
    }
    notifyListeners();
  }

  void reset() {
    status = null;
    _statusKey = null;
    open = false;
    conversationId = null;
    messages.clear();
    lastMode = null;
    error = null;
  }

  void toggle([bool? value]) {
    open = value ?? !open;
    notifyListeners();
  }

  void newConversation() {
    conversationId = null;
    messages.clear();
    lastMode = null;
    error = null;
    notifyListeners();
  }

  Future<void> send(String text, {required String location, required String lang}) async {
    final msg = text.trim();
    if (msg.isEmpty || sending) return;
    final cx = copilotContextOf(location);
    messages.add(CopilotMessage({'id': 'local-${messages.length}', 'role': 'user', 'content': msg}));
    sending = true;
    error = null;
    notifyListeners();
    try {
      final r = (await api.post('/ai/chat', {
        'conversation_id': conversationId,
        'message': msg,
        'lang': lang,
        'context': {'module': cx.module, 'route': location, 'entity_type': cx.entityType, 'entity_id': cx.entityId},
      }) as Map).cast<String, dynamic>();
      conversationId = r['conversation_id'] as String?;
      lastMode = r['mode'] as String?;
      messages.add(CopilotMessage((r['message'] as Map).cast<String, dynamic>()));
    } catch (e) {
      error = e;
    } finally {
      sending = false;
      notifyListeners();
    }
  }

  Future<List<Map<String, dynamic>>> history() async {
    final r = await api.get('/ai/conversations') as Map;
    return (r['items'] as List).map((e) => (e as Map).cast<String, dynamic>()).toList();
  }

  Future<void> loadConversation(String id) async {
    final r = (await api.get('/ai/conversations/$id') as Map).cast<String, dynamic>();
    conversationId = id;
    messages
      ..clear()
      ..addAll((r['messages'] as List).map((e) {
        final m = CopilotMessage((e as Map).cast<String, dynamic>());
        m.feedback = (e['feedback'] as num?)?.toInt();
        return m;
      }));
    notifyListeners();
  }

  Future<void> deleteConversation(String id) async {
    await api.delete('/ai/conversations/$id');
    if (conversationId == id) newConversation();
  }

  Future<void> feedback(CopilotMessage m, int value) async {
    await api.post('/ai/messages/${m.id}/feedback', {'value': value});
    m.feedback = value;
    notifyListeners();
  }
}
