import 'dart:convert';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/sync/hub_decisions.dart';
import 'package:bms_field/sync/queue_entry.dart';
import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  late AppDatabase db;
  setUp(() async {
    db = AppDatabase(NativeDatabase.memory());
    await db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: 'pkg',
            headerJson: '{"id":"dist","status":"scheduled"}',
            manifestJson: '{}',
            activatedAt: Value(DateTime.utc(2026)),
          ),
        );
    await db
        .into(db.recipients)
        .insert(
          RecipientsCompanion.insert(
            id: 'recipient',
            packageId: 'pkg',
            stationId: 'gate',
            dataJson: '{"status":"waiting","householdId":"family"}',
          ),
        );
  });
  tearDown(() => db.close());

  test(
    'a relay keeps its scope and cannot become a local collection',
    () async {
      const payload = {
        'type': 'collection',
        'distributionId': 'dist',
        'countryId': 'country',
        'staffName': 'Example',
        'collection': {'id': 'event', 'recipientId': 'recipient'},
        'relay': {'staffId': 'user', 'packageId': 'pkg', 'token': 'test'},
      };
      await db.enqueue(ownerUserId: 'user', payloadJson: jsonEncode(payload));
      final row = await db.select(db.queueItems).getSingle();
      expect(QueueEntry.fromRow(row).toSyncItem(), {
        'type': 'hub_collection',
        'distributionId': 'dist',
        'collection': payload['collection'],
        'relay': payload['relay'],
      });
      final invalid = row.copyWith(
        payloadJson: jsonEncode({...payload, 'relay': null}),
      );
      expect(QueueEntry.fromRow(invalid).toSyncItem(), isNull);
    },
  );

  Future<HubDecision> confirm(String id, String staff, {bool fail = false}) =>
      decideHubCollection(
        db,
        distributionId: 'dist',
        recipientId: 'recipient',
        collectionId: id,
        staffUserId: staff,
        persist: () async {
          await db.enqueue(
            ownerUserId: staff,
            payloadJson: jsonEncode({
              'type': 'collection',
              'distributionId': 'dist',
              'staffName': staff,
              'stationName': 'Gate',
              'collection': {
                'id': id,
                'recipientId': 'recipient',
                'deviceTime': '2026-12-18T12:00:00Z',
              },
            }),
          );
          if (fail) throw StateError('storage failure');
        },
      );

  test(
    'concurrent staff get one decision and one duplicate with who and when',
    () async {
      final results = await Future.wait([
        confirm('a', 'one'),
        confirm('b', 'two'),
      ]);
      expect(results.map((r) => r.status), [
        HubStatus.accepted,
        HubStatus.alreadyCollected,
      ]);
      expect(results.last.staff, 'one');
      expect(results.last.at, '2026-12-18T12:00:00Z');
      expect(results.last.station, 'Gate');
      expect(results.last.collectionId, 'a');
      expect((await confirm('a', 'one')).status, HubStatus.replay);
      final other = await confirm('a', 'two');
      expect(other.status, HubStatus.refused);
      expect(other.code, 'hub_record_invalid');
      expect(await db.select(db.queueItems).get(), hasLength(1));
    },
  );

  Future<void> recipientData(Map<String, Object?> data) =>
      (db.update(db.recipients)..where((t) => t.id.equals('recipient'))).write(
        RecipientsCompanion(
          dataJson: Value(jsonEncode({'householdId': 'family', ...data})),
        ),
      );

  test(
    'a family marked absent or denied may still collect through the hub, once',
    () async {
      for (final status in ['absent', 'denied']) {
        await recipientData({'status': status});
        expect(
          (await confirm('id-$status', 'one')).status,
          HubStatus.accepted,
          reason: status,
        );
        expect(
          (await confirm('other-$status', 'two')).status,
          HubStatus.alreadyCollected,
          reason: 'the queued handover counts whatever the list says: $status',
        );
        await db.delete(db.queueItems).go();
      }
      await recipientData({'status': 'removed'});
      final removed = await confirm('b', 'one');
      expect(removed.status, HubStatus.refused);
      expect(removed.code, 'recipient_not_found');
    },
  );

  test('the answer names the recorded collection when the server told this hub its id', () async {
    await recipientData({
      'status': 'collected',
      'collectedAt': '2026-12-18T10:00:00Z',
      'collectedBy': 'one',
      'collectionId': 'a',
    });
    final answer = await confirm('b', 'two');
    expect(answer.status, HubStatus.alreadyCollected);
    expect(answer.collectionId, 'a');
  });

  test('a refusal on the hub phone itself says the real cause', () async {
    await db.customStatement(
      'UPDATE distributions SET header_json = \'{"id":"dist","status":"closed"}\'',
    );
    final answer = await confirm('a', 'one');
    expect(answer.status, HubStatus.refused);
    expect(answer.code, 'distribution_closed');
  });

  test('an interrupted write rolls back before the next decision', () async {
    await expectLater(confirm('a', 'one', fail: true), throwsStateError);
    expect(await db.select(db.queueItems).get(), isEmpty);
    expect((await confirm('b', 'two')).status, HubStatus.accepted);
  });
}
