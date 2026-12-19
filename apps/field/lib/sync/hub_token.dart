import 'dart:convert';
import 'dart:typed_data';

import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;

/// Check the staff credential against the requested handover, not just its signature.
bool verifyHubToken(
  String token, {
  required String publicKey,
  required String countryId,
  required String distributionId,
  required String userId,
  required String deviceId,
  required String packageId,
  required DateTime now,
}) {
  if (token.length > 512) return false;
  final parts = token.split('.');
  if (parts.length != 9 ||
      parts[0] != 'field-hub-v1' ||
      parts[1] != countryId ||
      parts[2] != distributionId ||
      parts[3] != userId ||
      parts[4] != deviceId ||
      parts[5] != packageId) {
    return false;
  }
  final issued = int.tryParse(parts[6]);
  final expires = int.tryParse(parts[7]);
  final time = now.millisecondsSinceEpoch;
  if (issued == null ||
      expires == null ||
      issued > time ||
      time >= expires ||
      expires - issued > const Duration(hours: 72).inMilliseconds) {
    return false;
  }
  try {
    final key = base64.decode(publicKey);
    final signature = base64.decode(parts.last);
    if (key.length != 32 ||
        signature.length != 64 ||
        base64.encode(signature) != parts.last) {
      return false;
    }
    return ed.verify(
      ed.PublicKey(key),
      Uint8List.fromList(utf8.encode(parts.take(8).join('.'))),
      signature,
    );
  } on FormatException {
    return false;
  }
}
