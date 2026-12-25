import 'dart:convert';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/security/wiper.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/intake_support.dart';
import '../support/queue_support.dart';
import '../support/scan_harness.dart';

/// Plan call 17 as the running app applies it: the 14 days by the phone's clock and by the server's date, and a closed
/// distribution going once its queue is sent.
void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late List<String> order;
  var syncStatus = 200;
  String? serverDate;

  setUp(() async {
    // The harness distribution is dated 2026-12-20.
    h = ScanHarness(now: DateTime.utc(2027, 1, 4, 9)); // 15 days later
    order = [];
    syncStatus = 200;
    serverDate = null;
    await signInAs(h.db);
    h.services.connection.report(true);
    await h.seed(
      recipients: [recipientJson(id: 'r1', name: 'Fatima')],
    );
    h.handler = (r) async {
      if (r.url.path == '/api/field/sync') {
        order.add('sync');
        return syncStatus == 200
            ? syncResponse(r, null)
            : http.Response('bad gateway', syncStatus);
      }
      if (r.url.path == '/api/field/distributions/$dId/changes') {
        return http.Response(
          jsonEncode({
            'cursor': 'c',
            'revokedHashes': <String>[],
            'removedRecipientIds': <String>[],
            'collectedRecipientIds': <Object?>[],
            'distribution': {'status': 'scheduled'},
          }),
          200,
          headers: {'content-type': 'application/json', 'date': ?serverDate},
        );
      }
      return http.Response('{}', 200);
    };
  });
  tearDown(() => h.close());

  Future<int> packages() async =>
      (await h.db.select(h.db.distributions).get()).length;

  test('at 15 days the waiting handover is sent first, then the distribution is deleted: nothing is lost', () async {
    final id = await queueHandover(h.db, n: 1);
    await h.services.enforceRetention();
    expect(order, ['sync']);
    expect(await packages(), 0);
    // Sent, so its row went with the distribution: nothing is left to report.
    expect(
      await (h.db.select(h.db.queueItems)..where((t) => t.id.equals(id))).get(),
      isEmpty,
    );
  });

  test('signed out on a phone ordered wiped: the order is heard before the 14 days delete, so what waits is still sent', () async {
    await queueHandover(h.db, n: 1);
    await h.db.endSession();
    final answer = h.handler!;
    h.handler = (r) async => r.url.path == '/api/field/config'
        ? http.Response(jsonEncode({'error': 'device_wipe', 'params': {}}), 410)
        : await answer(r);
    await h.services.enforceRetention();
    expect(h.services.signals.status, ApiStatus.deviceWipe);
    final report = await h.services.wipeDevice(WipeReason.deviceWipe);
    expect(order, ['sync']);
    expect(report.lost, 0);
    expect(report.confirmed, isTrue);
  });

  test('signed out with no order, the 14 days delete as before', () async {
    final id = await queueHandover(h.db, n: 1);
    await h.db.endSession();
    await h.services.enforceRetention();
    expect(await packages(), 0);
    expect((await queueRow(h.db, id)).status, QueueStatus.lost);
  });

  test('an item that cannot be sent is reported as deleted unsent', () async {
    syncStatus = 502;
    final id = await queueHandover(h.db, n: 1);
    await h.services.enforceRetention();
    expect(await packages(), 0);
    expect((await queueRow(h.db, id)).status, QueueStatus.lost);
  });

  test(
    'a distribution under 14 days old is left alone and nothing is sent for it',
    () async {
      h.now = DateTime.utc(2027, 1, 2, 9); // 13 days
      await queueHandover(h.db, n: 1);
      await h.services.enforceRetention();
      expect(order, isEmpty);
      expect(await packages(), 1);
    },
  );

  group('registrations, on a phone without any list', () {
    setUp(() => h.db.delete(h.db.distributions).go());

    Future<List<QueueStatus>> statuses() async => [
      for (final r in await h.db.select(h.db.queueItems).get()) r.status,
    ];

    test(
      'one 14 days after its last change is deleted after a send, and says so',
      () async {
        await putDraft(h.db, n: 1);
        await queueHandover(h.db, n: 5);
        await h.services.enforceRetention();
        expect(order, ['sync']);
        expect(await h.db.select(h.db.intakeDrafts).get(), isEmpty);
        expect(await statuses(), contains(QueueStatus.lost));
      },
    );

    test('a younger one is left alone and nothing is sent for it', () async {
      await putDraft(h.db, n: 1, changed: DateTime.utc(2026, 12, 23, 9));
      await queueHandover(h.db, n: 5);
      await h.services.enforceRetention();
      expect(order, isEmpty);
      expect(await h.db.select(h.db.intakeDrafts).get(), hasLength(1));
      expect(await statuses(), [QueueStatus.waiting]);
    });
  });

  test('a phone clock a year behind: the next contact\'s server date still deletes the 15-day-old distribution', () async {
    h.now = DateTime.utc(2025, 12, 21, 9); // wrong clock
    serverDate = 'Mon, 04 Jan 2027 09:00:00 GMT';
    await h.services.enforceRetention();
    expect(
      await packages(),
      1,
      reason: 'no contact yet, the clock says it is young',
    );

    // The next contact: a pull. Its answer carries the server's date.
    await h.services.puller.pullAll('c1');
    expect(await packages(), 0);
  });

  test('a flush that sent the last waiting item deletes a distribution the server closed', () async {
    h.now = DateTime.utc(2026, 12, 21, 9);
    await h.db.customStatement(
      "UPDATE distributions SET header_json = replace(header_json, '\"scheduled\"', '\"closed\"')",
    );
    await queueHandover(h.db, n: 1);
    expect(await packages(), 1);
    await h.services.flushQueue();
    expect(await packages(), 0);
  });
}
