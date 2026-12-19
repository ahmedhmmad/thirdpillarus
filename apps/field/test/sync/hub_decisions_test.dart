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
        collection: {
          'id': id,
          'recipientId': 'recipient',
          'deviceTime': '2026-12-18T12:00:00Z',
        },
        persist: () async {
          await db.enqueue(
            ownerUserId: staff,
            payloadJson: jsonEncode({
              'type': 'collection',
              'distributionId': 'dist',
              'staffName': staff,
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
      expect((await confirm('a', 'one')).status, HubStatus.replay);
      expect((await confirm('a', 'two')).status, HubStatus.conflict);
      expect(await db.select(db.queueItems).get(), hasLength(1));
    },
  );

  test('an interrupted write rolls back before the next decision', () async {
    await expectLater(confirm('a', 'one', fail: true), throwsStateError);
    expect(await db.select(db.queueItems).get(), isEmpty);
    expect((await confirm('b', 'two')).status, HubStatus.accepted);
  });
}
