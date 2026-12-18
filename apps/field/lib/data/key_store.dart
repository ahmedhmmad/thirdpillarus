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

/// Holds the database key: 32 random bytes made once and kept only in platform secure storage (Android Keystore or iOS Keychain).
/// It is never written to a file, a log or the database folder.
class KeyStore {
  KeyStore({FlutterSecureStorage? storage})
    : _storage =
          storage ??
          const FlutterSecureStorage(
            iOptions: IOSOptions(
              accessibility: KeychainAccessibility.first_unlock_this_device,
            ),
          );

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

  static const _pendingName = 'bms_field_database_key_pending';

  /// Replaces the key with a new one, crash-safe. The new key is stored as pending first, then [rekey] re-encrypts the
  /// open database under it, then it becomes the key and the pending copy goes. A kill at any point leaves a database that
  /// [openRecovering] can still open (with the old key before the rekey, with the pending one after it). A failed rekey
  /// drops the pending key and leaves the old key. The old key is gone at the end, which is what a wipe wants.
  Future<void> rotate(Future<void> Function(String newKey)? rekey) async {
    final key = _generate();
    await _storage.write(key: _pendingName, value: key);
    try {
      await rekey?.call(key);
    } on Object {
      await _storage.delete(key: _pendingName);
      rethrow;
    }
    await _storage.write(key: _name, value: key);
    await _storage.delete(key: _pendingName);
    _pending = Future.value(key);
  }

  /// Runs [open] with the key. If that fails and an unfinished [rotate] left a pending key, opens with that one instead and
  /// promotes it to the key (the app was killed between the rekey and the key being stored). A pending key that turned
  /// out not to be needed (killed before the rekey) is dropped.
  Future<T> openRecovering<T>(Future<T> Function(String key) open) async {
    final key = await databaseKey();
    final pending = await _storage.read(key: _pendingName);
    try {
      final opened = await open(key);
      if (pending != null) await _storage.delete(key: _pendingName);
      return opened;
    } on Object {
      if (pending == null || !_hex64.hasMatch(pending)) rethrow;
      final opened = await open(pending);
      await _storage.write(key: _name, value: pending);
      await _storage.delete(key: _pendingName);
      _pending = Future.value(pending);
      return opened;
    }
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
