import 'dart:convert';
import 'dart:io';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/scan/classify.dart';
import 'package:bms_field/scan/token.dart';
import 'package:drift/drift.dart' show Value, Variable, driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

ScanFacts factsOf(Map<String, dynamic> j) {
  final d = j['distribution'] as Map<String, dynamic>;
  final r = j['recipient'] as Map<String, dynamic>?;
  return ScanFacts(
    tokenHash: j['tokenHash'] as String,
    tokenKind: j['tokenKind'] as String?,
    tokenRevoked: j['tokenRevoked'] as bool?,
    tokenDistributionId: j['tokenDistributionId'] as String?,
    distribution: DistributionFacts(
      id: d['id'] as String,
      status: d['status'] as String,
      unit: d['unit'] as String,
    ),
    recipient: r == null
        ? null
        : RecipientFacts(
            id: r['id'] as String,
            stationId: r['stationId'] as String,
            status: r['status'] as String,
            fundRule: r['fundRule'] as String,
            eligibleForFund: r['eligibleForFund'] as bool,
          ),
    scannedStationId: j['scannedStationId'] as String?,
  );
}

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  group('golden vectors (packages/shared/src/scan-vectors.json)', () {
    final list = jsonDecode(
      File('../../packages/shared/src/scan-vectors.json').readAsStringSync(),
    ) as List;
    test('cover every result code', () {
      expect(
        {for (final v in list) (v['expected'] as Map)['result']},
        {
          'on_list',
          'on_list_other_station',
          'not_on_list',
          'already_collected',
          'revoked',
          'not_valid_for_distribution',
          'not_eligible_for_fund',
          'unknown_token',
        },
      );
    });
    for (final v in list) {
      test(v['name'] as String, () {
        final got = classifyScan(factsOf(v['facts'] as Map<String, dynamic>));
        final want = v['expected'] as Map<String, dynamic>;
        expect(got.result, want['result']);
        expect(got.recipientId, want['recipientId']);
      });
    }
  });

  test('decideFund follows the rule', () {
    expect(decideFund('zakat_only', false), isNull);
    expect(decideFund('zakat_only', true), 'zakat');
    expect(decideFund('zakat_and_sadaqah', false), 'sadaqah');
    expect(decideFund('zakat_and_sadaqah', true), 'zakat');
    expect(decideFund('sadaqah_only', true), 'sadaqah');
    expect(decideFund('sadaqah_only', false), 'sadaqah');
  });

  test('extractToken takes the raw token or the last path segment', () {
    expect(extractToken('tp1.abc'), 'tp1.abc');
    expect(extractToken('  tp1.abc\n'), 'tp1.abc');
    expect(extractToken('https://x.example/id/tp1.abc'), 'tp1.abc');
    expect(extractToken('https://x.example/id/tp1.abc/?a=1#b'), 'tp1.abc');
  });

  test('hashToken is the SHA-256 hex the API computes', () {
    expect(
      hashToken('tp1.abc'),
      '1f146c52a1e1eea133582ae0b78af78e7ee1213efe8a23331e3e54a6981c2e55',
    );
  });

  group('ScanFacts.fromLocal', () {
    late AppDatabase db;
    const dist = 'd1';
    final h = hashToken('tp1.fam');
    final hd = hashToken('tp1.dist');

    Future<void> addRecipient(
      String id,
      String station,
      Map<String, Object?> data,
    ) => db
        .into(db.recipients)
        .insert(
          RecipientsCompanion.insert(
            id: id,
            packageId: 'p1',
            stationId: station,
            dataJson: jsonEncode({
              'id': id,
              'eligibleForFund': true,
              'fundRule': 'zakat_only',
              ...data,
            }),
          ),
        );

    setUp(() async {
      db = AppDatabase(NativeDatabase.memory());
      await db
          .into(db.distributions)
          .insert(
            DistributionsCompanion.insert(
              packageId: 'p1',
              headerJson: jsonEncode({
                'id': dist,
                'status': 'scheduled',
                'unit': 'household',
                'fundRule': 'zakat_only',
              }),
              manifestJson: '{}',
              activatedAt: Value(DateTime.utc(2026, 12, 20)),
            ),
          );
      await addRecipient('r1', 's1', {'status': 'waiting'});
      await db
          .into(db.tokenHashes)
          .insert(
            TokenHashesCompanion.insert(
              hash: h,
              recipientId: 'r1',
              kind: 'family',
              distributionId: dist,
            ),
          );
      await db
          .into(db.tokenHashes)
          .insert(
            TokenHashesCompanion.insert(
              hash: hd,
              recipientId: 'r1',
              kind: 'distribution',
              distributionId: dist,
            ),
          );
    });
    tearDown(() => db.close());

    Future<ScanResult> scan(String hash, [String? station = 's1']) async =>
        classifyScan(await ScanFacts.fromLocal(db, dist, hash, station));

    test('a listed family at its station is on the list', () async {
      final r = await scan(h);
      expect(r.result, 'on_list');
      expect(r.recipientId, 'r1');
    });

    test('a digital ID classifies exactly like a family card', () async {
      final hdig = hashToken('tp1.digital');
      await db
          .into(db.tokenHashes)
          .insert(
            TokenHashesCompanion.insert(
              hash: hdig,
              recipientId: 'r1',
              kind: 'digital',
              distributionId: dist,
            ),
          );
      expect((await scan(hdig)).result, 'on_list');
      await (db.update(db.tokenHashes)..where((t) => t.hash.equals(hdig)))
          .write(const TokenHashesCompanion(revoked: Value(true)));
      expect((await scan(hdig)).result, 'revoked');
      // the family card of the same household still works
      expect((await scan(h)).result, 'on_list');
    });

    test('an unknown hash is unknown', () async {
      expect((await scan(hashToken('nope'))).result, 'unknown_token');
    });

    test('nothing is usable before activation', () async {
      await (db.update(db.distributions))
          .write(const DistributionsCompanion(activatedAt: Value(null)));
      expect((await scan(h)).result, 'unknown_token');
    });

    test('a revoked hash is revoked', () async {
      await (db.update(db.tokenHashes))
          .write(const TokenHashesCompanion(revoked: Value(true)));
      expect((await scan(h)).result, 'revoked');
    });

    test('a distribution token of another distribution is not valid', () async {
      await (db.update(db.tokenHashes)..where((t) => t.hash.equals(hd))).write(
        const TokenHashesCompanion(distributionId: Value('other')),
      );
      expect((await scan(hd)).result, 'not_valid_for_distribution');
    });

    test('a closed distribution token is not valid', () async {
      await (db.update(db.distributions)).write(
        DistributionsCompanion(
          headerJson: Value(jsonEncode({'id': dist, 'status': 'closed'})),
        ),
      );
      expect((await scan(hd)).result, 'not_valid_for_distribution');
    });

    test('collected and removed recipients', () async {
      await db.customUpdate(
        "UPDATE recipients SET data_json = json_set(data_json, '\$.status', 'collected', '\$.collectedAt', 't')",
        updates: {db.recipients},
      );
      expect((await scan(h)).result, 'already_collected');
      await db.customUpdate(
        "UPDATE recipients SET data_json = json_set(data_json, '\$.status', 'removed')",
        updates: {db.recipients},
      );
      expect((await scan(h)).result, 'not_on_list');
    });

    test('another station and no station', () async {
      expect((await scan(h, 's2')).result, 'on_list_other_station');
      expect((await scan(h, null)).result, 'on_list');
    });

    test('zakat_only with an ineligible recipient is blocked', () async {
      await db.customUpdate(
        "UPDATE recipients SET data_json = json_set(data_json, '\$.eligibleForFund', json('false'))",
        updates: {db.recipients},
      );
      expect((await scan(h)).result, 'not_eligible_for_fund');
    });

    test(
      'a handover on this phone not yet synced counts as collected',
      () async {
        await db.enqueue(
          payloadJson: jsonEncode({
            'type': 'collection',
            'distributionId': dist,
            'collection': {'recipientId': 'r1', 'stationId': 's1'},
          }),
          ownerUserId: 'u1',
        );
        expect((await scan(h)).result, 'already_collected');
      },
    );

    test('a handover on this phone counts whatever the list says, until the server undid it', () async {
      final id = await db.enqueue(
        payloadJson: jsonEncode({
          'type': 'collection',
          'distributionId': dist,
          'collection': {'id': 'mine', 'recipientId': 'r1'},
        }),
        ownerUserId: 'u1',
      );
      for (final status in ['absent', 'denied']) {
        await db.customStatement(
          "UPDATE recipients SET data_json = json_set(data_json, '\$.status', '$status') WHERE id = 'r1'",
        );
        expect((await scan(h)).result, 'already_collected', reason: status);
      }
      expect(
        (await ScanFacts.factsForRecipient(db, dist, 'r1'))!.collectionId,
        'mine',
      );
      await db.customStatement(
        "UPDATE queue SET status = 'sent', result_json = '{\"result\":\"accepted\",\"reversed\":true}' WHERE id = $id",
      );
      expect((await scan(h)).result, 'on_list');
    });

    test(
      'a rejected or other-distribution queue item does not count',
      () async {
        final id = await db.enqueue(
          payloadJson: jsonEncode({
            'type': 'collection',
            'distributionId': dist,
            'collection': {'recipientId': 'r1'},
          }),
          ownerUserId: 'u1',
        );
        await db.setQueueStatus(id, QueueStatus.rejected);
        await db.enqueue(
          payloadJson: jsonEncode({
            'type': 'collection',
            'distributionId': 'other',
            'collection': {'recipientId': 'r1'},
          }),
          ownerUserId: 'u1',
        );
        await db.enqueue(payloadJson: 'not json', ownerUserId: 'u1');
        expect((await scan(h)).result, 'on_list');
      },
    );

    group('children sharing one family hash (person distribution)', () {
      Future<void> addChild(String id, String status) async {
        await addRecipient(id, 's1', {'status': status});
        await db
            .into(db.tokenHashes)
            .insert(
              TokenHashesCompanion.insert(
                hash: h,
                recipientId: id,
                kind: 'family',
                distributionId: dist,
              ),
            );
      }

      Future<void> setStatus(String id, String status) => db.customUpdate(
        "UPDATE recipients SET data_json = json_set(data_json, '\$.status', ?, '\$.collectedAt', 't1', '\$.collectedStation', 'Hall', '\$.collectedBy', 'Sara') WHERE id = ?",
        variables: [Variable.withString(status), Variable.withString(id)],
        updates: {db.recipients},
      );

      Future<void> queue(String id) => db.enqueue(
        payloadJson: jsonEncode({
          'type': 'collection',
          'distributionId': dist,
          'stationName': 'Gate',
          'staffName': 'Omar',
          'collection': {
            'recipientId': id,
            'deviceTime': '2026-12-20T10:00:00Z',
          },
        }),
        ownerUserId: 'u1',
      );

      setUp(() async {
        // r1 (from the outer setUp) is child A; its second token row is not needed here.
        await addChild('r2', 'waiting');
      });

      test('A collected, B waiting: B is picked', () async {
        await setStatus('r1', 'collected');
        final r = await scan(h);
        expect(r.result, 'on_list');
        expect(r.recipientId, 'r2');
      });

      test('A queued locally, B waiting: B is picked', () async {
        await queue('r1');
        final r = await scan(h);
        expect(r.result, 'on_list');
        expect(r.recipientId, 'r2');
      });

      test('both collected: already_collected', () async {
        await setStatus('r1', 'collected');
        await setStatus('r2', 'collected');
        expect((await scan(h)).result, 'already_collected');
      });

      test(
        'both waiting: the lowest id, as the server breaks the tie',
        () async {
          expect((await scan(h)).recipientId, 'r1');
        },
      );

      test(
        'collected details come from data_json, else from the queue',
        () async {
          await setStatus('r1', 'collected');
          await queue('r2');
          var f = await ScanFacts.fromLocal(db, dist, h, 's1');
          expect(f.recipient!.id, 'r1');
          expect(f.recipient!.collectedAt, 't1');
          expect(f.recipient!.collectedStation, 'Hall');
          expect(f.recipient!.collectedBy, 'Sara');
          await setStatus('r1', 'waiting');
          await db.customUpdate(
            "UPDATE recipients SET data_json = json_remove(data_json, '\$.collectedAt', '\$.collectedStation', '\$.collectedBy') WHERE id = 'r1'",
            updates: {db.recipients},
          );
          await queue('r1');
          f = await ScanFacts.fromLocal(db, dist, h, 's1');
          // both queued now: all collected, lowest id
          expect(f.recipient!.id, 'r1');
          expect(f.recipient!.collectedAt, '2026-12-20T10:00:00Z');
          expect(f.recipient!.collectedStation, 'Gate');
          expect(f.recipient!.collectedBy, 'Omar');
        },
      );
    });
  });
}
