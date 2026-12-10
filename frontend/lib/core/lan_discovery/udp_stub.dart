import '../lan_discovery.dart';

/// Web: trình duyệt không mở được UDP, nên không tự tìm máy chủ được.
const supported = false;

class UdpDiscoveryTransport implements DiscoveryTransport {
  @override
  Future<List<String>> localIPv4() async => const [];

  @override
  Future<List<({List<int> data, String from})>> broadcast(List<int> payload, List<String> targets, int port, Duration wait) async => const [];
}
