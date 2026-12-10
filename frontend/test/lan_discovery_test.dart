import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:material_ui/material_ui.dart';
import 'package:vietbank_procurement_360/core/api_client.dart';
import 'package:vietbank_procurement_360/core/app_state.dart';
import 'package:vietbank_procurement_360/core/lan_discovery.dart';
import 'package:vietbank_procurement_360/core/server_book.dart';
import 'package:vietbank_procurement_360/main.dart';

const floor10 = 'http://172.31.5.31:8080/api/v1';

/// Mạng giả lập: các máy trong [up] trả lời /health.
MockClient network(Set<String> up, {List<String>? calls}) => MockClient((req) async {
      calls?.add('${req.url.host}:${req.url.port}${req.url.path}');
      if (!up.contains('${req.url.host}:${req.url.port}')) throw http.ClientException('Connection refused');
      if (req.url.path == '/health') return http.Response(jsonEncode({'status': 'ok', 'version': '0.2.3'}), 200);
      if (req.url.path == '/api/v1/auth/login-options') return http.Response(jsonEncode({'rememberPasswordAllowed': true}), 200);
      if (req.url.path == '/api/v1/auth/sso/config') return http.Response(jsonEncode({'enabled': false}), 200);
      return http.Response('{}', 404);
    });

/// UDP giả lập: trả các gói [replies] khi được hỏi đúng gói dò.
class FakeTransport implements DiscoveryTransport {
  FakeTransport(this.ips, this.replies);
  final List<String> ips;
  final List<({List<int> data, String from})> replies;
  List<String>? sentTo;
  String? sentPayload;
  int? sentPort;

  @override
  Future<List<String>> localIPv4() async => ips;

  @override
  Future<List<({List<int> data, String from})>> broadcast(List<int> payload, List<String> targets, int port, Duration wait) async {
    sentTo = targets;
    sentPayload = utf8.decode(payload);
    sentPort = port;
    return replies;
  }
}

({List<int> data, String from}) reply(String from, Map<String, Object?> j) => (data: utf8.encode(jsonEncode(j)), from: from);
final okReply = {'app': 'vbp360', 'name': 'VB Floor 10', 'version': '0.2.3', 'port': 8080, 'apiPath': '/api/v1'};

class MemPrefs {
  String? data;
  Future<String?> read() async => data;
  Future<void> write(String j) async => data = j;
}

void main() {
  group('parseDiscoveryReply', () {
    test('đọc tên, phiên bản; địa chỉ lấy từ IP người gửi', () {
      final s = parseDiscoveryReply(utf8.encode(jsonEncode(okReply)), '172.31.5.31')!;
      expect(s.url, floor10);
      expect(s.name, 'VB Floor 10');
      expect(s.version, '0.2.3');
    });

    test('từ chối gói lạ, cổng sai, đường dẫn API lạ, gói quá lớn', () {
      for (final bad in <Object>[
        {'app': 'khac', 'port': 8080, 'apiPath': '/api/v1'},
        {...okReply, 'port': 0},
        {...okReply, 'port': '8080'},
        {...okReply, 'apiPath': '/evil'},
      ]) {
        expect(parseDiscoveryReply(utf8.encode(jsonEncode(bad)), '172.31.5.31'), isNull, reason: '$bad');
      }
      expect(parseDiscoveryReply(utf8.encode('not json'), '1.2.3.4'), isNull);
      expect(parseDiscoveryReply(List.filled(2000, 32), '1.2.3.4'), isNull);
      expect(parseDiscoveryReply(utf8.encode(jsonEncode(okReply)), 'evil host'), isNull);
    });

    test('tên có ký tự lạ bị lọc', () {
      final s = parseDiscoveryReply(utf8.encode(jsonEncode({...okReply, 'name': '<b>"Máy"</b>'})), '10.0.0.2')!;
      expect(s.name, 'bMáy/b');
    });
  });

  group('dải mạng', () {
    test('broadcast /24, bỏ loopback và link-local', () {
      expect(subnetBroadcast('172.31.5.31'), '172.31.5.255');
      expect(subnetBroadcast('127.0.0.1'), isNull);
      expect(subnetBroadcast('169.254.3.4'), isNull);
      expect(subnetBroadcast('abc'), isNull);
    });

    test('danh sách IP cùng dải, trừ chính máy này', () {
      final h = subnetHosts('10.1.2.3');
      expect(h, hasLength(253));
      expect(h, isNot(contains('10.1.2.3')));
      expect(h.first, '10.1.2.1');
      expect(h.last, '10.1.2.254');
    });
  });

  group('discoverServers', () {
    test('gửi gói dò tới broadcast của mạng; chỉ giữ máy trả lời đúng /health', () async {
      final t = FakeTransport(['172.31.5.40'], [
        reply('172.31.5.31', okReply),
        reply('172.31.5.99', okReply), // gói giả: máy này không có /health
        reply('172.31.5.31', okReply), // trùng
      ]);
      final found = await discoverServers(network({'172.31.5.31:8080'}), transport: t, sweepIfEmpty: false);
      expect(t.sentPayload, discoveryProbe);
      expect(t.sentPort, discoveryPort);
      expect(t.sentTo, containsAll(['255.255.255.255', '172.31.5.255']));
      expect(found.map((s) => s.url), [floor10]);
      expect(found.single.name, 'VB Floor 10');
      expect(found.single.viaBroadcast, isTrue);
    });

    test('Wi-Fi chặn broadcast: dò từng IP cùng dải ở cổng 8080', () async {
      final calls = <String>[];
      final t = FakeTransport(['172.31.5.40'], const []);
      final phases = <String>[];
      final found = await discoverServers(network({'172.31.5.31:8080'}, calls: calls), transport: t, onPhase: phases.add);
      expect(found.map((s) => s.url), [floor10]);
      expect(found.single.viaBroadcast, isFalse);
      expect(phases, ['broadcast', 'sweep', 'done']);
      expect(calls.where((c) => c.endsWith('/health')), hasLength(253));
    });

    test('không có mạng: trả danh sách rỗng, không lỗi', () async {
      final found = await discoverServers(network({}), transport: FakeTransport(const [], const []));
      expect(found, isEmpty);
    });
  });

  group('Màn hình đăng nhập: nút Tìm máy chủ', () {
    tearDown(() => discoveryTransportFactory = defaultDiscoveryTransport);

    testWidgets('tìm thấy máy chủ VB Floor 10, bấm Dùng: lưu vào danh sách và chọn', (tester) async {
      discoveryTransportFactory = () => FakeTransport(['172.31.5.40'], [reply('172.31.5.31', okReply)]);
      final p = MemPrefs();
      final b = ServerBook(builtInUrl: 'http://172.31.5.40:8080/api/v1', read: p.read, write: p.write);
      final s = AppState(ApiClient(client: network({'172.31.5.40:8080', '172.31.5.31:8080'}), baseUrl: b.activeUrl), servers: b);
      await tester.pumpWidget(VbpApp(state: s, splashDuration: Duration.zero));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('server-discover')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('discover-dialog')), findsOneWidget);
      expect(find.text('VB Floor 10'), findsOneWidget);
      expect(find.textContaining('172.31.5.31:8080'), findsOneWidget);
      await tester.tap(find.byKey(const Key('discover-use-$floor10')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('discover-dialog')), findsNothing);
      expect(s.servers.activeUrl, floor10);
      expect(s.api.baseUrl, floor10);
      expect(s.servers.find(floor10)!.label, 'VB Floor 10');
      expect(find.text('Máy chủ: VB Floor 10'), findsOneWidget);
    });

    testWidgets('không tìm thấy: báo rõ, gợi ý nhờ IT hoặc nhập địa chỉ', (tester) async {
      discoveryTransportFactory = () => FakeTransport(const [], const []);
      final b = ServerBook(builtInUrl: 'http://172.31.5.40:8080/api/v1', read: () async => null, write: (_) async {});
      final s = AppState(ApiClient(client: network({'172.31.5.40:8080'}), baseUrl: b.activeUrl), servers: b);
      await tester.pumpWidget(VbpApp(state: s, splashDuration: Duration.zero));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('server-change')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('server-manager-discover')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('discover-none')), findsOneWidget);
      expect(s.servers.entries, hasLength(1));
    });
  });
}
