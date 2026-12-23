import 'dart:convert';
import 'dart:typed_data';

import 'package:bms_field/sync/hub_token.dart';
import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('rejects untrusted, expired and cross-distribution staff assertions', () {
    final key = ed.newKeyFromSeed(Uint8List(32));
    final public = base64.encode(ed.public(key).bytes);
    const minute = 60000;
    const body =
        'field-hub-v1.country.dist.user.device.package.${100 * minute}.${200 * minute}';
    final signature = ed.sign(key, Uint8List.fromList(utf8.encode(body)));
    final token = '$body.${base64.encode(signature)}';
    HubCredential check(
      String value,
      int time, {
      String distribution = 'dist',
    }) => checkHubToken(
      value,
      publicKey: public,
      countryId: 'country',
      distributionId: distribution,
      userId: 'user',
      deviceId: 'device',
      packageId: 'package',
      now: DateTime.fromMillisecondsSinceEpoch(time),
    );
    expect(check(token, 100 * minute), HubCredential.valid);
    // Five minutes of clock difference on either side, and not a moment more.
    expect(check(token, 95 * minute), HubCredential.valid);
    expect(check(token, 95 * minute - 1), HubCredential.clockWrong);
    expect(check(token, 205 * minute - 1), HubCredential.valid);
    expect(check(token, 205 * minute), HubCredential.expired);
    expect(
      check(token, 150 * minute, distribution: 'other'),
      HubCredential.invalid,
    );
    expect(
      check(
        token.replaceFirst('${200 * minute}', '${300 * minute}'),
        150 * minute,
      ),
      HubCredential.invalid,
    );
    expect(check('bad', 150 * minute), HubCredential.invalid);
    expect(hubTokenEnd(token)!.millisecondsSinceEpoch, 200 * minute);
    expect(hubTokenEnd('bad'), isNull);
  });
}
