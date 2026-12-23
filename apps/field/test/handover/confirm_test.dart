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
import 'package:bms_field/sync/hub_decisions.dart';
import 'package:crypto/crypto.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/scan_harness.dart';

const collectionsPath = '/api/distributions/$dId/collections';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late Directory dir;
  late Confirm confirm;
  Future<HubDecision> Function(Map<String, Object?>)? relay;
  var ids = 0;

  Confirm start() => Confirm(
    db: h.db,
    api: h.api,
    filesDir: () async => dir,
    clock: () => h.now!,
    newId: () =>
        '00000000-0000-4000-8000-${(++ids).toString().padLeft(12, '0')}',
    onReachable: h.services.connection.report,
    hub: (request, body) async => relay == null
        ? const HubDecision(HubStatus.notUsed)
        : await relay!(body),
  );

  setUp(() async {
    ids = 0;
    relay = null;
    h = ScanHarness();
    dir = Directory.systemTemp.createTempSync('bms_confirm_');
    confirm = start();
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
    String reason = 'Station closed',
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
      otherStationReason: otherStation ? reason : null,
      stationName: 'Hall A',
      tokenHash: 'a' * 64,
      heldTrust: heldTrust,
    );
  }

  test('a long reason for another station is cut to what the server takes, or it would refuse the handover later', () async {
    final sent = <Map<String, dynamic>>[];
    h.handler = (r) async {
      sent.add(jsonDecode(r.body) as Map<String, dynamic>);
      return http.Response('{}', 201);
    };
    final out = await confirm.run(
      await request('r1', otherStation: true, reason: 'x' * 600),
      null,
    );
    expect(out, isA<HandoverSaved>());
    expect(sent.single['otherStationReason'], 'x' * 500);
  });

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
        expect(
          answer.status,
          required ? HubStatus.unreachable : HubStatus.notUsed,
        );
        expect(answer.required, required);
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
      expect(answer.status, HubStatus.refused);
      expect(answer.code, 'hub_credential_expired');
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
        return HubDecision(
          HubStatus.accepted,
          collectionId: body['id'] as String,
        );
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
      relay = (body) async => const HubDecision(
        HubStatus.alreadyCollected,
        collectionId: 'another',
        staff: 'Worker',
        station: 'Hall B',
        at: '2026-12-20T09:00:00Z',
      );
      final out = await confirm.run(await request('r1'), null);
      expect(out, isA<AlreadyCollected>());
      expect((out as AlreadyCollected).staffName, 'Worker');
      expect(out.stationName, 'Hall B');
      expect(out.at, '2026-12-20T09:00:00Z');
      // Nothing is handed over, and the attempt goes to the scan log like every other blocked one.
      final item = jsonDecode(
        (await h.db.queueFor('u1')).single.payloadJson,
      ) as Map<String, dynamic>;
      expect(item['type'], 'scan_denial');
      expect(item['distributionId'], dId);
      final denial = item['denial'] as Map<String, dynamic>;
      expect(denial['result'], 'already_collected');
      expect(denial['tokenHash'], 'a' * 64);
      expect(denial['householdId'], 'h-r1');
      expect(denial['stationId'], sA);
      expect(denial['deviceTime'], '2026-12-20T09:00:00.000Z');
      expect(await h.db.openAttempts('u1'), isEmpty);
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
      final original = f.kind == 'signature' ? png : strokes;
      final onDisk = File('${dir.path}/${f.path}').readAsBytesSync();
      expect(
        String.fromCharCodes(onDisk),
        isNot(contains(String.fromCharCodes(original))),
        reason: 'sealed: nothing readable on the phone',
      );
      expect(await openReceiptFile(h.db, f.kind, f.path, onDisk), original);
    }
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
      expect(rows.where((r) => isAttachment(r.kind)), hasLength(2));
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
      final queue = [
        for (final r in await h.db.queueFor('u1')) jsonDecode(r.payloadJson),
      ];
      expect(
        [for (final q in queue) q['type']],
        ['collection', 'scan_denial'],
        reason: 'the server never saw the second attempt: it goes to the log',
      );
      expect(queue.last['denial']['result'], 'already_collected');
      expect(queue.last['denial']['householdId'], 'h-r1');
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
    await confirm.run(await request('r2', heldTrust: true), signature());
    final rows = await h.db.select(h.db.files).get();
    expect(rows, hasLength(2));
    expect(rows.every((f) => f.status == FileStatus.ready), isTrue);
    expect(rows.every((f) => f.collectionId == first.collectionId), isTrue);
  });

  test('a handover without an answer is finished with the receipt it had, whatever is given the second time', () async {
    h.offline = true;
    final first = await confirm.run(
      await request('r2', heldTrust: true),
      signature(),
    ) as HeldTrustNeedsConnection;
    // The server may hold the first one: another UUID, or another receipt under the same one, would be a second record.
    h.offline = false;
    h.handler = (r) async => created();
    final second = await confirm.run(
      await request('r2', heldTrust: true),
      const PaperReceipt(),
    ) as HandoverSaved;
    expect(second.collectionId, first.collectionId);
    expect(body(h.requests.last)['receipt'], 'signature');
    final rows = await h.db.select(h.db.files).get();
    expect(rows, hasLength(2));
    expect(rows.every((f) => f.status == FileStatus.ready), isTrue);
  });

  test(
    'a retry never writes over the files and rows of the handover it repeats',
    () async {
      h.offline = true;
      await confirm.run(await request('r2', heldTrust: true), signature());
      final before = await h.db.select(h.db.files).get();
      expect(before, hasLength(2));

      await h.db.customStatement(
        "CREATE TRIGGER no_insert BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT, 'boom'); END",
      );
      final out = await confirm.run(
        await request('r2', heldTrust: true),
        signature(),
      );
      expect(out, isA<HeldTrustNeedsConnection>());

      final after = await h.db.select(h.db.files).get();
      expect(
        after.map((f) => (f.id, f.path, f.sha256, f.status)),
        before.map((f) => (f.id, f.path, f.sha256, f.status)),
      );
      for (final f in after) {
        expect(File('${dir.path}/${f.path}').readAsBytesSync(), isNotEmpty);
      }
      final onDisk = dir.listSync(recursive: true).whereType<File>().toList();
      expect(onDisk, hasLength(2));
    },
  );

  test('a new handover whose rows cannot be written sends nothing and leaves nothing behind', () async {
    await h.db.customStatement(
      "CREATE TRIGGER no_insert BEFORE INSERT ON files BEGIN SELECT RAISE(ABORT, 'boom'); END",
    );
    expect(
      await confirm.run(await request('r2'), signature()),
      isA<HandoverNotSaved>(),
    );
    expect(h.requests, isEmpty);
    expect(await h.db.openAttempts('u1'), isEmpty);
    expect(dir.listSync(recursive: true).whereType<File>(), isEmpty);
  });

  group('one handover, one record', () {
    HubDecision accepted(Map<String, Object?> body) =>
        HubDecision(HubStatus.accepted, collectionId: body['id'] as String);

    test(
      'the attempt is on record with its exact body before the request leaves',
      () async {
        AttemptRow? during;
        h.handler = (r) async {
          during = (await h.db.openAttempts('u1')).single;
          return created();
        };
        final out = await confirm.run(await request('r2'), signature());
        expect(during!.collectionId, (out as HandoverSaved).collectionId);
        expect((during!.toServer, during!.toHub), (true, false));
        expect(during!.staffName, 'Amina R.');
        expect(during!.stationName, 'Hall A');
        expect({
          ...jsonDecode(during!.bodyJson) as Map,
          'mode': 'online',
        }, body(h.requests.single));
        expect(await h.db.openAttempts('u1'), isEmpty, reason: 'answered');
      },
    );

    test('after a refused hub step the next Save, also after a restart, repeats the same handover', () async {
      h.offline = true;
      relay = (body) async => const HubDecision(
        HubStatus.unreachable,
        required: true,
        mayHold: true,
      );
      expect(
        await confirm.run(await request('r2'), signature()),
        isA<HandoverRefused>(),
      );
      final attempt = (await h.db.openAttempts('u1')).single;
      expect(attempt.toHub, isTrue, reason: 'its answer was lost');
      expect(await h.db.queueFor('u1'), isEmpty);

      h.now = h.now!.add(const Duration(minutes: 5));
      confirm = start();
      Map<String, Object?>? asked;
      relay = (body) async {
        asked = body;
        return accepted(body);
      };
      // No receipt this time: the first one is on the phone.
      final out = await confirm.run(await request('r2'), null) as HandoverSaved;
      expect(out.collectionId, attempt.collectionId);
      expect(asked, jsonDecode(attempt.bodyJson));
      final item = (await h.db.queueFor('u1')).single;
      expect(
        jsonDecode(item.payloadJson)['collection'],
        jsonDecode(attempt.bodyJson),
      );
      final files = await h.db.select(h.db.files).get();
      expect(files, hasLength(2));
      expect(
        files.every((f) => f.status == FileStatus.pendingHandover),
        isTrue,
      );
      expect(await h.db.openAttempts('u1'), isEmpty);
    });

    test(
      'a hub that was never reached is not remembered as holding it',
      () async {
        h.offline = true;
        relay = (body) async =>
            const HubDecision(HubStatus.unreachable, required: true);
        await confirm.run(await request('r2'), signature());
        expect((await h.db.openAttempts('u1')).single.toHub, isFalse);
      },
    );

    test('a refused PIN keeps the handover; the approval is asked once and stays with it', () async {
      h.offline = true;
      await h.db.customStatement('update distributions set manifest_json = ?', [
        jsonEncode({
          'fieldPolicy': {'supervisorPinRequired': true},
        }),
      ]);
      final r = await request('r1', otherStation: true);
      await confirm.run(r, null, approve: () async => null);
      final id = (await h.db.openAttempts('u1')).single.collectionId;
      relay = (body) async =>
          const HubDecision(HubStatus.unreachable, required: true);
      await confirm.run(r, null, approve: () async => 'manager');

      var asked = 0;
      relay = (body) async => accepted(body);
      final out = await confirm.run(
        r,
        null,
        approve: () async {
          asked++;
          return null;
        },
      );
      expect((out as HandoverSaved).collectionId, id);
      expect(asked, 0);
      final item = (await h.db.queueFor('u1')).single;
      expect(
        jsonDecode(item.payloadJson)['collection']['supervisorId'],
        'manager',
      );
      // The server is not told of an approval that only matters offline.
      expect(body(h.requests.last).containsKey('supervisorId'), isFalse);
    });

    test(
      '"already collected" that names this very handover is a success',
      () async {
        h.offline = true;
        relay = (body) async => HubDecision(
          HubStatus.alreadyCollected,
          collectionId: body['id'] as String,
          staff: 'Amina R.',
        );
        final out = await confirm.run(await request('r2'), signature());
        expect(out, isA<HandoverSaved>());
        final item = (await h.db.queueFor('u1')).single;
        expect(jsonDecode(item.payloadJson)['type'], 'collection');
      },
    );

    test('a refusal of the handover itself ends the attempt; one about who is asking does not end a repeated one', () async {
      h.offline = true;
      final r = await request('r2', heldTrust: true);
      await confirm.run(r, signature());
      h.offline = false;
      http.Response refuse(int status, String code) => http.Response(
        jsonEncode({'error': code, 'message': 'x', 'params': {}}),
        status,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
      h.handler = (_) async => refuse(403, 'permission_denied');
      expect(await confirm.run(r, null), isA<HandoverRefused>());
      expect(await h.db.openAttempts('u1'), hasLength(1));
      expect(await h.db.select(h.db.files).get(), hasLength(2));

      h.handler = (_) async => refuse(409, 'distribution_closed');
      expect(await confirm.run(r, null), isA<HandoverRefused>());
      expect(await h.db.select(h.db.attempts).get(), isEmpty);
      expect(await h.db.select(h.db.files).get(), isEmpty);
    });

    test('collected by someone else while the hub may hold this one: over for staff, the receipt stays for the hub', () async {
      h.offline = true;
      relay = (body) async => const HubDecision(
        HubStatus.unreachable,
        required: true,
        mayHold: true,
      );
      await confirm.run(await request('r2'), signature());
      h.offline = false;
      h.handler = (_) async => http.Response(
        jsonEncode({
          'error': 'already_collected',
          'message': 'x',
          'params': {'staffName': 'Omar K.'},
        }),
        409,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
      expect(
        await confirm.run(await request('r2'), null),
        isA<AlreadyCollected>(),
      );
      expect(await h.db.openAttempts('u1'), isEmpty);
      final kept = (await h.db.select(h.db.attempts).get()).single;
      expect((kept.answered, kept.toHub, kept.toServer), (true, true, false));
      expect(await h.db.select(h.db.files).get(), hasLength(2));
      expect(dir.listSync(recursive: true).whereType<File>(), hasLength(2));
      expect(
        await h.db.queueFor('u1'),
        isEmpty,
        reason: 'the server logs what it blocked itself',
      );
    });

    test(
      'the feed already naming this handover finishes it without a connection',
      () async {
        h.offline = true;
        final r = await request('r2', heldTrust: true);
        final first =
            await confirm.run(r, signature()) as HeldTrustNeedsConnection;
        final data = await recipientData('r2')
          ..['status'] = 'collected'
          ..['collectionId'] = first.collectionId;
        await h.db.customStatement(
          "UPDATE recipients SET data_json = ? WHERE id = 'r2'",
          [jsonEncode(data)],
        );
        final out = await confirm.run(r, null) as HandoverSaved;
        expect(out.collectionId, first.collectionId);
        final files = await h.db.select(h.db.files).get();
        expect(files.every((f) => f.status == FileStatus.ready), isTrue);
        expect(await h.db.openAttempts('u1'), isEmpty);
      },
    );

    test(
      "another person's attempt on the same phone is not continued",
      () async {
        h.offline = true;
        final r = await request('r2', heldTrust: true);
        final first =
            await confirm.run(r, signature()) as HeldTrustNeedsConnection;
        await (h.db.update(h.db.attempts))
            .write(const AttemptsCompanion(ownerUserId: Value('u2')));
        final second =
            await confirm.run(r, signature()) as HeldTrustNeedsConnection;
        expect(second.collectionId, isNot(first.collectionId));
        expect(await h.db.openAttempts('u2'), hasLength(1));
      },
    );

    test('a file the server already has is not asked for again', () async {
      h.offline = true;
      final r = await request('r2', heldTrust: true);
      await confirm.run(r, signature());
      await h.db.customStatement(
        "UPDATE files SET status = 'uploaded' WHERE kind = 'signature'",
      );
      h.offline = false;
      h.handler = (_) async => created(replay: true);
      expect(await confirm.run(r, null), isA<HandoverSaved>());
      expect(
        {for (final f in await h.db.select(h.db.files).get()) f.kind: f.status},
        {
          'signature': FileStatus.uploaded,
          'signature_strokes': FileStatus.ready,
        },
      );
    });
  });

  group('the check in the transaction that saves', () {
    /// Another scanner's handover for r2 reaches this phone while its own is being saved.
    Future<void> relayed() => h.db.enqueue(
      ownerUserId: 'u9',
      payloadJson: jsonEncode({
        'type': 'collection',
        'distributionId': dId,
        'staffName': 'Omar K.',
        'stationName': 'Hall B',
        'collection': {
          'id': 'theirs',
          'recipientId': 'r2',
          'deviceTime': '2026-12-20T08:59:00.000Z',
        },
      }),
    );

    test(
      'the hosting phone decides its own handover like a relayed one',
      () async {
        h.offline = true;
        relay = (body) async {
          await relayed();
          return const HubDecision(HubStatus.thisPhone);
        };
        final out = await confirm.run(await request('r2'), signature());
        expect(out, isA<AlreadyCollected>());
        expect((out as AlreadyCollected).staffName, 'Omar K.');
        expect(out.stationName, 'Hall B');
        final mine = (await h.db.queueFor('u1')).single;
        expect(jsonDecode(mine.payloadJson)['type'], 'scan_denial');
        expect(await h.db.openAttempts('u1'), isEmpty);
      },
    );

    test('a relay accepted while the own handover was prepared stops it before the server is asked', () async {
      var first = true;
      var asked = 0;
      h.handler = (r) async {
        asked++;
        return http.Response('{}', 201);
      };
      final own = Confirm(
        db: h.db,
        api: h.api,
        clock: () => h.now!,
        newId: () => '00000000-0000-4000-8000-000000000099',
        filesDir: () async {
          if (first) {
            first = false;
            await markCollected(
              h.db,
              'r2',
              at: '2026-12-20T08:59:00.000Z',
              station: 'Hall B',
              staff: 'Omar K.',
              collectionId: 'theirs',
            );
          }
          return dir;
        },
      );
      final out = await own.run(await request('r2'), signature());
      expect(out, isA<AlreadyCollected>());
      expect((out as AlreadyCollected).staffName, 'Omar K.');
      expect(asked, 0);
      expect(await h.db.openAttempts('u1'), isEmpty);
      expect(await h.db.select(h.db.files).get(), isEmpty);
      expect((await recipientData('r2'))['collectionId'], 'theirs');
      final mine = (await h.db.queueFor('u1')).single;
      expect(jsonDecode(mine.payloadJson)['type'], 'scan_denial');
    });

    test('the hosting phone saves what nobody else handed over', () async {
      h.offline = true;
      relay = (body) async => const HubDecision(HubStatus.thisPhone);
      expect(
        await confirm.run(await request('r2'), signature()),
        isA<HandoverSaved>(),
      );
      expect(await h.db.queueFor('u1'), hasLength(1));
      expect(await h.db.openAttempts('u1'), isEmpty);
    });

    test('a refusal on the hosting phone says the real cause', () async {
      h.offline = true;
      await h.db.customStatement(
        "UPDATE distributions SET header_json = replace(header_json, '\"scheduled\"', '\"closed\"')",
      );
      relay = (body) async => const HubDecision(HubStatus.thisPhone);
      final out = await confirm.run(await request('r2'), signature());
      expect((out as HandoverRefused).error.code, 'distribution_closed');
      expect(await h.db.queueFor('u1'), isEmpty);
    });

    test('the feed naming this very handover while its request was open is a success, not a second collection', () async {
      for (final hosting in [false, true]) {
        final recipient = hosting ? 'r1' : 'r2';
        relay = hosting
            ? (body) async => const HubDecision(HubStatus.thisPhone)
            : null;
        h.handler = (r) async {
          // The server wrote it, the changes pull brought that back, and the answer itself was lost.
          final data = await recipientData(recipient)
            ..['status'] = 'collected'
            ..['collectionId'] = body(r)['id'];
          await h.db.customStatement(
            'UPDATE recipients SET data_json = ? WHERE id = ?',
            [jsonEncode(data), recipient],
          );
          return http.Response('', 503);
        };
        final out = await confirm.run(await request(recipient), signature());
        expect(out, isA<HandoverSaved>(), reason: 'hosting: $hosting');
        final files = await h.db.select(h.db.files).get();
        expect(files, hasLength(hosting ? 4 : 2));
        expect(files.every((f) => f.status == FileStatus.ready), isTrue);
        expect(await h.db.queueFor('u1'), isEmpty);
        expect(await h.db.select(h.db.attempts).get(), isEmpty);
      }
    });

    test('without a hub, a family collected elsewhere since it was opened is not queued again', () async {
      h.handler = (_) async {
        await relayed();
        return http.Response('', 503);
      };
      final out = await confirm.run(await request('r2'), signature());
      expect(out, isA<AlreadyCollected>());
      expect(
        jsonDecode((await h.db.queueFor('u1')).single.payloadJson)['type'],
        'scan_denial',
      );
    });
  });

  group('a hub that cannot be reached', () {
    const gone = HubDecision(HubStatus.unreachable, required: true);
    Map<String, dynamic> queued(QueueRow row) =>
        (jsonDecode(row.payloadJson) as Map<String, dynamic>)['collection']
            as Map<String, dynamic>;

    setUp(() => h.offline = true);

    test('where the hub is optional the handover is saved here, without asking anyone', () async {
      relay = (_) async => const HubDecision(HubStatus.unreachable);
      final out = await confirm.run(
        await request('r2'),
        signature(),
        approveBypass: () async => fail('nobody is asked'),
      );
      expect((out as HandoverSaved).online, isFalse);
      final body = queued((await h.db.queueFor('u1')).single);
      expect(body.containsKey('hubBypassBy'), isFalse);
    });

    test('a supervisor approves working without it once per distribution; every handover saved so names them', () async {
      final asked = <Map<String, Object?>>[];
      relay = (body) async {
        asked.add({...body});
        return gone;
      };
      var pins = 0;
      Future<String?> approve() async {
        pins++;
        return 'manager';
      }

      for (final id in ['r1', 'r2']) {
        final out = await confirm.run(
          await request(id),
          signature(),
          approveBypass: approve,
        );
        expect(out, isA<HandoverSaved>(), reason: id);
      }
      expect(pins, 1);
      for (final row in await h.db.queueFor('u1')) {
        expect(queued(row)['hubBypassBy'], 'manager');
      }
      expect(asked, hasLength(2), reason: 'the hub is still tried each time');
      expect(asked.any((b) => b.containsKey('hubBypassBy')), isFalse);
    });

    test('the approval ends when the server answers', () async {
      await h.db.setHubBypass(dId, 'manager');
      h.offline = false;
      h.handler = (_) async => created();
      await confirm.run(await request('r2'), signature());
      expect(body(h.requests.last).containsKey('hubBypassBy'), isFalse);
      expect(await h.db.hubBypass(dId), isNull);
    });

    test('a server that only says "not now" does not end it', () async {
      await h.db.setHubBypass(dId, 'manager');
      relay = (_) async => gone;
      h.offline = false;
      h.handler = (_) async => http.Response('<html>', 502);
      expect(
        await confirm.run(await request('r2'), signature()),
        isA<HandoverSaved>(),
      );
      expect(await h.db.hubBypass(dId), 'manager');
    });

    test(
      'without an approval nothing is saved, and the reason says who can help',
      () async {
        relay = (_) async => gone;
        for (final (approve, code) in <(Future<String?> Function()?, String)>[
          (null, 'hub_unavailable'),
          (() async => null, 'hub_unavailable'),
          (
            () async => throw const ApiError(code: 'pin_missing', status: 403),
            'hub_no_pin',
          ),
          (
            () async => throw const ApiError(code: 'pin_locked', status: 403),
            'pin_locked',
          ),
        ]) {
          final out = await confirm.run(
            await request('r2'),
            signature(),
            approveBypass: approve,
          );
          expect((out as HandoverRefused).error.code, code);
          expect(await h.db.queueFor('u1'), isEmpty);
          expect(await h.db.hubBypass(dId), isNull);
        }
        expect(await h.db.openAttempts('u1'), hasLength(1));
      },
    );

    test(
      'a refusal of the hub keeps its reason and cannot be bypassed',
      () async {
        relay = (_) async => const HubDecision.refused('hub_list_old');
        final out = await confirm.run(
          await request('r2'),
          signature(),
          approveBypass: () async => fail('a PIN does not answer this'),
        );
        expect((out as HandoverRefused).error.code, 'hub_list_old');
        expect(await h.db.queueFor('u1'), isEmpty);
      },
    );
  });

  group('after the hub took handovers (rule 4)', () {
    setUp(() => h.db.setHubUsed(dId, used: true));

    test(
      'the hub is asked first and the server is not needed when it decides',
      () async {
        relay = (body) async =>
            HubDecision(HubStatus.accepted, collectionId: body['id'] as String);
        final out = await confirm.run(await request('r2'), signature());
        expect((out as HandoverSaved).online, isFalse);
        expect(h.requests, isEmpty);
        expect(await h.db.queueFor('u1'), hasLength(1));
      },
    );

    test('a family that collected there is stopped although the server does not know yet', () async {
      relay = (_) async => const HubDecision(
        HubStatus.alreadyCollected,
        collectionId: 'another',
        staff: 'Omar K.',
        station: 'Hall B',
      );
      final out = await confirm.run(await request('r2'), signature());
      expect((out as AlreadyCollected).staffName, 'Omar K.');
      expect(h.requests.where((r) => r.url.path == collectionsPath), isEmpty);
    });

    test('a hub that is gone or cannot judge leaves it to the server, with the same UUID', () async {
      h.handler = (_) async => created();
      for (final (id, answer) in [
        ('r1', const HubDecision(HubStatus.unreachable, required: true)),
        ('r2', const HubDecision.refused('hub_list_old')),
      ]) {
        String? asked;
        relay = (body) async {
          asked = body['id'] as String;
          return answer;
        };
        final out = await confirm.run(
          await request(id),
          signature(),
          approveBypass: () async => fail('the server is there'),
        );
        expect((out as HandoverSaved).online, isTrue);
        expect(body(h.requests.last)['id'], asked);
      }
      expect(await h.db.queueFor('u1'), isEmpty);
    });

    test(
      'with neither, the hub is asked once and the supervisor decides',
      () async {
        h.offline = true;
        var asked = 0;
        relay = (_) async {
          asked++;
          return const HubDecision(HubStatus.unreachable, required: true);
        };
        final out = await confirm.run(
          await request('r2'),
          signature(),
          approveBypass: () async => 'manager',
        );
        expect((out as HandoverSaved).online, isFalse);
        expect(asked, 1);
      },
    );
  });
}
