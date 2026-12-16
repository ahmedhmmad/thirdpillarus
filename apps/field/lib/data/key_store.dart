import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Holds the database key: 32 random bytes made once and kept only in the Android Keystore-backed secure storage.
/// It is never written to a file, a log or the database folder.
class KeyStore {
  KeyStore({FlutterSecureStorage? storage})
    : _storage = storage ?? const FlutterSecureStorage();

  static const _name = 'bms_field_database_key';
  final FlutterSecureStorage _storage;

  /// The key as 64 hex characters (used as a raw SQLCipher key). Made on first use.
  Future<String> databaseKey() async {
    final existing = await _storage.read(key: _name);
    if (existing != null && existing.length == 64) return existing;
    final random = Random.secure();
    final key = List.generate(
      32,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
    await _storage.write(key: _name, value: key);
    return key;
  }

  /// Forgets the key. The database it opened can no longer be read, which is what a wipe wants.
  Future<void> reset() => _storage.delete(key: _name);
}
