import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/api/errors.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/attachments.dart';
import 'package:bms_field/handover/confirm.dart';
import 'package:bms_field/handover/handover_request.dart';
import 'package:bms_field/handover/receipt.dart';
import 'package:bms_field/scan/classify.dart';
import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:bms_field/sync/hub_client.dart';
import 'package:crypto/crypto.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/scan_harness.dart';

const collectionsPath = '/api/distributions/$dId/collections';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late Directory dir;
  late Confirm confirm;
  Future<Map<String, dynamic>?> Function(Map<String, Object?>)? relay;
  var ids = 0;

  setUp(() async {
    ids = 0;
    relay = null;
    h = ScanHarness();
    dir = Directory.systemTemp.createTempSync('bms_confirm_');
    confirm = Confirm(
      db: h.db,
      api: h.api,
      filesDir: () async => dir,
      clock: () => h.now!,
      newId: () =>
          '00000000-0000-4000-8000-${(++ids).toString().padLeft(12, '0')}',
      onReachable: h.services.connection.report,
      hub: (request, body) async => relay?.call(body),
    );
    await h.seed(
      stations: [
        {'id': sA, 'name': 'Hall A'},
      ],
      recipients: [
        recipientJson(id: 'r1', name: 'Fatima Abu Hasan', eligibilityId: 'e1'),
        recipientJson(
          id: 'r2',
          name: 'Reem Awad',
          itemKind: 'cash',
          people: [
            {
              'id': 'p9',
              'name': 'Reem Awad',
              'role': 'head',
              'mayCollect': true,
            },
          ],
        ),
      ],
    );
  });

  tearDown(() async {
    await h.close();
    dir.deleteSync(recursive: true);
  });

  Future<HandoverRequest> request(
    String recipientId, {
    bool heldTrust = false,
    bool otherStation = false,
  }) async {
    final dist = (await DistributionInfo.load(h.db, dId))!;
    final view = (await RecipientView.local(h.db, dist, recipientId))!;
    return HandoverRequest(
      distributionId: dId,
      countryId: 'c1',
      recipient: view,
      collectedByPersonId: recipientId == 'r1' ? 'p-r1' : 'p9',
      method: 'scan',
      online: true,
      deviceTime: h.now!,
      staffName: 'Amina R.',
      ownerUserId: 'u1',
      stationId: otherStation ? 'other' : sA,
      otherStationReason: otherStation ? 'Station closed' : null,
      stationName: 'Hall A',
      tokenHash: 'a' * 64,
      heldTrust: heldTrust,
    );
  }

  test(
    'a required hub cannot be bypassed by a package missing its pin',
    () async {
      final client = HubClient(h.db, '', DateTime.now);
      final r = await request('r1');
      for (final required in [true, false]) {
        await h.db.customStatement(
          'update distributions set manifest_json = ?',
          [
            jsonEncode({
              'fieldPolicy': {
                'hubRequired': required,
                'supervisorPinRequired': required,
              },
            }),
          ],
        );
        final answer = await client.send(r, {'deviceId': 'device'});
        expect(answer?['status'], required ? 'unavailable' : null);
      }
    },
  );

  test(
    'matching host device alone cannot authorize a local handover',
    () async {
      final r = await request('r1');
      await h.db.customStatement('update distributions set manifest_json = ?', [
        jsonEncode({
          'hub': {'deviceId': 'device', 'fingerprint': 'a' * 64},
          'fieldPolicy': {'hubRequired': true},
        }),
      ]);
      final client = HubClient(h.db, '', DateTime.now);
      final answer = await client.send(r, {'deviceId': 'device'});
      expect(answer?['status'], 'unavailable');
    },
  );

  final png = Uint8List.fromList([137, 80, 78, 71, 1, 2, 3]);

  test('offline station override needs the enrolled supervisor and queues only the id', () async {
    h.offline = true;
    await h.db.customStatement('update distributions set manifest_json = ?', [
      jsonEncode({
        'fieldPolicy': {'hubRequired': false, 'supervisorPinRequired': true},
      }),
    ]);
    final r = await request('r1', otherStation: true);
    expect(await confirm.run(r, null), isA<HandoverRefused>());
    expect(await h.db.queueFor('u1'), isEmpty);
    expect(
      await confirm.run(r, null, approve: () async => 'manager'),
      isA<HandoverSaved>(),
    );
    final row = (await h.db.queueFor('u1')).single;
    expect(
      jsonDecode(row.payloadJson)['collection']['supervisorId'],
      'manager',
    );
  });
  final strokes = Uint8List.fromList(utf8.encode('{"strokes":[]}'));
  Receipt signature() => SignatureReceipt(png: png, strokesJson: strokes);

  http.Response created({bool replay = false}) => http.Response(
    jsonEncode({'collection': {}, 'events': [], 'replay': replay}),
    201,
    headers: {'content-type': 'application/json; charset=utf-8'},
  );

  Map<String, dynamic> body(http.Request r) =>
      jsonDecode(r.body) as Map<String, dynamic>;

  Future<Map<String, dynamic>> recipientData(String id) async {
    final row = await (h.db.select(
      h.db.recipients,
    )..where((t) => t.id.equals(id))).getSingle();
    return jsonDecode(row.dataJson) as Map<String, dynamic>;
  }

  test(
    'the scanner keeps the exact collection acknowledged by the hub',
    () async {
      h.offline = true;
      Map<String, Object?>? forwarded;
      relay = (body) async {
        forwarded = body;
        return {'id': body['id'], 'status': 'accepted'};
      };
      final out = await confirm.run(await request('r1'), null) as HandoverSaved;
      expect(forwarded?['id'], out.collectionId);
      final local = (await h.db.queueFor('u1')).single;
      expect(jsonDecode(local.payloadJson)['collection'], forwarded);
      expect(local.status, QueueStatus.waiting);
    },
  );

  test(
    'the hub duplicate reports who and when without another handover',
    () async {
      h.offline = true;
      relay = (body) async => {
        'id': body['id'],
        'status': 'already_collected',
        'staff': 'Worker',
        'at': '2026-12-20T09:00:00Z',
      };
      final out = await confirm.run(await request('r1'), null);
      expect(out, isA<AlreadyCollected>());
      expect((out as AlreadyCollected).staffName, 'Worker');
      expect(out.at, '2026-12-20T09:00:00Z');
      expect(await h.db.queueFor('u1'), isEmpty);
    },
  );

  test('online success posts the collection, marks the family collected and queues only the files', () async {
    h.handler = (r) async => created();
    final out = await confirm.run(await request('r2'), signature());

    expect(out, isA<HandoverSaved>());
    out as HandoverSaved;
    expect(out.online, isTrue);

    final posted = h.requests.single;
    expect(posted.url.path, collectionsPath);
    expect(posted.headers['x-country-id'], 'c1');
    expect(posted.headers['Idempotency-Key'], out.collectionId);
    final b = body(posted);
    expect(b['id'], out.collectionId);
    expect(b['mode'], 'online');
    expect(b['method'], 'scan');
    expect(b['recipientId'], 'r2');
    expect(b['stationId'], sA);
    expect(b['collectedByPersonId'], 'p9');
    expect(b['identityChecked'], true);
    expect(b['receipt'], 'signature');
    expect(b['tokenHash'], 'a' * 64);
    expect(b['deviceId'], isNotEmpty);
    expect(b['deviceTime'], '2026-12-20T09:00:00.000Z');
    expect(b['files'], [
      {
        'kind': 'signature',
        'sha256': sha256.convert(png).toString(),
        'size': png.length,
      },
      {
        'kind': 'signature_strokes',
        'sha256': sha256.convert(strokes).toString(),
        'size': strokes.length,
      },
    ]);

    expect(await h.db.queueFor('u1'), isEmpty);
    final files = await h.db.select(h.db.files).get();
    expect(files.map((f) => f.kind), ['signature', 'signature_strokes']);
    expect(files.every((f) => f.status == FileStatus.ready), isTrue);
    expect(files.every((f) => f.ownerUserId == 'u1'), isTrue);
    expect(files.every((f) => f.collectionId == out.collectionId), isTrue);

    final data = await recipientData('r2');
    expect(data['status'], 'collected');
    expect(data['collectedAt'], '2026-12-20T09:00:00.000Z');
    expect(data['collectedStation'], 'Hall A');
    expect(data['collectedBy'], 'Amina R.');
  });

  test('the signature PNG and its strokes are written to the private files directory only', () async {
    h.handler = (r) async => created();
    final out =
        await confirm.run(await request('r2'), signature()) as HandoverSaved;
    final files = await h.db.select(h.db.files).get();
    for (final f in files) {
      expect(f.path.startsWith('receipts/${out.collectionId}/'), isTrue);
      expect(f.path.contains(':'), isFalse, reason: 'relative, not absolute');
    }
    final png2 = File('${dir.path}/receipts/${out.collectionId}/signature.png');
    final json2 = File(
      '${dir.path}/receipts/${out.collectionId}/signature_strokes.json',
    );
    expect(png2.readAsBytesSync(), png);
    expect(json2.readAsBytesSync(), strokes);
    final onlyThere = dir
        .listSync(recursive: true)
        .whereType<File>()
        .map((f) => f.path.replaceAll('\\', '/'))
        .toList();
    expect(onlyThere, hasLength(2));
  });

  test('a replay from the server is a success', () async {
    h.handler = (r) async => created(replay: true);
    final out = await confirm.run(await request('r1'), null);
    expect(out, isA<HandoverSaved>());
    expect((out as HandoverSaved).online, isTrue);
    expect(await h.db.queueFor('u1'), isEmpty);
  });

  test('Review Focus 1: the server answers after the timeout; the phone queues the same UUID once, and the server replays it', () async {
    h.api.timeout = const Duration(milliseconds: 40);
    final writes = <Map<String, dynamic>>[];
    final written = Completer<void>();
    h.handler = (r) async {
      // The server is slow: it writes the handover, but the answer comes after the phone gave up.
      await Future<void>.delayed(const Duration(milliseconds: 200));
      writes.add(body(r));
      written.complete();
      return created();
    };

    final out = await confirm.run(await request('r2'), signature());
    expect(out, isA<HandoverSaved>());
    out as HandoverSaved;
    expect(out.online, isFalse, reason: 'no answer in time: saved offline');

    await written.future; // the server did write it after the timeout
    expect(writes, hasLength(1));
    expect(writes.single['mode'], 'online');

    final queue = await h.db.queueFor('u1');
    expect(queue, hasLength(1), reason: 'exactly one offline handover');
    final item = jsonDecode(queue.single.payloadJson) as Map<String, dynamic>;
    final collection = item['collection'] as Map<String, dynamic>;
    expect(collection['id'], writes.single['id']);
    expect(collection['id'], out.collectionId);
    expect(collection['mode'], 'offline');
    expect(collection['deviceId'], isNotEmpty);
    expect(queue.single.status, QueueStatus.waiting);

    // Its files wait for the handover to be sent.
    final files = await h.db.select(h.db.files).get();
    expect(files, hasLength(2));
    expect(files.every((f) => f.status == FileStatus.pendingHandover), isTrue);
    expect(files.every((f) => f.collectionId == out.collectionId), isTrue);
    expect((await recipientData('r2'))['status'], 'collected');
  });

  test('the queue item is the SyncItem shape with the display names beside the collection', () async {
    h.offline = true;
    final out = await confirm.run(await request('r1'), null) as HandoverSaved;
    expect(out.online, isFalse);
    final item = jsonDecode(
      (await h.db.queueFor('u1')).single.payloadJson,
    ) as Map<String, dynamic>;
    expect(item.keys.toSet(), {
      'type',
      'distributionId',
      'collection',
      'stationName',
      'staffName',
      'ownerName',
      'countryId',
      'countryCode',
    });
    expect(item['ownerName'], 'Amina R.');
    expect(item['countryId'], 'c1');
    expect(item['type'], 'collection');
    expect(item['distributionId'], dId);
    expect(item['stationName'], 'Hall A');
    expect(item['staffName'], 'Amina R.');
    final c = item['collection'] as Map<String, dynamic>;
    // Only CollectionInput keys: the sync sender needs to strip nothing from `collection`.
    const allowed = {
      'id',
      'recipientId',
      'stationId',
      'method',
      'mode',
      'deviceTime',
      'collectedByPersonId',
      'identityChecked',
      'otherStationReason',
      'receipt',
      'files',
      'tokenHash',
      'eligibilityId',
      'deviceId',
    };
    expect(allowed.containsAll(c.keys), isTrue, reason: '${c.keys}');
    expect(c['identityChecked'], true);
    expect(c['eligibilityId'], 'e1', reason: 'from the downloaded package');
    expect(c.containsKey('receipt'), isFalse);
    expect(c.containsKey('files'), isFalse);
    expect(await h.db.select(h.db.files).get(), isEmpty);
  });

  test('a handover queued on this phone reads as collected at X by Y on the scan overlay', () async {
    h.offline = true;
    await confirm.run(await request('r1'), null);
    // Take away what Confirm wrote on the recipient: the queue item alone must still say who and when.
    final row = await (h.db.select(
      h.db.recipients,
    )..where((t) => t.id.equals('r1'))).getSingle();
    final data = jsonDecode(row.dataJson) as Map<String, dynamic>
      ..['status'] = 'waiting'
      ..remove('collectedAt')
      ..remove('collectedStation')
      ..remove('collectedBy');
    await h.db.customStatement(
      'UPDATE recipients SET data_json = ? WHERE id = ?',
      [jsonEncode(data), 'r1'],
    );
    final facts = (await ScanFacts.factsForRecipient(h.db, dId, 'r1'))!;
    expect(facts.status, 'collected');
    expect(facts.collectedAt, '2026-12-20T09:00:00.000Z');
    expect(facts.collectedStation, 'Hall A');
    expect(facts.collectedBy, 'Amina R.');
  });

  test(
    'camera attachments stay encrypted on disk and bound to their path',
    () async {
      h.offline = true;
      final raw = Uint8List.fromList(List.generate(100, (i) => i));
      final out = await confirm.run(
        await request('r2'),
        signature(),
        document: raw,
        familyPhoto: raw,
      );
      expect(out, isA<HandoverSaved>());
      final rows = await h.db.select(h.db.files).get();
      expect(rows, hasLength(4));
      for (final row in rows.where((r) => isAttachment(r.kind))) {
        final bytes = await File('${dir.path}/${row.path}').readAsBytes();
        expect(bytes, isNot(orderedEquals(raw)));
        expect(await openAttachment(h.db, row.path, bytes), orderedEquals(raw));
        await expectLater(
          openAttachment(h.db, '${row.path}x', bytes),
          throwsA(anything),
        );
      }
    },
  );

  test(
    'review-capable held trust retains one queued offline record and receipt',
    () async {
      h.offline = true;
      await h.db.customStatement('update distributions set manifest_json = ?', [
        '{"heldReview":true}',
      ]);
      final out = await confirm.run(
        await request('r2', heldTrust: true),
        signature(),
      );
      expect(out, isA<HandoverSaved>());
      expect((await h.db.queueFor('u1')).single.status, QueueStatus.waiting);
      expect(await h.db.select(h.db.files).get(), isNotEmpty);
    },
  );

  test('a legacy held-trust distribution never falls back: with no answer it says so, keeps the screen and queues nothing', () async {
    h.api.timeout = const Duration(milliseconds: 40);
    h.handler = (r) async {
      await Future<void>.delayed(const Duration(milliseconds: 150));
      return created();
    };
    final out = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
    );
    expect(out, isA<HeldTrustNeedsConnection>());
    expect(await h.db.queueFor('u1'), isEmpty);
    // The files are kept under that UUID: the server did write it after the timeout, and its declared files are needed.
    final kept = await h.db.select(h.db.files).get();
    expect(kept, hasLength(2));
    expect(kept.every((f) => f.status == FileStatus.unconfirmed), isTrue);
    for (final f in kept) {
      expect(File('${dir.path}/${f.path}').existsSync(), isTrue);
    }
    expect((await recipientData('r2'))['status'], 'waiting');

    // Offline for good: same.
    h.offline = true;
    final again = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
    );
    expect(again, isA<HeldTrustNeedsConnection>());
    expect(await h.db.queueFor('u1'), isEmpty);
  });

  test('a held-trust retry sends the same UUID, so a handover the server did write comes back as a replay', () async {
    h.offline = true;
    final first = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
    ) as HeldTrustNeedsConnection;
    h.offline = false;
    h.handler = (r) async => created(replay: true);
    final second = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
      collectionId: first.collectionId,
    ) as HandoverSaved;
    expect(second.collectionId, first.collectionId);
    expect(body(h.requests.last)['id'], first.collectionId);
  });

  test(
    'cash without a receipt cannot be confirmed: nothing is sent or queued',
    () async {
      final out = await confirm.run(await request('r2'), null);
      expect(out, isA<ReceiptRequired>());
      expect(h.requests, isEmpty);
      expect(await h.db.queueFor('u1'), isEmpty);
      // The paper sheet is a receipt: it declares no files.
      h.handler = (r) async => created();
      final paper = await confirm.run(
        await request('r2'),
        const PaperReceipt(),
      );
      expect(paper, isA<HandoverSaved>());
      final b = body(h.requests.single);
      expect(b['receipt'], 'paper');
      expect(b.containsKey('files'), isFalse);
    },
  );

  test('a 409 already_collected shows who and when, hands nothing over and keeps no files', () async {
    h.handler = (r) async => http.Response(
      jsonEncode({
        'error': 'already_collected',
        'message': 'x',
        'params': {
          'at': '2026-12-20T08:15:00.000Z',
          'stationName': 'Hall A',
          'staffName': 'Omar K.',
        },
      }),
      409,
      headers: {'content-type': 'application/json; charset=utf-8'},
    );
    final out = await confirm.run(await request('r2'), signature());
    expect(out, isA<AlreadyCollected>());
    out as AlreadyCollected;
    expect(out.staffName, 'Omar K.');
    expect(out.stationName, 'Hall A');
    expect(out.at, '2026-12-20T08:15:00.000Z');
    expect(await h.db.queueFor('u1'), isEmpty);
    expect(await h.db.select(h.db.files).get(), isEmpty);
    expect(Directory('${dir.path}/receipts').listSync(), isEmpty);
    final data = await recipientData('r2');
    expect(data['status'], 'collected');
    expect(data['collectedBy'], 'Omar K.');
  });

  test(
    'a family this phone already knows as collected is not asked again',
    () async {
      h.offline = true;
      await confirm.run(await request('r1'), null);
      h.requests.clear();
      h.offline = false;
      final out = await confirm.run(await request('r1'), null);
      expect(out, isA<AlreadyCollected>());
      expect((out as AlreadyCollected).staffName, 'Amina R.');
      expect(h.requests, isEmpty);
      expect(await h.db.queueFor('u1'), hasLength(1));
    },
  );

  test(
    'another refusal from the server is shown, and nothing is queued',
    () async {
      h.handler = (r) async => http.Response(
        jsonEncode({
          'error': 'distribution_closed',
          'message': 'x',
          'params': {'needsPermission': 'approve_overrides'},
        }),
        409,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
      final out = await confirm.run(await request('r2'), signature());
      expect(out, isA<HandoverRefused>());
      expect((out as HandoverRefused).error.code, 'distribution_closed');
      expect(await h.db.queueFor('u1'), isEmpty);
      expect(Directory('${dir.path}/receipts').listSync(), isEmpty);
    },
  );

  test(
    'a server fault or a lapsed sign-in queues the handover like no answer',
    () async {
      for (final status in [502, 401]) {
        h.handler = (r) async => http.Response('', status);
        final out = await confirm.run(await request('r1'), null);
        expect(out, isA<HandoverSaved>(), reason: '$status');
        expect((out as HandoverSaved).online, isFalse);
        // Make the family waiting again for the next round.
        await h.db.delete(h.db.queueItems).go();
        await h.db.customStatement(
          "UPDATE recipients SET data_json = replace(data_json, '\"status\":\"collected\"', '\"status\":\"waiting\"') WHERE id = 'r1'",
        );
      }
    },
  );

  test('an offline handover on a held-trust distribution after a sign-in lapse is a refusal, not a queue item', () async {
    h.handler = (r) async => http.Response('', 401);
    final out = await confirm.run(await request('r1', heldTrust: true), null);
    expect(out, isA<HandoverRefused>());
    expect((out as HandoverRefused).error, isA<ApiError>());
    expect(await h.db.queueFor('u1'), isEmpty);
  });

  test('the file rows are on record before the POST leaves, and turn ready on success', () async {
    List<StoredFile>? during;
    h.handler = (r) async {
      during = await h.db.select(h.db.files).get();
      return created();
    };
    await confirm.run(await request('r2'), signature());
    expect(during, hasLength(2), reason: 'a crash after the POST finds them');
    expect(during!.every((f) => f.status == FileStatus.unconfirmed), isTrue);
    final after = await h.db.select(h.db.files).get();
    expect(after.every((f) => f.status == FileStatus.ready), isTrue);
  });

  test('a bookkeeping transaction that fails after the online 201 still leaves the files uploadable', () async {
    h.handler = (r) async => created();
    // Marking the family collected on this phone fails, so the transaction that also flips the files rolls back.
    await h.db.customStatement(
      "CREATE TRIGGER no_mark BEFORE UPDATE ON recipients BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    final out = await confirm.run(await request('r2'), signature());
    expect(out, isA<HandoverSaved>());
    final rows = await h.db.select(h.db.files).get();
    expect(rows, hasLength(2));
    expect(rows.every((f) => f.status == FileStatus.ready), isTrue);
  });

  test('when even flipping the rows fails they stay on record as unconfirmed, never lost', () async {
    h.handler = (r) async => created();
    await h.db.customStatement(
      "CREATE TRIGGER no_flip BEFORE UPDATE ON files BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    final out = await confirm.run(await request('r2'), signature());
    expect(out, isA<HandoverSaved>());
    final rows = await h.db.select(h.db.files).get();
    expect(rows, hasLength(2));
    expect(rows.every((f) => f.status == FileStatus.unconfirmed), isTrue);
    for (final f in rows) {
      expect(File('${dir.path}/${f.path}').existsSync(), isTrue);
    }
  });

  test('a held-trust retry with the same UUID and receipt resolves the kept rows without duplicates', () async {
    h.offline = true;
    final first = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
    ) as HeldTrustNeedsConnection;
    h.offline = false;
    h.handler = (r) async => created(replay: true);
    await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
      collectionId: first.collectionId,
    );
    final rows = await h.db.select(h.db.files).get();
    expect(rows, hasLength(2));
    expect(rows.every((f) => f.status == FileStatus.ready), isTrue);
  });

  test('a held-trust attempt that is not retried leaves its rows for the uploader to resolve', () async {
    h.offline = true;
    final first = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
    ) as HeldTrustNeedsConnection;
    // The person changes the receipt: a new UUID. The first UUID's files stay (the server may hold that handover).
    h.offline = false;
    h.handler = (r) async => created();
    final second = await confirm.run(
      await request('r2', heldTrust: true),
      const PaperReceipt(),
    ) as HandoverSaved;
    expect(second.collectionId, isNot(first.collectionId));
    final rows = await h.db.select(h.db.files).get();
    expect(rows, hasLength(2));
    expect(rows.every((f) => f.collectionId == first.collectionId), isTrue);
    expect(rows.every((f) => f.status == FileStatus.unconfirmed), isTrue);
  });

  test('a same-UUID retry whose rows cannot be recorded leaves the earlier unresolved rows and files in place', () async {
    h.offline = true;
    final first = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
    ) as HeldTrustNeedsConnection;
    final before = await h.db.select(h.db.files).get();
    expect(before, hasLength(2));

    await h.db.customStatement(
      "CREATE TRIGGER no_insert BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    final out = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
      collectionId: first.collectionId,
    );
    expect(out, isA<HandoverNotSaved>());

    final after = await h.db.select(h.db.files).get();
    expect(
      after.map((f) => (f.id, f.path, f.sha256, f.status)),
      before.map((f) => (f.id, f.path, f.sha256, f.status)),
    );
    for (final f in after) {
      expect(File('${dir.path}/${f.path}').readAsBytesSync(), isNotEmpty);
    }
    final onDisk = dir.listSync(recursive: true).whereType<File>().toList();
    expect(
      onDisk,
      hasLength(2),
      reason: 'the failed attempt removed what it created',
    );
  });
}
