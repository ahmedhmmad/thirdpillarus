import 'dart:convert';
import 'dart:typed_data';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/sync/hub_receiver.dart';
import 'package:bms_field/sync/hub_transport.dart';
import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;
import 'package:flutter_test/flutter_test.dart';

/// What the hub phone decides about a relayed handover, without the network (see hub_transport_test.dart for that).
void main() {
  late AppDatabase db;
  late HubReceiver receiver;
  final key = ed.newKeyFromSeed(Uint8List(32));
  final card = 'a' * 64;

  String token(String staff, String device, String package) {
    final body = 'field-hub-v1.country.dist.$staff.$device.$package.1000.2000';
    return '$body.${base64.encode(ed.sign(key, Uint8List.fromList(utf8.encode(body))))}';
  }

  String uuid(int n) =>
      '00000000-0000-4000-8000-${n.toString().padLeft(12, '0')}';

  Future<void> addPerson(String recipient, String person) async {
    await db
        .into(db.recipients)
        .insert(
          RecipientsCompanion.insert(
            id: recipient,
            packageId: 'local',
            stationId: 'gate',
            dataJson: jsonEncode({
              'id': recipient,
              'status': 'waiting',
              'stationId': 'gate',
              'people': [
                {'id': person, 'role': 'head', 'mayCollect': true},
              ],
              'tokenHashes': [
                {'hash': card, 'kind': 'family'},
              ],
            }),
          ),
        );
    await db
        .into(db.people)
        .insert(
          PeopleCompanion.insert(
            id: person,
            recipientId: recipient,
            name: person,
          ),
        );
    await db
        .into(db.tokenHashes)
        .insert(
          TokenHashesCompanion.insert(
            hash: card,
            recipientId: recipient,
            kind: 'family',
            distributionId: 'dist',
          ),
        );
  }

  var sentOn = 0;

  setUp(() async {
    sentOn = 0;
    db = AppDatabase(NativeDatabase.memory());
    await db.saveSession(
      userId: 'manager',
      name: 'Manager',
      token: 'test',
      countryId: 'country',
      leadCountryIds: ['country'],
    );
    await db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: 'local',
            activatedAt: Value(DateTime.utc(2026)),
            manifestJson: jsonEncode({
              'hubToken': token('manager', 'hub', 'local'),
              'hub': {'deviceId': 'hub', 'fingerprint': 'f' * 64},
              'hubStaff': {'user': 'Worker', 'manager': 'Manager'},
              'fieldPolicy': {'supervisorPinRequired': true},
            }),
            headerJson: jsonEncode({
              'id': 'dist',
              'status': 'scheduled',
              'unit': 'person',
              'stations': [
                {'id': 'gate', 'name': 'Gate'},
              ],
            }),
          ),
        );
    await addPerson('r1', 'p1');
    await addPerson('r2', 'p2');
    receiver = HubReceiver(
      db,
      managerId: 'manager',
      deviceId: 'hub',
      packageId: 'local',
      publicKey: base64.encode(ed.public(key).bytes),
      clock: () => DateTime.fromMillisecondsSinceEpoch(1500),
      countryId: 'country',
      distributionId: 'dist',
      onAccepted: () => sentOn++,
    );
  });
  tearDown(() => db.close());

  Future<Map<String, dynamic>> relay(
    int id,
    String recipient,
    String person, {
    String? station = 'gate',
  }) => receiver.receive(
    HubRequest(
      token('user', 'device', 'package'),
      'user',
      'device',
      'package',
      {
        'deviceId': 'device',
        'id': uuid(id),
        'recipientId': recipient,
        'mode': 'offline',
        'method': 'scan',
        'tokenHash': card,
        'deviceTime': '2026-12-18T12:00:00Z',
        'identityChecked': true,
        'stationId': ?station,
        'collectedByPersonId': person,
      },
    ),
  );

  test('each person of a per-person distribution collects once under one family card', () async {
    expect((await relay(2, 'r2', 'p2'))['status'], 'accepted');
    expect((await relay(1, 'r1', 'p1'))['status'], 'accepted');
    final again = await relay(3, 'r2', 'p2');
    expect(again['status'], 'already_collected');
    expect(again['id'], uuid(2));
    expect(await db.select(db.queueItems).get(), hasLength(2));
  });

  test('a family the host is saving online is not given to another phone meanwhile', () async {
    Future<void> attempt(int id, {bool answered = false}) => db
        .into(db.attempts)
        .insertOnConflictUpdate(
          AttemptsCompanion.insert(
            collectionId: uuid(id),
            distributionId: 'dist',
            recipientId: 'r1',
            ownerUserId: 'manager',
            countryId: 'country',
            bodyJson: '{}',
            createdAt: DateTime.utc(2026),
            answered: Value(answered),
          ),
        );
    await attempt(9);
    expect(await relay(1, 'r1', 'p1'), {
      'status': 'refused',
      'code': 'hub_family_open',
      'pending': 0,
    });
    expect(await db.select(db.queueItems).get(), isEmpty);
    expect((await relay(2, 'r2', 'p2'))['status'], 'accepted');
    // The server said no to the host for good.
    await attempt(9, answered: true);
    expect((await relay(1, 'r1', 'p1'))['status'], 'accepted');
    // Already collected is the better answer than "being saved".
    await attempt(8);
    expect((await relay(3, 'r1', 'p1'))['status'], 'already_collected');
    expect((await relay(1, 'r1', 'p1'))['status'], 'replay');
  });

  test('a card of another family is refused for this recipient', () async {
    await (db.delete(
      db.tokenHashes,
    )..where((t) => t.recipientId.equals('r2'))).go();
    expect(await relay(2, 'r2', 'p2'), {
      'status': 'refused',
      'code': 'hub_card_not_valid',
      'pending': 0,
    });
    expect(await db.select(db.queueItems).get(), isEmpty);
  });

  test('without a station the family’s own station is meant', () async {
    expect((await relay(1, 'r1', 'p1', station: null))['status'], 'accepted');
    final row = await db.select(db.queueItems).getSingle();
    expect(jsonDecode(row.payloadJson)['stationName'], 'Gate');
  });

  test(
    'a recorded handover stays accepted after its card was revoked',
    () async {
      expect((await relay(1, 'r1', 'p1'))['status'], 'accepted');
      await db
          .update(db.tokenHashes)
          .write(const TokenHashesCompanion(revoked: Value(true)));
      expect((await relay(1, 'r1', 'p1'))['status'], 'replay');
      expect((await relay(2, 'r2', 'p2'))['code'], 'hub_card_not_valid');
    },
  );

  Future<Map<String, dynamic>> check([
    String? recipient,
    String user = 'user',
  ]) => receiver.receive(
    HubRequest(token(user, 'device', 'package'), user, 'device', 'package', {
      'recipientId': ?recipient,
    }, check: true),
  );

  test('every answer says how much the hub still has to send, and each accepted handover is sent on at once', () async {
    expect((await relay(1, 'r1', 'p1'))['pending'], 1);
    expect((await relay(2, 'r2', 'p2'))['pending'], 2);
    expect(sentOn, 2);
    expect((await relay(1, 'r1', 'p1'))['status'], 'replay');
    expect((await relay(3, 'r1', 'p1'))['pending'], 2);
    expect(sentOn, 2, reason: 'nothing new to send');
    await db
        .update(db.queueItems)
        .write(const QueueItemsCompanion(status: Value(QueueStatus.sent)));
    expect(await check(), {'status': 'waiting', 'pending': 0});
  });

  test('a family stays collected here when the server refuses the relayed handover', () async {
    await relay(1, 'r1', 'p1');
    await db
        .update(db.queueItems)
        .write(const QueueItemsCompanion(status: Value(QueueStatus.rejected)));
    final again = await relay(2, 'r1', 'p1');
    expect(again['status'], 'already_collected');
    expect((again['id'], again['staff']), (uuid(1), 'Worker'));
    expect((await check('r1'))['status'], 'already_collected');
  });

  test('a check says who collected and records nothing', () async {
    expect((await check('r1'))['status'], 'waiting');
    await relay(1, 'r1', 'p1');
    expect(await check('r1'), {
      'status': 'already_collected',
      'id': uuid(1),
      'staff': 'Worker',
      'at': '2026-12-18T12:00:00Z',
      'station': 'Gate',
      'pending': 1,
    });
    expect((await check('r2'))['status'], 'waiting');
    expect((await check('unknown'))['code'], 'hub_list_old');
    expect(await db.select(db.queueItems).get(), hasLength(1));
  });

  Future<void> manifest(Map<String, Object?> changes) async {
    final row = await db.select(db.distributions).getSingle();
    await db
        .update(db.distributions)
        .write(
          DistributionsCompanion(
            manifestJson: Value(
              jsonEncode({...jsonDecode(row.manifestJson) as Map, ...changes}),
            ),
          ),
        );
  }

  test('each refusal has its reason', () async {
    expect((await check('r1', 'stranger'))['code'], 'hub_not_assigned');
    await manifest({'hubToken': null});
    expect((await relay(1, 'r1', 'p1'))['code'], 'hub_credential_expired');
    await manifest({
      'hubToken': token('manager', 'hub', 'local'),
      'hub': {'deviceId': 'new hub', 'fingerprint': 'e' * 64},
    });
    expect((await relay(1, 'r1', 'p1'))['code'], 'hub_list_old');
    // Told that another phone is the hub now: it must not start again from its own old list.
    await manifest({
      'hub': {'deviceId': 'hub', 'fingerprint': 'f' * 64},
      'hubChanged': true,
    });
    expect((await relay(1, 'r1', 'p1'))['code'], 'hub_list_old');
    expect((await check('r1'))['code'], 'hub_list_old');
    expect(await db.select(db.queueItems).get(), isEmpty);
    expect(sentOn, 0);
  });

  test(
    'a closed distribution takes no more handovers through the hub',
    () async {
      await db.customStatement(
        "UPDATE distributions SET header_json = replace(header_json, 'scheduled', 'closed')",
      );
      expect((await relay(1, 'r1', 'p1'))['code'], 'distribution_closed');
    },
  );
}
