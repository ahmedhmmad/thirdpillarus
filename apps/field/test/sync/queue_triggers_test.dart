import 'dart:convert';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/confirm.dart';
import 'package:bms_field/handover/handover_request.dart';
import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

/// When the queue is sent: after every confirm and on regaining a connection (sign-in and update are in app_test).
void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late List<http.Request> syncs;

  setUp(() async {
    h = ScanHarness(realHandover: true);
    syncs = [];
    await signInAs(h.db);
    await h.seed(
      recipients: [recipientJson(id: 'r1', name: 'Fatima Abu Hasan')],
    );
    h.handler = (r) async {
      if (r.url.path == '/api/field/sync') {
        syncs.add(r);
        return syncResponse(r, null);
      }
      // The collection POST is not answered (a 502): the handover is queued, as offline.
      if (r.url.path.endsWith('/collections')) {
        return http.Response('bad gateway', 502);
      }
      return http.Response('{}', 200);
    };
  });
  tearDown(() => h.close());

  test('a confirm that had to queue sends the queue at once', () async {
    final dist = (await DistributionInfo.load(h.db, dId))!;
    final view = (await RecipientView.local(h.db, dist, 'r1'))!;
    final out = await h.services.confirm.run(
      HandoverRequest(
        distributionId: dId,
        countryId: 'c1',
        countryCode: 'GZ',
        recipient: view,
        collectedByPersonId: 'p-r1',
        method: 'scan',
        online: true,
        deviceTime: h.now!,
        staffName: 'Amina R.',
        ownerUserId: 'u1',
        stationId: sA,
        stationName: 'Hall A',
        tokenHash: 'a' * 64,
      ),
      null,
    );
    expect(out, isA<HandoverSaved>());
    await pumpEventQueue();
    await Future<void>.delayed(const Duration(milliseconds: 50));

    expect(syncs, hasLength(1));
    final item =
        ((jsonDecode(syncs.single.body) as Map)['items'] as List).single as Map;
    expect(item.keys.toSet(), {'type', 'distributionId', 'collection'});
    expect((await h.db.queueFor('u1')).single.status, QueueStatus.sent);
  });

  test(
    'regaining a connection sends the queue; going offline does not',
    () async {
      await queueHandover(h.db, n: 1);
      h.services.connection.report(false);
      await pumpEventQueue();
      expect(syncs, isEmpty);

      h.services.connection.report(true);
      await pumpEventQueue();
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(syncs, hasLength(1));

      // Still online: asking again changes nothing (no second trigger).
      h.services.connection.report(true);
      await pumpEventQueue();
      expect(syncs, hasLength(1));
    },
  );

  test(
    'no flush while the phone knows it is offline, even when asked',
    () async {
      await queueHandover(h.db, n: 1);
      h.services.connection.report(false);
      await h.services.flushQueue();
      expect(syncs, isEmpty);
    },
  );
}
