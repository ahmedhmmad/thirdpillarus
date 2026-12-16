import 'dart:convert';
import 'dart:io';

import 'package:bms_field/sync/manifest_verifier.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  // The vector the API test writes (packages/shared/src/field-signing-vectors.json): both sides must agree on it.
  final vectors = jsonDecode(
    File('../../packages/shared/src/field-signing-vectors.json')
        .readAsStringSync(),
  ) as Map<String, dynamic>;
  final key = vectors['publicKeyBase64'] as String;
  final manifest = PackageManifest.tryParse(vectors['manifest'])!;

  test('the bytes built here are the bytes the server signed', () {
    expect(
      utf8.decode(ManifestVerifier.signedBytes(manifest)),
      vectors['signedBytes'],
    );
  });

  test('the signing vector verifies', () {
    expect(ManifestVerifier.verify(manifest, key), isTrue);
  });

  test('a changed field no longer verifies', () {
    final j = Map<String, Object?>.from(manifest.toJson());
    j['chunkCount'] = 3;
    expect(ManifestVerifier.verify(PackageManifest.tryParse(j)!, key), isFalse);
    final h = Map<String, Object?>.from(manifest.toJson());
    h['chunkSha256'] = ['a' * 64, 'c' * 64];
    expect(ManifestVerifier.verify(PackageManifest.tryParse(h)!, key), isFalse);
  });

  test('another key, a damaged signature or a malformed key does not verify and does not throw', () {
    expect(
      ManifestVerifier.verify(manifest, base64.encode(List.filled(32, 9))),
      isFalse,
    );
    final j = Map<String, Object?>.from(manifest.toJson());
    j['signature'] = 'AAAA';
    expect(ManifestVerifier.verify(PackageManifest.tryParse(j)!, key), isFalse);
    j['signature'] = '!!!not base64';
    expect(ManifestVerifier.verify(PackageManifest.tryParse(j)!, key), isFalse);
    expect(ManifestVerifier.verify(manifest, ''), isFalse);
    expect(ManifestVerifier.verify(manifest, 'not base64 %%%'), isFalse);
  });

  test('JSON that is not a manifest does not parse', () {
    expect(PackageManifest.tryParse(null), isNull);
    expect(PackageManifest.tryParse({'packageId': 1}), isNull);
  });
}
