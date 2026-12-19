import 'dart:convert';
import 'dart:typed_data';

import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;

/// The signed manifest of an offline package (`POST /api/field/distributions/:id/package`).
class PackageManifest {
  const PackageManifest({
    this.hubToken,
    required this.packageId,
    required this.distributionId,
    required this.generatedAt,
    required this.chunkCount,
    required this.chunkSha256,
    required this.publicKeyId,
    required this.signature,
  });

  /// Null when the JSON is not shaped like a manifest (a wrong type, a missing field): it cannot be verified either.
  static PackageManifest? tryParse(Object? json) {
    if (json is! Map) return null;
    final hashes = json['chunkSha256'];
    if (json['packageId'] is! String ||
        json['distributionId'] is! String ||
        json['generatedAt'] is! String ||
        json['chunkCount'] is! int ||
        hashes is! List ||
        hashes.any((h) => h is! String) ||
        json['publicKeyId'] is! String ||
        json['signature'] is! String) {
      return null;
    }
    return PackageManifest(
      hubToken: json['hubToken'] is String ? json['hubToken'] as String : null,
      packageId: json['packageId'] as String,
      distributionId: json['distributionId'] as String,
      generatedAt: json['generatedAt'] as String,
      chunkCount: json['chunkCount'] as int,
      chunkSha256: hashes.cast<String>(),
      publicKeyId: json['publicKeyId'] as String,
      signature: json['signature'] as String,
    );
  }

  final String packageId;
  final String distributionId;
  final String generatedAt;
  final int chunkCount;
  final List<String> chunkSha256;
  final String publicKeyId;
  final String signature;
  // Independently signed. Never include in the original manifest signature.
  final String? hubToken;

  Map<String, Object?> toJson() => {
    if (hubToken != null) 'hubToken': hubToken,
    'packageId': packageId,
    'distributionId': distributionId,
    'generatedAt': generatedAt,
    'chunkCount': chunkCount,
    'chunkSha256': chunkSha256,
    'publicKeyId': publicKeyId,
    'signature': signature,
  };
}

class ManifestVerifier {
  const ManifestVerifier._();

  /// The bytes the server signed (apps/api/src/modules/field/signing.ts `manifestBytes`): the UTF-8 of a JSON object with
  /// the keys packageId, distributionId, generatedAt, chunkCount, chunkSha256, publicKeyId in this order, no spaces,
  /// without the signature.
  static Uint8List signedBytes(PackageManifest m) => Uint8List.fromList(
    utf8.encode(
      jsonEncode({
        'packageId': m.packageId,
        'distributionId': m.distributionId,
        'generatedAt': m.generatedAt,
        'chunkCount': m.chunkCount,
        'chunkSha256': m.chunkSha256,
        'publicKeyId': m.publicKeyId,
      }),
    ),
  );

  /// True only when [PackageManifest.signature] is a valid Ed25519 signature of [signedBytes] under the base64 raw
  /// 32-byte [publicKeyBase64]. A key or signature of the wrong shape is simply not verified (false), never thrown.
  static bool verify(PackageManifest manifest, String publicKeyBase64) {
    try {
      final key = base64.decode(publicKeyBase64);
      final signature = base64.decode(manifest.signature);
      if (key.length != 32 || signature.length != 64) return false;
      return ed.verify(
        ed.PublicKey(Uint8List.fromList(key)),
        signedBytes(manifest),
        Uint8List.fromList(signature),
      );
    } on FormatException {
      return false;
    }
  }
}
