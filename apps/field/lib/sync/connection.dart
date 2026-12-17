import 'package:flutter/foundation.dart';

/// Whether the server was reachable the last time the app asked it (a pull, a scan, a list load). Null until the
/// first answer. The mode banner shows it on every field screen.
class ConnectionMode extends ChangeNotifier {
  bool? _online;
  bool? get online => _online;

  void report(bool online) {
    if (_online == online) return;
    _online = online;
    notifyListeners();
  }
}
