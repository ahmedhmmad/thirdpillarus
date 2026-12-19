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
  final _pending = <String, Future<HubIdentity>>{};

  Future<HubIdentity> prepare(String distributionId) =>
      _pending[distributionId] ??= _load(distributionId).whenComplete(() {
        _pending.remove(distributionId);
      });

  Future<HubIdentity> _load(String distributionId) async {
    if (!Platform.isAndroid) throw UnsupportedError('Android hub required');
    final key = 'field_hub_$distributionId';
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
}
