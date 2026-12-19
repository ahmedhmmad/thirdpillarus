import 'dart:async';

typedef CloseHub = Future<void> Function();

/// One timer and at most one listener per signed-in country. A bind may
/// complete after sign-out, so its result belongs to one generation only.
class HubSession {
  HubSession({required this.pull});
  final void Function(String) pull;
  String? _country;
  String? get country => _country;
  Timer? _timer;
  late Duration _normal;
  CloseHub? _close;
  String? _distribution;
  String? get distribution => _distribution;
  int _generation = 0;
  bool _binding = false;

  void start(String country, Duration interval) {
    if (_country != country) unawaited(stop());
    _country = country;
    _normal = interval;
    _schedule();
  }

  void _schedule() {
    _timer?.cancel();
    final current = _country;
    if (current == null) return;
    final interval = _close == null ? _normal : const Duration(seconds: 30);
    _timer = Timer.periodic(interval, (_) => pull(current));
    pull(current);
  }

  Future<bool> host(
    String country,
    Future<CloseHub?> Function() bind, {
    String? distribution,
  }) async {
    if (country != _country || _binding || _close != null) return false;
    final generation = _generation;
    _binding = true;
    try {
      final close = await bind();
      if (close == null) return false;
      if (_generation != generation) {
        await close();
        return false;
      }
      _close = close;
      _distribution = distribution;
      _schedule();
      return true;
    } finally {
      if (_generation == generation) _binding = false;
    }
  }

  Future<void> stopHosting() async {
    _generation++;
    _binding = false;
    final close = _close;
    _close = null;
    _distribution = null;
    if (close != null) {
      _schedule();
      await close();
    }
  }

  Future<void> stop() {
    _country = null;
    _timer?.cancel();
    _timer = null;
    return stopHosting();
  }
}
