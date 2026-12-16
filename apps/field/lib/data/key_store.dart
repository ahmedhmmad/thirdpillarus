import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// The stored database key is not what this app wrote. It is left exactly as it is: replacing it would orphan the
/// encrypted database that holds the queue of handovers.
class KeyStoreCorrupt implements Exception {
  const KeyStoreCorrupt(this.length);
  final int length;

  @override
  String toString() =>
      'KeyStoreCorrupt: the saved database key is not 64 hex characters (it has $length), so it was not replaced. '
      'A new key would make the saved handovers unreadable. Do not clear the app data; tell a Country Manager or System Admin.';
}

/// Holds the database key: 32 random bytes made once and kept only in the Android Keystore-backed secure storage.
/// It is never written to a file, a log or the database folder.
class KeyStore {
  KeyStore({FlutterSecureStorage? storage})
    : _storage = storage ?? const FlutterSecureStorage();

  static const _name = 'bms_field_database_key';
  static final _hex64 = RegExp(r'^[0-9a-fA-F]{64}$');
  final FlutterSecureStorage _storage;
  Future<String>? _pending;

  /// The key as 64 hex characters (used as a raw SQLCipher key). Made on first use, and only when none is stored: a
  /// stored value of any other shape throws [KeyStoreCorrupt]. Concurrent first calls share one attempt.
  Future<String> databaseKey() {
    final attempt = _pending ??= _load();
    // A failed attempt is not remembered, so a later call can try again (the stored value is never touched on failure).
    attempt.then<void>(
      (_) {},
      onError: (_) {
        if (identical(_pending, attempt)) _pending = null;
      },
    );
    return attempt;
  }

  /// Replaces the key with a new one. [rekey] re-encrypts the open database under it first (nothing is stored until that
  /// worked, so a failure leaves the old key and a readable database); then the new key is kept and the old one is gone,
  /// which is what a wipe wants: whatever was ever written under it cannot be read again.
  Future<void> rotate(Future<void> Function(String newKey)? rekey) async {
    final key = _generate();
    await rekey?.call(key);
    await _storage.write(key: _name, value: key);
    _pending = Future.value(key);
  }

  static String _generate() {
    final random = Random.secure();
    return List.generate(
      32,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
  }

  Future<String> _load() async {
    final existing = await _storage.read(key: _name);
    if (existing != null) {
      if (!_hex64.hasMatch(existing)) throw KeyStoreCorrupt(existing.length);
      return existing;
    }
    final key = _generate();
    await _storage.write(key: _name, value: key);
    return key;
  }

  /// Forgets the key. The database it opened can no longer be read, which is what a wipe wants.
  Future<void> reset() async {
    _pending = null;
    await _storage.delete(key: _name);
  }
}
