import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:bms_field/scan/token.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';

import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late DistributionInfo dist;

  setUp(() async {
    h = ScanHarness();
    await h.seed(
      recipients: [
        recipientJson(
          id: 'r1',
          name: 'Amal',
          people: [
            {
              'id': 'p-head',
              'name': 'Amal',
              'role': 'head',
              'mayCollect': true,
            },
            {
              'id': 'p-spouse',
              'name': 'Samir',
              'role': 'spouse',
              'mayCollect': true,
            },
          ],
          tokens: [
            tokenJson(
              'tp1.head',
              holder: {'personId': 'p-head', 'name': 'Amal', 'role': 'head'},
            ),
            tokenJson(
              'tp1.spouse',
              holder: {
                'personId': 'p-spouse',
                'name': 'Samir',
                'role': 'spouse',
              },
            ),
            tokenJson(
              'tp1.digital',
              kind: 'digital',
              holder: {
                'personId': 'p-spouse',
                'name': 'Samir',
                'role': 'spouse',
              },
            ),
            tokenJson('tp1.old'),
          ],
        ),
      ],
    );
    dist = DistributionInfo.fromHeader({
      'id': dId,
      'stations': [
        {'id': sA, 'name': 'Hall A'},
      ],
    });
  });
  tearDown(() => h.close());

  Future<String?> collectorOf(String? token) async =>
      (await RecipientView.local(
        h.db,
        dist,
        'r1',
        tokenHash: token == null ? null : hashToken(token),
      ))?.collectorName;

  test(
    'a spouse card, or the spouse digital ID, shows the spouse as collector',
    () async {
      expect(await collectorOf('tp1.spouse'), 'Samir');
      expect(await collectorOf('tp1.digital'), 'Samir');
    },
  );

  test(
    'the head card, an old card with no holder and no token show the head',
    () async {
      expect(await collectorOf('tp1.head'), 'Amal');
      expect(await collectorOf('tp1.old'), 'Amal');
      expect(await collectorOf(null), 'Amal');
    },
  );
}
