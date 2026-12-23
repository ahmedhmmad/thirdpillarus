import 'package:flutter/foundation.dart';

/// How the phone works now (spec §6): with the server, with the distribution's hub, or alone.
enum FieldMode { online, localNetwork, offline }

/// Whether the server was reachable the last time the app asked it (a pull, a scan, a list load), and the hub. Null until
/// the first answer. The mode banner shows it on every field screen.
class ConnectionMode extends ChangeNotifier {
  bool? _online;
  bool? get online => _online;
  bool _hub = false;

  /// Unknown (nothing asked yet) reads as offline: the phone then works from its own list.
  FieldMode get mode => _online == true
      ? FieldMode.online
      : _hub
      ? FieldMode.localNetwork
      : FieldMode.offline;

  bool _held = false;

  /// While held the server counts as out of reach whatever it answers: it takes nothing until someone signs in again.
  void hold(bool held) {
    _held = held;
    if (held) report(false);
  }

  void report(bool online) {
    if (_held) online = false;
    if (_online == online) return;
    _online = online;
    notifyListeners();
  }

  /// The hub answered this phone (or this phone is the hub), or it did not.
  void reportHub(bool reachable) {
    if (_hub == reachable) return;
    _hub = reachable;
    notifyListeners();
  }
}
