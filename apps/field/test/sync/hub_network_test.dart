import 'dart:io';

import 'package:bms_field/sync/hub_network.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  HubNetwork net(String name, String address) =>
      (name: name, address: InternetAddress(address));

  test('the hub listens on the hotspot or Wi-Fi only', () {
    String? pick(List<HubNetwork> networks) =>
        wifiAddresses(networks).firstOrNull?.address;

    expect(pick([]), isNull);
    expect(
      pick([
        net('lo', '127.0.0.1'),
        net('rmnet_data0', '10.20.30.40'), // mobile data
        net('tun0', '10.8.0.2'), // a VPN
        net('wlan0', '169.254.1.2'), // no address given yet
        net('wlan0', '8.8.8.8'),
        net('wlan0', '172.32.0.1'),
      ]),
      isNull,
    );
    expect(pick([net('wlan0', '192.168.1.7')]), '192.168.1.7');
    expect(pick([net('wlan0', '172.16.0.7')]), '172.16.0.7');
    for (final hotspot in ['ap0', 'swlan0', 'wlan1', 'softap0']) {
      expect(
        pick([net('wlan0', '192.168.1.7'), net(hotspot, '192.168.43.1')]),
        '192.168.43.1',
        reason: 'the hotspot comes before a joined Wi-Fi: $hotspot',
      );
    }
  });
}
