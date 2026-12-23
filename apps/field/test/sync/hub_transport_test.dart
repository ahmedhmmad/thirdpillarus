import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/sync/hub_transport.dart';
import 'package:bms_field/sync/hub_receiver.dart';
import 'package:bms_field/sync/hub_session.dart';
import 'package:bms_field/sync/queue_entry.dart';
import 'package:bms_field/data/db.dart';
import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;
import 'package:flutter_test/flutter_test.dart';

import '../support/hub_support.dart';

void main() {
  test('TLS hub accepts only pinned connections and scoped staff requests', () async {
    final identity = (await testHubIdentity()).identity;
    final pin = identity.fingerprint;
    final key = ed.newKeyFromSeed(Uint8List(32));
    String scoped(String staff) {
      final body = 'field-hub-v1.country.dist.$staff.device.package.1000.2000';
      return '$body.${base64.encode(ed.sign(key, Uint8List.fromList(utf8.encode(body))))}';
    }

    final token = scoped('user');
    final db = AppDatabase(NativeDatabase.memory());
    var now = 1500;
    const leadBody = 'field-hub-v1.country.dist.manager.hub.local.1000.1800';
    final leadToken =
        '$leadBody.${base64.encode(ed.sign(key, Uint8List.fromList(utf8.encode(leadBody))))}';
    addTearDown(db.close);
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
              'hubToken': leadToken,
              'hub': {'deviceId': 'hub', 'fingerprint': pin},
              'hubStaff': {
                'user': 'Worker',
                'manager': 'Manager',
                'colleague': 'Colleague',
              },
              'fieldPolicy': {'supervisorPinRequired': true},
              'hubApprovals': [
                {'deviceId': 'device', 'supervisorId': 'manager'},
              ],
            }),
            headerJson: '{"id":"dist","status":"scheduled","stations":[{"id":"gate","name":"Gate"},{"id":"second","name":"Second"}]}',
          ),
        );
    await db
        .into(db.recipients)
        .insert(
          RecipientsCompanion.insert(
            id: 'recipient',
            packageId: 'local',
            stationId: 'gate',
            dataJson: jsonEncode({
              'id': 'recipient',
              'status': 'waiting',
              'stationId': 'gate',
              'people': [
                {'id': 'head', 'role': 'head', 'mayCollect': true},
                {'id': 'spouse', 'role': 'spouse', 'mayCollect': true},
              ],
              'tokenHashes': [
                {
                  'hash': 'a' * 64,
                  'kind': 'digital',
                  'holder': {'personId': 'spouse'},
                },
              ],
            }),
          ),
        );
    await db
        .into(db.people)
        .insert(
          PeopleCompanion.insert(
            id: 'head',
            recipientId: 'recipient',
            name: 'Example',
          ),
        );
    await db
        .into(db.people)
        .insert(
          PeopleCompanion.insert(
            id: 'spouse',
            recipientId: 'recipient',
            name: 'Example Two',
          ),
        );
    await db
        .into(db.tokenHashes)
        .insert(
          TokenHashesCompanion.insert(
            hash: 'a' * 64,
            recipientId: 'recipient',
            kind: 'digital',
            distributionId: 'dist',
          ),
        );
    final receiver = HubReceiver(
      db,
      managerId: 'manager',
      deviceId: 'hub',
      packageId: 'local',
      publicKey: base64.encode(ed.public(key).bytes),
      clock: () => DateTime.fromMillisecondsSinceEpoch(now),
      countryId: 'country',
      distributionId: 'dist',
    );
    final sync = HubSession(pull: (_) {})
      ..start('country', const Duration(minutes: 1));
    addTearDown(sync.stop);
    final port = await receiver.listen(
      sync,
      address: InternetAddress.loopbackIPv4,
      identity: identity,
    );
    expect(port, isNotNull);
    Future<Map<String, dynamic>> send(
      String fingerprint,
      String credential, {
      String id = '00000000-0000-4000-8000-000000000001',
      Map<String, dynamic> changes = const {},
    }) => sendToHub(
      address: InternetAddress.loopbackIPv4,
      port: port!,
      fingerprint: fingerprint,
      token: credential,
      collection: {
        'deviceId': 'device',
        'id': id,
        'recipientId': 'recipient',
        'mode': 'offline',
        'method': 'manual',
        'deviceTime': '2026-12-18T12:00:00Z',
        'identityChecked': true,
        'stationId': 'gate',
        'collectedByPersonId': 'head',
        ...changes,
      },
    );
    await expectLater(send('0' * 64, token), throwsA(isA<IOException>()));
    expect(await send(pin, token.replaceFirst('dist', 'other')), {
      'status': 'refused',
      'code': 'hub_list_old',
      'pending': 0,
    });
    // A check records nothing.
    Future<Map<String, dynamic>> check() => sendToHub(
      address: InternetAddress.loopbackIPv4,
      port: port!,
      fingerprint: pin,
      token: token,
      check: {'recipientId': 'recipient'},
    );
    expect(await check(), {'status': 'waiting', 'pending': 0});
    expect(await db.select(db.queueItems).get(), isEmpty);
    for (final changes in [
      {'id': 'event'},
      {'receipt': 'invalid'},
      {
        'files': [
          {'kind': 'signature', 'size': -1},
        ],
      },
      {'deviceTime': '2026-02-31T12:00:00Z'},
    ]) {
      final answer = await send(pin, token, changes: changes);
      expect(answer['status'], 'refused');
      expect(answer['code'], 'hub_record_invalid');
    }
    expect(await db.select(db.queueItems).get(), isEmpty);
    expect(await send(pin, token), {
      'status': 'accepted',
      'id': '00000000-0000-4000-8000-000000000001',
      'pending': 1,
    });
    expect((await send(pin, token))['status'], 'replay');
    expect(await check(), {
      'status': 'already_collected',
      'id': '00000000-0000-4000-8000-000000000001',
      'staff': 'Worker',
      'at': '2026-12-18T12:00:00Z',
      'station': 'Gate',
      'pending': 1,
    });
    // The same handover sent again is a replay even if the phone built it a little differently.
    for (final changes in [
      {'deviceTime': '2026-12-18T12:00:01Z'},
      {'method': 'scan', 'tokenHash': 'b' * 64},
      {'stationId': 'unknown'},
    ]) {
      expect((await send(pin, token, changes: changes))['status'], 'replay');
    }
    final duplicate = await send(
      pin,
      token,
      id: '00000000-0000-4000-8000-000000000002',
    );
    expect(duplicate['status'], 'already_collected');
    expect(duplicate['staff'], 'Worker');
    expect(duplicate['station'], 'Gate');
    expect(duplicate['at'], '2026-12-18T12:00:00Z');
    expect(
      duplicate['id'],
      '00000000-0000-4000-8000-000000000001',
      reason: 'the recorded handover, so its own phone knows it is a success',
    );
    final moved = {'stationId': 'second', 'otherStationReason': 'Gate closed'};
    for (final (invalid, code) in [
      (moved, 'hub_supervisor_unknown'),
      ({...moved, 'supervisorId': 'user'}, 'hub_supervisor_unknown'),
      (
        {...moved, 'supervisorId': 'manager', 'stationId': 'unknown'},
        'hub_list_old',
      ),
      (
        {...moved, 'supervisorId': 'manager', 'otherStationReason': ' '},
        'hub_record_invalid',
      ),
    ]) {
      final answer = await send(
        pin,
        token,
        id: '00000000-0000-4000-8000-000000000005',
        changes: invalid,
      );
      expect(answer['status'], 'refused');
      expect(answer['code'], code);
    }
    expect(
      (await send(
        pin,
        token,
        id: '00000000-0000-4000-8000-000000000004',
        changes: {...moved, 'supervisorId': 'manager'},
      ))['status'],
      'already_collected',
    );
    final spouseScan = {
      'method': 'scan',
      'tokenHash': 'a' * 64,
      'collectedByPersonId': 'spouse',
    };
    expect(
      (await send(
        pin,
        token,
        id: '00000000-0000-4000-8000-000000000003',
        changes: spouseScan,
      ))['status'],
      'already_collected',
    );
    expect(
      (await send(
        pin,
        token,
        id: '00000000-0000-4000-8000-000000000005',
        changes: {...spouseScan, 'collectedByPersonId': 'head'},
      ))['code'],
      'hub_card_not_valid',
    );
    // Another staff member cannot claim a recorded handover as their own.
    final colleague = scoped('colleague');
    expect((await send(pin, colleague))['code'], 'hub_record_invalid');
    // The hub's own credential ended (with the five minutes two clocks may differ).
    now = 1800 + 300000 - 1;
    expect((await send(pin, token))['status'], 'replay');
    now = 1800 + 300000;
    expect((await send(pin, token))['code'], 'hub_credential_expired');
    now = 1500;
    // A primary hub retired for transfer must reject even an otherwise valid replay.
    await db
        .into(db.meta)
        .insert(MetaCompanion.insert(key: 'retired_hub_dist_$pin', value: '1'));
    expect((await send(pin, token))['code'], 'hub_list_old');
    await (db.delete(
      db.meta,
    )..where((t) => t.key.equals('retired_hub_dist_$pin'))).go();
    await db.saveSession(
      userId: 'replacement',
      name: 'Other',
      token: 'test',
      countryId: 'country',
      leadCountryIds: ['country'],
    );
    expect((await send(pin, token))['code'], 'hub_list_old');
    final row = await db.select(db.queueItems).getSingle();
    expect(row.ownerUserId, 'user');
    expect(QueueEntry.fromRow(row).toSyncItem()?['type'], 'hub_collection');
    await sync.stop();
    await expectLater(send(pin, token), throwsA(isA<IOException>()));
    sync.start('country', const Duration(minutes: 1));
    expect(
      await receiver.listen(
        sync,
        address: InternetAddress.loopbackIPv4,
        identity: identity,
      ),
      isNull,
    );
  });

  group('connections', () {
    late HubServer server;
    late String pin;
    final answered = <String>[];
    var stopped = 0;

    setUp(() async {
      answered.clear();
      stopped = 0;
      final identity = (await testHubIdentity()).identity;
      pin = identity.fingerprint;
      server = await HubServer.bind(
        address: InternetAddress.loopbackIPv4,
        context: identity.context,
        countryId: 'country',
        distributionId: 'dist',
        publicKey: hubPublicKey,
        clock: DateTime.now,
        handle: (r) async => {'status': 'waiting', 'pending': 0},
        refuse: (code) async {
          answered.add(code);
          return {'status': 'refused', 'code': code, 'pending': 0};
        },
        onStopped: () => stopped++,
      );
    });
    tearDown(() => server.close());

    Future<Map<String, dynamic>> ask(String token) => sendToHub(
      address: InternetAddress.loopbackIPv4,
      port: server.port,
      fingerprint: pin,
      token: token,
      check: const {},
    );
    String credential(Duration issued, Duration expires) => hubToken(
      issued: DateTime.now().add(issued),
      expires: DateTime.now().add(expires),
    );

    test(
      'one address cannot fill the hub with connections that never start TLS',
      () async {
        final idle = <Socket>[];
        var dropped = 0;
        for (var i = 0; i < HubServer.maxPerAddress + 3; i++) {
          final socket = await Socket.connect(
            InternetAddress.loopbackIPv4,
            server.port,
          );
          socket.listen(
            (_) {},
            onDone: () => dropped++,
            onError: (Object _) => dropped++,
            cancelOnError: true,
          );
          socket.done.ignore();
          idle.add(socket);
        }
        await Future<void>.delayed(const Duration(milliseconds: 300));
        expect(dropped, 3, reason: 'only the ones over the limit');
        // They give their places back when they go away.
        for (final socket in idle) {
          socket.destroy();
        }
        await Future<void>.delayed(const Duration(milliseconds: 300));
        expect(
          (await ask(
            credential(const Duration(minutes: -1), const Duration(hours: 1)),
          ))['status'],
          'waiting',
        );
      },
    );

    test('a credential that ended, or starts later by this clock, is refused with that reason', () async {
      expect(
        (await ask(
          credential(const Duration(hours: -2), const Duration(hours: -1)),
        ))['code'],
        'hub_credential_expired',
      );
      expect(
        (await ask(
          credential(const Duration(hours: 1), const Duration(hours: 2)),
        ))['code'],
        'hub_clock_wrong',
      );
      // Within five minutes on either side the two clocks may disagree.
      for (final token in [
        credential(const Duration(hours: -2), const Duration(minutes: -4)),
        credential(const Duration(minutes: 4), const Duration(hours: 2)),
      ]) {
        expect((await ask(token))['status'], 'waiting');
      }
    });

    test('being closed on purpose is not reported as stopping', () async {
      await server.close();
      await Future<void>.delayed(const Duration(milliseconds: 50));
      expect(stopped, 0);
    });
  });
}
