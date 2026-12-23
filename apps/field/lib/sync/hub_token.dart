import 'dart:convert';
import 'dart:typed_data';

import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;

/// Two phones never show exactly the same time: a credential is taken this long before it starts and after it ends.
const hubClockTolerance = Duration(minutes: 5);

enum HubCredential {
  valid,

  /// Its time is over (the end of the distribution, or 72 hours after the download).
  expired,

  /// It starts in the future: the clock of the phone that checks it is behind.
  clockWrong,

  /// Not signed by the server for this person, phone, list and distribution.
  invalid,
}

/// Check the staff credential against the requested handover, not just its signature.
HubCredential checkHubToken(
  String token, {
  required String publicKey,
  required String countryId,
  required String distributionId,
  required String userId,
  required String deviceId,
  required String packageId,
  required DateTime now,
}) {
  if (token.length > 512) return HubCredential.invalid;
  final parts = token.split('.');
  if (parts.length != 9 ||
      parts[0] != 'field-hub-v1' ||
      parts[1] != countryId ||
      parts[2] != distributionId ||
      parts[3] != userId ||
      parts[4] != deviceId ||
      parts[5] != packageId) {
    return HubCredential.invalid;
  }
  final issued = int.tryParse(parts[6]);
  final expires = int.tryParse(parts[7]);
  if (issued == null ||
      expires == null ||
      expires - issued > const Duration(hours: 72).inMilliseconds) {
    return HubCredential.invalid;
  }
  try {
    final key = base64.decode(publicKey);
    final signature = base64.decode(parts.last);
    if (key.length != 32 ||
        signature.length != 64 ||
        base64.encode(signature) != parts.last ||
        !ed.verify(
          ed.PublicKey(key),
          Uint8List.fromList(utf8.encode(parts.take(8).join('.'))),
          signature,
        )) {
      return HubCredential.invalid;
    }
  } on FormatException {
    return HubCredential.invalid;
  }
  final time = now.millisecondsSinceEpoch;
  final slack = hubClockTolerance.inMilliseconds;
  if (issued > time + slack) return HubCredential.clockWrong;
  if (time >= expires + slack) return HubCredential.expired;
  return HubCredential.valid;
}

/// The refusal code for a credential that is not valid, null for a valid one. One signed for something else comes from
/// another list than the hub's.
String? hubCredentialCode(HubCredential c) => switch (c) {
  HubCredential.valid => null,
  HubCredential.expired => 'hub_credential_expired',
  HubCredential.clockWrong => 'hub_clock_wrong',
  HubCredential.invalid => 'hub_list_old',
};

/// When [token] ends, for the notice before scanning; null when it cannot be read.
DateTime? hubTokenEnd(Object? token) {
  if (token is! String) return null;
  final parts = token.split('.');
  final expires = parts.length == 9 ? int.tryParse(parts[7]) : null;
  return expires == null ? null : DateTime.fromMillisecondsSinceEpoch(expires);
}
