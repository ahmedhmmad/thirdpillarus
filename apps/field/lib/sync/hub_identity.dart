import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// A certificate and its PIN must always come from the same bytes.
class HubIdentity {
  HubIdentity._(this.context, this.fingerprint);
  final SecurityContext context;
  final String fingerprint;

  factory HubIdentity.fromPem(String certificate, String key) {
    final der = base64.decode(
      const LineSplitter()
          .convert(certificate)
          .where((line) => !line.startsWith('-----'))
          .join(),
    );
    final context = SecurityContext(withTrustedRoots: false)
      ..useCertificateChainBytes(utf8.encode(certificate))
      ..usePrivateKeyBytes(utf8.encode(key));
    return HubIdentity._(context, sha256.convert(der).toString());
  }
}

/// Never replace a registered identity on an unreadable or interrupted write.
/// Only the public fingerprint is included in a package request.
class HubIdentities {
  HubIdentities({FlutterSecureStorage? storage})
    : _storage = storage ?? const FlutterSecureStorage();
  final FlutterSecureStorage _storage;
  static const _channel = MethodChannel('us.thirdpillar.field/hub');
  static const _prefix = 'field_hub_';
  final _pending = <String, Future<HubIdentity>>{};

  Future<HubIdentity> prepare(String distributionId) =>
      _pending[distributionId] ??= _load(distributionId).whenComplete(() {
        _pending.remove(distributionId);
      });

  Future<HubIdentity> _load(String distributionId) async {
    if (!Platform.isAndroid) throw UnsupportedError('Android hub required');
    final key = '$_prefix$distributionId';
    final stored = await _storage.read(key: key);
    final pair = stored == null
        ? await _channel.invokeMapMethod<String, String>('generate')
        : (jsonDecode(stored) as Map).cast<String, String>();
    if (pair == null) throw StateError('Missing hub identity');
    final identity = HubIdentity.fromPem(
      pair['certificate']!,
      pair['privateKey']!,
    );
    if (stored == null) await _storage.write(key: key, value: jsonEncode(pair));
    return identity;
  }

  /// Whether this phone holds the key of the certificate with [fingerprint] for [distributionId]. Makes none.
  Future<bool> holds(String distributionId, String fingerprint) async {
    final stored = await _storage.read(key: '$_prefix$distributionId');
    if (stored == null) return false;
    try {
      final pair = (jsonDecode(stored) as Map).cast<String, String>();
      return HubIdentity.fromPem(
            pair['certificate']!,
            pair['privateKey']!,
          ).fingerprint ==
          fingerprint;
    } on Object {
      return false; // unreadable: it can host nothing
    }
  }

  /// Deletes every hub key (sign-out, a wipe): this phone cannot come back as a hub it no longer has the records of.
  Future<void> deleteAll() async {
    for (final key in (await _storage.readAll()).keys.toList()) {
      if (key.startsWith(_prefix)) await _storage.delete(key: key);
    }
  }
}
