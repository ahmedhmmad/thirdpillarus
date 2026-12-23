import 'dart:io';

typedef HubNetwork = ({String name, InternetAddress address});

/// The IPv4 addresses of this phone with the name of the interface each is on.
Future<List<HubNetwork>> phoneNetworks() async => [
  for (final i in await NetworkInterface.list(type: InternetAddressType.IPv4))
    for (final a in i.addresses) (name: i.name, address: a),
];

/// The addresses the hub may listen on, the best first: private ones of this phone's hotspot, then of its Wi-Fi, never of
/// the mobile network or a VPN. Phone makers name the hotspot differently (`ap0`, `swlan0`, `wlan1`); `wlan0` is the Wi-Fi
/// the phone joined, or on some phones the hotspot itself.
List<InternetAddress> wifiAddresses(List<HubNetwork> networks) {
  final wifi = [
    for (final n in networks)
      if (_wifi.hasMatch(n.name) && _private(n.address)) n,
  ]..sort((a, b) => _rank(a.name).compareTo(_rank(b.name)));
  return [for (final n in wifi) n.address];
}

/// [wifiAddresses] of this phone now; empty when neither the hotspot nor Wi-Fi is on.
Future<List<InternetAddress>> phoneWifiAddresses() async =>
    wifiAddresses(await phoneNetworks());

final _wifi = RegExp(r'^(ap|swlan|softap|wlan|wifi|ra)');

int _rank(String name) => name == 'wlan0' ? 1 : 0;

bool _private(InternetAddress a) {
  final b = a.rawAddress;
  return b.length == 4 &&
      (b[0] == 10 ||
          b[0] == 172 && b[1] >= 16 && b[1] <= 31 ||
          b[0] == 192 && b[1] == 168);
}
