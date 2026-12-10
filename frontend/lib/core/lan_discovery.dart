import 'dart:async';
import 'dart:convert';

import 'package:http/http.dart' as http;

import 'lan_discovery/udp_stub.dart' if (dart.library.io) 'lan_discovery/udp_io.dart' as udp;
import 'server_book.dart';

/// Nút "Tìm máy chủ": tự tìm máy chủ Procurement 360 trong cùng mạng LAN.
///
/// Bước 1 (nhanh, ~2 giây): gửi gói UDP broadcast [discoveryProbe] tới cổng [discoveryPort];
///   máy chủ trả lời riêng cho máy này một JSON nhỏ (tên, phiên bản, cổng). Không cần quyền multicast
///   vì trả lời là gói unicast.
/// Bước 2 (dự phòng, khi Wi-Fi chặn broadcast): quét lần lượt các IP cùng dải /24 ở cổng 8080, gọi /health.
/// Mọi máy tìm thấy đều được kiểm tra lại bằng [probeServer] trước khi hiện ra cho người dùng chọn.
/// Không gửi thông tin đăng nhập. Ứng dụng web không dùng được (trình duyệt không mở được UDP).
const discoveryProbe = 'VBP360_DISCOVER v1';
const discoveryPort = 47360;
const _apiPath = '/api/v1';

class DiscoveredServer {
  DiscoveredServer({required this.url, required this.name, this.version, this.viaBroadcast = false});
  final String url;
  final String name;
  final String? version;
  final bool viaBroadcast;

  String get hostPort {
    final u = Uri.parse(url);
    return u.hasPort ? '${u.host}:${u.port}' : u.host;
  }
}

/// Đọc gói trả lời của máy chủ; `from` là IP người gửi (không tin địa chỉ trong nội dung gói).
DiscoveredServer? parseDiscoveryReply(List<int> bytes, String from) {
  if (bytes.length > 1024) return null;
  try {
    final j = jsonDecode(utf8.decode(bytes));
    if (j is! Map || j['app'] != 'vbp360') return null;
    final port = j['port'];
    if (port is! int || port < 1 || port > 65535) return null;
    final api = j['apiPath'] == _apiPath ? _apiPath : null;
    if (api == null) return null;
    final url = normalizeServerUrl('http://$from:$port$api');
    if (url == null) return null;
    String clean(Object? v, int max) {
      final s = (v ?? '').toString().replaceAll(RegExp(r'[\x00-\x1f<>"]'), '').trim();
      return s.length > max ? s.substring(0, max) : s;
    }
    final name = clean(j['name'], 64);
    final version = clean(j['version'], 32);
    return DiscoveredServer(url: url, name: name.isEmpty ? from : name, version: version.isEmpty ? null : version, viaBroadcast: true);
  } catch (_) {
    return null;
  }
}

final _ipv4 = RegExp(r'^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$');

/// Địa chỉ broadcast của dải /24 (vd. 172.31.5.31 -> 172.31.5.255). Bỏ qua loopback / link-local.
String? subnetBroadcast(String ip) {
  final m = _ipv4.firstMatch(ip);
  if (m == null) return null;
  final a = int.parse(m[1]!), b = int.parse(m[2]!);
  if (a == 127 || (a == 169 && b == 254)) return null;
  return '${m[1]}.${m[2]}.${m[3]}.255';
}

/// Các IP khác trong cùng dải /24 (1..254, trừ chính máy này).
List<String> subnetHosts(String ip) {
  final m = _ipv4.firstMatch(ip);
  if (m == null) return const [];
  final self = int.parse(m[4]!);
  return [for (var i = 1; i <= 254; i++) if (i != self) '${m[1]}.${m[2]}.${m[3]}.$i'];
}

/// Mạng: lấy IPv4 của máy và gửi/nhận UDP. Thay được khi kiểm thử.
abstract class DiscoveryTransport {
  Future<List<String>> localIPv4();
  /// Gửi [payload] tới các địa chỉ broadcast, trả về các gói trả lời (bytes, IP người gửi) trong [wait].
  Future<List<({List<int> data, String from})>> broadcast(List<int> payload, List<String> targets, int port, Duration wait);
}

DiscoveryTransport defaultDiscoveryTransport() => udp.UdpDiscoveryTransport();

/// Đổi được trong kiểm thử (mạng giả lập).
DiscoveryTransport Function() discoveryTransportFactory = defaultDiscoveryTransport;

bool get lanDiscoverySupported => udp.supported;

/// Tìm máy chủ. [onFound] gọi ngay khi có máy mới (để giao diện hiện dần). Kết quả không trùng địa chỉ.
Future<List<DiscoveredServer>> discoverServers(
  http.Client client, {
  DiscoveryTransport? transport,
  Duration broadcastWait = const Duration(seconds: 2),
  bool sweepIfEmpty = true,
  int sweepPort = 8080,
  int sweepConcurrency = 48,
  Duration sweepTimeout = const Duration(milliseconds: 700),
  void Function(DiscoveredServer)? onFound,
  void Function(String phase)? onPhase,
}) async {
  final t = transport ?? discoveryTransportFactory();
  final found = <String, DiscoveredServer>{};
  final ips = await t.localIPv4();
  void add(DiscoveredServer s) {
    if (found.containsKey(s.url)) return;
    found[s.url] = s;
    onFound?.call(s);
  }

  onPhase?.call('broadcast');
  final targets = <String>{'255.255.255.255', for (final ip in ips) ?subnetBroadcast(ip)}.toList();
  final replies = await t.broadcast(utf8.encode(discoveryProbe), targets, discoveryPort, broadcastWait);
  final candidates = <String, DiscoveredServer>{};
  for (final r in replies) {
    final s = parseDiscoveryReply(r.data, r.from);
    if (s != null) candidates[s.url] = s;
  }
  // Chỉ hiện máy trả lời đúng /health (gói UDP có thể bị giả mạo; HTTP mới là thứ ứng dụng dùng).
  await Future.wait(candidates.values.map((s) async {
    final p = await probeServer(client, s.url, timeout: const Duration(seconds: 3));
    if (p.ok) add(DiscoveredServer(url: s.url, name: s.name, version: p.version ?? s.version, viaBroadcast: true));
  }));

  if (found.isEmpty && sweepIfEmpty) {
    onPhase?.call('sweep');
    final hosts = <String>{for (final ip in ips) if (subnetBroadcast(ip) != null) ...subnetHosts(ip)}.toList();
    var next = 0;
    Future<void> worker() async {
      while (next < hosts.length) {
        final h = hosts[next++];
        final url = 'http://$h:$sweepPort$_apiPath';
        final p = await _quickHealth(client, url, sweepTimeout);
        if (p != null) add(DiscoveredServer(url: normalizeServerUrl(url) ?? url, name: h, version: p));
      }
    }
    await Future.wait(List.generate(sweepConcurrency, (_) => worker()));
  }
  onPhase?.call('done');
  final list = found.values.toList()..sort((a, b) => a.url.compareTo(b.url));
  return list;
}

/// GET /health với thời gian chờ ngắn; trả về phiên bản (hoặc '') nếu đúng máy chủ Procurement 360, null nếu không.
Future<String?> _quickHealth(http.Client client, String apiUrl, Duration timeout) async {
  final root = apiUrl.substring(0, apiUrl.length - _apiPath.length);
  try {
    final r = await client.get(Uri.parse('$root/health')).timeout(timeout);
    if (r.statusCode != 200) return null;
    final j = jsonDecode(utf8.decode(r.bodyBytes));
    if (j is Map && j['status'] == 'ok') return (j['version'] ?? '').toString();
  } catch (_) {}
  return null;
}
