import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/confirm.dart';
import 'package:bms_field/handover/handover_request.dart';
import 'package:bms_field/handover/receipt.dart';
import 'package:bms_field/sync/file_uploader.dart';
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
    // Until the send is done, not for a set time: a busy machine needs longer.
    for (var i = 0; i < 500; i++) {
      final row = (await h.db.queueFor('u1')).single;
      if (row.status == QueueStatus.sent) break;
      await Future<void>.delayed(const Duration(milliseconds: 10));
    }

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

  test('a flush while a confirm is still posting leaves its receipt alone; it uploads once the POST has landed', () async {
    final gate = Completer<http.Response>();
    final seen = <String>[];
    h.handler = (r) async {
      seen.add(r.url.path);
      if (r.url.path.endsWith('/collections')) return gate.future;
      if (r.url.path == '/api/field/files/presign') {
        return http.Response(
          jsonEncode({
            'url': 'https://files.example.test/put/1',
            'expiresAt': 'x',
          }),
          201,
          headers: json,
        );
      }
      if (r.url.path == '/put/1') return http.Response('', 200);
      if (r.url.path == '/api/field/files/complete') {
        return http.Response('{"ok":true}', 200, headers: json);
      }
      return http.Response('{}', 200);
    };
    // An uploader that sees the rows as old (an hour on), so only the in-flight rule can keep it away.
    final uploader = FileUploader(
      db: h.db,
      api: h.api,
      filesDir: () async => h.filesRoot,
      clock: () => DateTime.now().add(const Duration(hours: 1)),
      inFlight: h.services.inFlight,
    );
    final dist = (await DistributionInfo.load(h.db, dId))!;
    final view = (await RecipientView.local(h.db, dist, 'r1'))!;
    final run = h.services.confirm.run(
      HandoverRequest(
        distributionId: dId,
        countryId: 'c1',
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
      SignatureReceipt(
        png: Uint8List.fromList([137, 80, 78, 71, 1]),
        strokesJson: Uint8List.fromList(utf8.encode('{"strokes":[]}')),
      ),
    );
    // Wait until the POST is out and the rows are on record.
    while (!seen.any((p) => p.endsWith('/collections'))) {
      await Future<void>.delayed(const Duration(milliseconds: 5));
    }
    expect(
      (await h.db.select(h.db.files).get()).map((f) => f.status),
      everyElement(FileStatus.unconfirmed),
    );

    await uploader.flush();
    expect(seen.where((p) => p.contains('/files/')), isEmpty);
    expect(await h.db.select(h.db.files).get(), hasLength(2));

    gate.complete(
      http.Response(
        jsonEncode({'collection': {}, 'events': [], 'replay': false}),
        201,
        headers: json,
      ),
    );
    await run;
    // (The confirm's own flush may have taken one or both already.)
    await h.services.uploader.flush();
    expect(
      (await h.db.select(h.db.files).get()).map((f) => f.status),
      everyElement(FileStatus.uploaded),
    );
  });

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
