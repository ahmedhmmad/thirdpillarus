import 'dart:convert';
import 'dart:isolate';
import 'dart:math';

import 'package:crypto/crypto.dart' show sha256;
import 'package:cryptography/cryptography.dart';
import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

enum PinResult { accepted, wrong, locked, missing }

class SupervisorScope {
  const SupervisorScope(
    this.country,
    this.distribution,
    this.supervisor,
    this.device,
  );
  final String country;
  final String distribution;
  final String supervisor;
  final String device;

  String get key =>
      'field_pin_${sha256.convert(utf8.encode(jsonEncode([country, distribution, supervisor, device])))}';
}

Future<List<int>> _derive(String pin, List<int> salt) => Isolate.run(() async {
  final algorithm = Argon2id(
    parallelism: 1,
    memory: 19456,
    iterations: 2,
    hashLength: 32,
  );
  final result = await algorithm.deriveKey(
    secretKey: SecretKey(ascii.encode(pin)),
    nonce: salt,
  );
  return result.extractBytes();
});

/// All checks run in order, even across screens. Charge an attempt before
/// deriving so killing the process cannot cancel a failed attempt.
class SupervisorPins {
  static const _storage = FlutterSecureStorage(
    iOptions: IOSOptions(
      accessibility: KeychainAccessibility.first_unlock_this_device,
    ),
  );
  static final _valid = RegExp(r'^[0-9]{6}$');
  static Future<void> _tail = Future.value();

  /// Widget tests each run on their own clock, and a check waiting behind one of an earlier test would never start.
  @visibleForTesting
  static void newQueue() => _tail = Future.value();

  Future<T> _serial<T>(Future<T> Function() action) {
    final next = _tail.then((_) => action());
    _tail = next.then<void>((_) {}, onError: (Object _) {});
    return next;
  }

  /// Only after online authorization. Enrolling again replaces the record: the answer to the first time may have been
  /// lost, or the supervisor has a new PIN. Repeating the same PIN must never reset the lockout (false); only a new one does.
  Future<bool> enroll(SupervisorScope scope, String pin) => _serial(() async {
    if (!_valid.hasMatch(pin)) return false;
    final saved = await _storage.read(key: scope.key);
    final oldSalt = await _storage.read(key: '${scope.key}_salt');
    if (saved != null && oldSalt != null) {
      final record = jsonDecode(saved) as Map<String, dynamic>;
      final locked = record['attempts'] as int >= 5;
      if (locked &&
          Mac(await _derive(pin, base64.decode(oldSalt))) ==
              Mac(base64.decode(record['hash'] as String))) {
        return false;
      }
    }
    final random = Random.secure();
    final salt = List.generate(32, (_) => random.nextInt(256));
    final hash = await _derive(pin, salt);
    await _storage.write(key: '${scope.key}_salt', value: base64.encode(salt));
    await _storage.write(
      key: scope.key,
      value: jsonEncode({'hash': base64.encode(hash), 'attempts': 0}),
    );
    return true;
  });

  Future<PinResult> check(SupervisorScope scope, String pin) =>
      _serial(() async {
        final saved = await _storage.read(key: scope.key);
        if (saved == null) return PinResult.missing;
        final record = jsonDecode(saved) as Map<String, dynamic>;
        final attempts = record['attempts'] as int;
        if (attempts >= 5 || attempts < 0) return PinResult.locked;
        final salt = await _storage.read(key: '${scope.key}_salt');
        if (salt == null) return PinResult.locked;
        Future<void> charge(int n) => _storage.write(
          key: scope.key,
          value: jsonEncode({...record, 'attempts': n}),
        );
        await charge(attempts + 1);
        if (_valid.hasMatch(pin)) {
          final actual = await _derive(pin, base64.decode(salt));
          if (Mac(actual) == Mac(base64.decode(record['hash'] as String))) {
            await charge(0);
            return PinResult.accepted;
          }
        }
        return attempts == 4 ? PinResult.locked : PinResult.wrong;
      });
}
