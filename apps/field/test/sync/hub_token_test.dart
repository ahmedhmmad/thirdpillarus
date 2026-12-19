import 'dart:convert';
import 'dart:typed_data';

import 'package:bms_field/sync/hub_token.dart';
import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'rejects untrusted, expired and cross-distribution staff assertions',
    () {
      final key = ed.newKeyFromSeed(Uint8List(32));
      final public = base64.encode(ed.public(key).bytes);
      const body = 'field-hub-v1.country.dist.user.device.package.1000.2000';
      final signature = ed.sign(key, Uint8List.fromList(utf8.encode(body)));
      final token = '$body.${base64.encode(signature)}';
      bool check(String value, int time, {String distribution = 'dist'}) =>
          verifyHubToken(
            value,
            publicKey: public,
            countryId: 'country',
            distributionId: distribution,
            userId: 'user',
            deviceId: 'device',
            packageId: 'package',
            now: DateTime.fromMillisecondsSinceEpoch(time),
          );
      expect(check(token, 1000), isTrue);
      expect(check(token, 999), isFalse);
      expect(check(token, 2000), isFalse);
      expect(check(token, 1500, distribution: 'other'), isFalse);
      expect(check(token.replaceFirst('2000', '3000'), 1500), isFalse);
      expect(check('bad', 1500), isFalse);
    },
  );
}
