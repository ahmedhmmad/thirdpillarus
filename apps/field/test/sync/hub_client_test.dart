import 'dart:convert';
import 'dart:io';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/handover_request.dart';
import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:bms_field/sync/hub_client.dart';
import 'package:bms_field/sync/hub_decisions.dart';
import 'package:bms_field/sync/hub_identity.dart';
import 'package:bms_field/sync/hub_transport.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../support/hub_support.dart';
import '../support/scan_harness.dart';

/// What a scanning phone makes of its hub: a real TLS hub on this computer, found through a faked Wi-Fi gateway.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('us.thirdpillar.field/hub');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  late ScanHarness h;
  late HubIdentity identity;
  late HubServer server;
  late HubClient client;
  late HandoverRequest request;
  String? gateway;
  var online = false;
  final reached = <bool>[];

  /// What the hub answers; throws to say nothing at all.
  late Map<String, dynamic> Function(HubRequest) answer;

  setUpAll(() async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    identity = (await testHubIdentity()).identity;
  });

  String token({
    Duration issued = const Duration(hours: -1),
    Duration expires = const Duration(hours: 1),
    String package = 'pkg-$dId',
  }) => hubToken(
    country: 'c1',
    distribution: dId,
    user: 'u1',
    package: package,
    issued: h.now!.add(issued),
    expires: h.now!.add(expires),
  );

  Future<void> manifest({
    bool required = true,
    Object? hub = 'default',
    String? credential,
    String? state,
    bool changed = false,
  }) => h.db
      .update(h.db.distributions)
      .write(
        DistributionsCompanion(
          manifestJson: Value(
            jsonEncode({
              'fieldPolicy': {'hubRequired': required},
              'hub': hub == 'default'
                  ? {'deviceId': 'hub', 'fingerprint': identity.fingerprint}
                  : hub,
              'hubToken': ?credential,
              'hubState': ?state,
              if (changed) 'hubChanged': true,
            }),
          ),
        ),
      );

  setUp(() async {
    h = ScanHarness(now: DateTime.now());
    gateway = '127.0.0.1';
    online = false;
    reached.clear();
    answer = (r) => {
      'status': 'accepted',
      'id': r.collection['id'],
      'pending': 1,
    };
    messenger.setMockMethodCallHandler(
      channel,
      (call) async => call.method == 'gateway' ? gateway : null,
    );
    await h.seed(
      recipients: [
        recipientJson(id: 'r1', name: 'Fatima Abu Hasan', eligibilityId: 'e1'),
      ],
    );
    await h.db.saveSession(
      userId: 'u1',
      name: 'Amina R.',
      token: 'tok',
      lastOnlineContact: h.now,
      countryId: 'c1',
    );
    server = await HubServer.bind(
      address: InternetAddress.loopbackIPv4,
      context: identity.context,
      countryId: 'c1',
      distributionId: dId,
      publicKey: hubPublicKey,
      clock: () => h.now!,
      handle: (r) async => answer(r),
      refuse: (code) async => {'status': 'refused', 'code': code, 'pending': 0},
    );
    client = HubClient(
      h.db,
      hubPublicKey,
      () => h.now!,
      deviceId: () async => 'device',
      isOnline: () => online,
      onAnswer: reached.add,
      port: server.port,
    );
    final dist = (await DistributionInfo.load(h.db, dId))!;
    request = HandoverRequest(
      distributionId: dId,
      countryId: 'c1',
      recipient: (await RecipientView.local(h.db, dist, 'r1'))!,
      collectedByPersonId: 'p-r1',
      method: 'manual',
      online: false,
      deviceTime: h.now!,
      staffName: 'Amina R.',
      ownerUserId: 'u1',
      stationId: sA,
      stationName: 'Hall A',
    );
    await manifest(credential: token());
  });
  tearDown(() async {
    messenger.setMockMethodCallHandler(channel, null);
    await server.close();
    await h.close();
  });

  Future<HubDecision> send() => client.send(request, {
    'deviceId': 'device',
    'id': 'x',
    'recipientId': 'r1',
  });

  test('an accepted handover ends an approval to work without the hub and is remembered', () async {
    await h.db.setHubBypass(dId, 'manager');
    final d = await send();
    expect((d.status, d.collectionId, d.pending), (HubStatus.accepted, 'x', 1));
    expect(await h.db.hubBypass(dId), isNull);
    expect(await h.db.hubUsed(dId), isTrue);
    expect(reached, [true]);
  });

  test('the hub is asked first until it has sent everything while the server can be reached', () async {
    await send();
    answer = (_) => {'status': 'waiting', 'pending': 0};
    await client.check(dId);
    expect(await h.db.hubUsed(dId), isTrue, reason: 'no internet here');
    online = true;
    answer = (_) => {'status': 'waiting', 'pending': 2};
    await client.check(dId);
    expect(await h.db.hubUsed(dId), isTrue, reason: 'two left to send');
    answer = (_) => {'status': 'waiting', 'pending': 0};
    await client.check(dId);
    expect(await h.db.hubUsed(dId), isFalse);
  });

  test('a check asks about the family and does not make this phone a user of the hub', () async {
    answer = (r) => {
      'status': 'already_collected',
      'id': r.check ? r.collection['recipientId'] : 'recorded',
      'staff': 'Omar K.',
      'pending': 3,
    };
    final d = await client.check(dId, 'r1');
    expect(d.status, HubStatus.alreadyCollected);
    expect((d.collectionId, d.staff), ('r1', 'Omar K.'));
    expect(await h.db.hubUsed(dId), isFalse);
  });

  test(
    'no answer: the country decides whether a supervisor is needed',
    () async {
      for (final required in [true, false]) {
        await manifest(required: required, credential: token());
        gateway = null; // on no Wi-Fi
        final off = await send();
        expect(off.status, HubStatus.unreachable);
        expect((off.required, off.mayHold), (required, false));
        expect(await h.db.hubUsed(dId), isFalse);
      }
      expect(reached, [false, false]);
    },
  );

  test(
    'a lost answer: the hub may hold the handover and is asked first next time',
    () async {
      answer = (_) => throw const FormatException('no answer');
      final d = await send();
      expect((d.status, d.mayHold), (HubStatus.unreachable, true));
      expect(await h.db.hubUsed(dId), isTrue);
    },
  );

  test(
    'an answer this app does not know never lets a handover through',
    () async {
      answer = (_) => {'status': 'fine', 'pending': 0};
      expect((await send()).status, HubStatus.unreachable);
    },
  );

  test('another certificate than the pinned one is no hub', () async {
    await manifest(
      credential: token(),
      hub: {'deviceId': 'hub', 'fingerprint': '0' * 64},
    );
    final d = await send();
    expect((d.status, d.mayHold), (HubStatus.unreachable, false));
  });

  test('without a usable credential: the reason where the hub is required, on its own where it is not', () async {
    for (final (code, prepare) in <(String, Future<void> Function(bool))>[
      ('hub_credential_expired', (r) => manifest(required: r)),
      (
        'hub_credential_expired',
        (r) => manifest(
          required: r,
          credential: token(expires: const Duration(minutes: -6)),
        ),
      ),
      (
        'hub_clock_wrong',
        (r) => manifest(
          required: r,
          credential: token(issued: const Duration(minutes: 6)),
        ),
      ),
      (
        'hub_list_old',
        (r) => manifest(
          required: r,
          credential: token(package: 'earlier'),
        ),
      ),
      ('hub_not_assigned', (r) => manifest(required: r, state: 'not_assigned')),
    ]) {
      await prepare(true);
      final d = await send();
      expect((d.status, d.code), (HubStatus.refused, code));
      await prepare(false);
      expect((await send()).status, HubStatus.notUsed, reason: code);
    }
  });

  test('no phone hosts: like a hub that is gone', () async {
    await manifest(hub: null);
    final d = await send();
    expect((d.status, d.required), (HubStatus.unreachable, true));
    await manifest(hub: null, required: false);
    expect((await send()).status, HubStatus.notUsed);
  });

  test('the hub phone decides itself, unless it was released', () async {
    final mine = {'deviceId': 'device', 'fingerprint': identity.fingerprint};
    await manifest(credential: token(), hub: mine);
    expect((await send()).status, HubStatus.thisPhone);
    await h.db.retireHub(dId, identity.fingerprint);
    expect((await send()).code, 'hub_list_old');
    expect(reached, isEmpty);
  });

  test(
    'a hub phone that another one replaced decides nothing any more',
    () async {
      final mine = {'deviceId': 'device', 'fingerprint': identity.fingerprint};
      await manifest(credential: token(), hub: mine, changed: true);
      expect((await send()).code, 'hub_list_old');
      await manifest(
        credential: token(),
        hub: mine,
        changed: true,
        required: false,
      );
      expect((await send()).status, HubStatus.notUsed);
    },
  );
}
