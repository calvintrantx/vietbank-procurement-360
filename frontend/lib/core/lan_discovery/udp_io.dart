import 'dart:async';
import 'dart:io';

import '../lan_discovery.dart';

/// Windows / Android / iOS: UDP broadcast bằng dart:io.
const supported = true;

class UdpDiscoveryTransport implements DiscoveryTransport {
  @override
  Future<List<String>> localIPv4() async {
    try {
      final ifs = await NetworkInterface.list(type: InternetAddressType.IPv4, includeLoopback: false);
      return [for (final i in ifs) for (final a in i.addresses) a.address];
    } catch (_) {
      return const [];
    }
  }

  @override
  Future<List<({List<int> data, String from})>> broadcast(List<int> payload, List<String> targets, int port, Duration wait) async {
    final out = <({List<int> data, String from})>[];
    RawDatagramSocket? sock;
    try {
      sock = await RawDatagramSocket.bind(InternetAddress.anyIPv4, 0);
      sock.broadcastEnabled = true;
      final s = sock;
      final sub = s.listen((ev) {
        if (ev != RawSocketEvent.read) return;
        Datagram? d;
        while ((d = s.receive()) != null) {
          out.add((data: d!.data, from: d.address.address));
        }
      });
      // Gửi 2 lần cách nhau 300 ms phòng mất gói trên Wi-Fi.
      for (var round = 0; round < 2; round++) {
        for (final t in targets) {
          try {
            s.send(payload, InternetAddress(t), port);
          } catch (_) {/* một địa chỉ lỗi không chặn địa chỉ khác */}
        }
        await Future<void>.delayed(const Duration(milliseconds: 300));
      }
      await Future<void>.delayed(wait);
      await sub.cancel();
    } catch (_) {
      // Không mở được UDP: để bước quét dải IP xử lý.
    } finally {
      sock?.close();
    }
    return out;
  }
}
