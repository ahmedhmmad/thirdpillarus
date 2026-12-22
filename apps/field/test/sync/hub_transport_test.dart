import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/sync/hub_transport.dart';
import 'package:bms_field/sync/hub_receiver.dart';
import 'package:bms_field/sync/hub_session.dart';
import 'package:bms_field/sync/hub_identity.dart';
import 'package:bms_field/sync/queue_entry.dart';
import 'package:bms_field/data/db.dart';
import 'package:drift/drift.dart' show Value;
import 'package:drift/native.dart';
import 'package:crypto/crypto.dart';
import 'package:ed25519_edwards/ed25519_edwards.dart' as ed;
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('TLS hub accepts only pinned connections and scoped staff requests', () async {
    final dir = await Directory.systemTemp.createTemp('hub-test-');
    addTearDown(() => dir.delete(recursive: true));
    final tool = Platform.isWindows
        ? r'C:\Program Files\Git\usr\bin\openssl.exe'
        : 'openssl';
    final result = await Process.run(tool, [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=test.invalid',
      '-keyout',
      'test.key',
      '-out',
      'test.pem',
    ], workingDirectory: dir.path);
    expect(result.exitCode, 0);
    final pem = File('${dir.path}/test.pem');
    final der = base64.decode(
      (await pem.readAsLines()).where((s) => !s.startsWith('-')).join(),
    );
    final pin = sha256.convert(der).toString();
    final identity = HubIdentity.fromPem(
      await pem.readAsString(),
      await File('${dir.path}/test.key').readAsString(),
    );
    expect(identity.fingerprint, pin);
    final key = ed.newKeyFromSeed(Uint8List(32));
    const body = 'field-hub-v1.country.dist.user.device.package.1000.2000';
    final token =
        '$body.${base64.encode(ed.sign(key, Uint8List.fromList(utf8.encode(body))))}';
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
              'hubStaff': {'user': 'Worker', 'manager': 'Manager'},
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
    expect(
      (await send(pin, token.replaceFirst('dist', 'other')))['status'],
      'unauthorized',
    );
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
      expect(
        (await send(pin, token, changes: changes))['status'],
        'unavailable',
      );
    }
    expect(await db.select(db.queueItems).get(), isEmpty);
    expect(await send(pin, token), {
      'status': 'accepted',
      'id': '00000000-0000-4000-8000-000000000001',
    });
    expect((await send(pin, token))['status'], 'replay');
    expect(
      (await send(
        pin,
        token,
        changes: {'deviceTime': '2026-12-18T12:00:01Z'},
      ))['status'],
      'conflict',
    );
    final duplicate = await send(
      pin,
      token,
      id: '00000000-0000-4000-8000-000000000002',
    );
    expect(duplicate['status'], 'already_collected');
    expect(duplicate['staff'], 'Worker');
    final moved = {'stationId': 'second', 'otherStationReason': 'Gate closed'};
    for (final invalid in [
      moved,
      {...moved, 'supervisorId': 'user'},
      {...moved, 'supervisorId': 'manager', 'stationId': 'unknown'},
      {...moved, 'supervisorId': 'manager', 'otherStationReason': ' '},
    ]) {
      expect(
        (await send(pin, token, changes: invalid))['status'],
        'unavailable',
      );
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
        changes: {...spouseScan, 'collectedByPersonId': 'head'},
      ))['status'],
      'unavailable',
    );
    now = 1800;
    expect((await send(pin, token))['status'], 'unavailable');
    now = 1500;
    // A primary hub retired for transfer must reject even an otherwise valid replay.
    await db
        .into(db.meta)
        .insert(MetaCompanion.insert(key: 'retired_hub_dist_$pin', value: '1'));
    expect((await send(pin, token))['status'], 'unavailable');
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
    expect((await send(pin, token))['status'], 'unavailable');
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
}
