import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/api/errors.dart';
import 'package:bms_field/app.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/screens/distributions_screen.dart';
import 'package:bms_field/screens/sign_out_flow.dart';
import 'package:bms_field/sync/changes_puller.dart';
import 'package:bms_field/sync/connection.dart';
import 'package:bms_field/sync/hub_client.dart' show hubPort;
import 'package:bms_field/sync/hub_identity.dart';
import 'package:bms_field/sync/hub_transport.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/hub_support.dart';
import '../support/queue_support.dart' show syncResponse;
import '../support/scan_harness.dart';

/// The life of the hub on the phone that hosts it: it belongs to the app, not to a screen.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const channel = MethodChannel('us.thirdpillar.field/hub');
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  late HubIdentity identity;
  late ScanHarness h;
  late List<InternetAddress> addresses;
  final screenOn = <bool>[];
  final serving = <bool>[];
  AppServices s() => h.services;

  setUpAll(() async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    identity = (await testHubIdentity()).identity;
  });

  Session lead({DateTime? contact, String user = 'u1'}) => Session(
    userId: user,
    name: 'Amina R.',
    token: 'tok',
    lastOnlineContact: contact ?? h.now,
    countryId: 'c1',
    leadCountryIds: const ['c1'],
  );

  Future<void> manifest(Map<String, Object?> hub) => h.db
      .update(h.db.distributions)
      .write(
        DistributionsCompanion(
          manifestJson: Value(
            jsonEncode({
              'packageId': 'pkg-$dId',
              'distributionId': dId,
              'generatedAt': h.now!.toIso8601String(),
              'chunkCount': 1,
              'chunkSha256': ['a' * 64],
              'publicKeyId': 'k',
              'signature': 'AAAA',
              'fieldPolicy': {'hubRequired': true},
              'hubStaff': {'u1': 'Amina R.', 'u2': 'Omar K.'},
              ...hub,
            }),
          ),
        ),
      );

  setUp(() async {
    screenOn.clear();
    serving.clear();
    addresses = [InternetAddress.loopbackIPv4];
    h = ScanHarness(
      now: DateTime.now(),
      hubPublicKey: hubPublicKey,
      canHost: true,
      hubAddresses: () async => addresses,
    );
    final today = DateTime.now().toIso8601String().substring(0, 10);
    await h.seed(
      date: today,
      recipients: [
        recipientJson(id: 'r1', name: 'Fatima Abu Hasan', tokens: []),
      ],
    );
    await h.db.saveSession(
      userId: 'u1',
      name: 'Amina R.',
      token: 'tok',
      lastOnlineContact: h.now,
      countryId: 'c1',
      leadCountryIds: ['c1'],
    );
    final device = await h.api.deviceId();
    await manifest({
      'hub': {'deviceId': device, 'fingerprint': identity.fingerprint},
      'hubToken': hubToken(
        country: 'c1',
        distribution: dId,
        user: 'u1',
        device: device,
        package: 'pkg-$dId',
        issued: h.now!.subtract(const Duration(hours: 1)),
        expires: h.now!.add(const Duration(hours: 70)),
      ),
    });
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'keepScreenOn') screenOn.add(call.arguments as bool);
      if (call.method == 'keepServing') serving.add(call.arguments as bool);
      return null;
    });
    h.offline = true;
  });
  tearDown(() async {
    await s().sync.stop();
    messenger.setMockMethodCallHandler(channel, null);
    // Pulls the session started finish before their database closes.
    await Future<void>.delayed(const Duration(milliseconds: 50));
    await h.close();
  });

  Future<void> host() async {
    s().startSync('c1');
    expect(await s().startHub(dId, lead(), identity), isTrue);
  }

  Future<Map<String, dynamic>> scanner(
    Map<String, dynamic>? collection, [
    Map<String, dynamic>? check,
  ]) => sendToHub(
    address: InternetAddress.loopbackIPv4,
    port: hubPort,
    fingerprint: identity.fingerprint,
    token: hubToken(
      country: 'c1',
      distribution: dId,
      user: 'u2',
      device: 'phone 2',
      package: 'its list',
      issued: h.now!.subtract(const Duration(hours: 1)),
      expires: h.now!.add(const Duration(hours: 70)),
    ),
    collection: collection,
    check: check,
  );
  Future<void> answers() async =>
      expect((await scanner(null, const {}))['status'], 'waiting');
  Future<void> settle() =>
      Future<void>.delayed(const Duration(milliseconds: 100));

  test(
    'hosting keeps the screen on and shows Local network until it stops',
    () async {
      await host();
      await answers();
      expect(s().hostedTitle, 'Winter food parcels');
      expect(s().connection.mode, FieldMode.localNetwork);
      expect(screenOn, [true]);
      expect(serving, [true], reason: 'also with the screen locked');
      await s().stopHub();
      await settle();
      expect(s().hostedTitle, isNull);
      expect(s().connection.mode, FieldMode.offline);
      expect(screenOn, [true, false]);
      expect(serving, [true, false]);
      expect(
        s().hubNotice.value,
        isNull,
        reason: 'staff stopped it themselves',
      );
      expect(await h.db.hubHosting(), isNull);
      await expectLater(scanner(null, const {}), throwsA(isA<IOException>()));
    },
  );

  test('without a hotspot or Wi-Fi it does not start and says so', () async {
    addresses = [];
    s().startSync('c1');
    await expectLater(
      s().startHub(dId, lead(), identity),
      throwsA(isA<ApiError>().having((e) => e.code, 'code', 'hub_no_network')),
    );
    expect(screenOn, isEmpty);
  });

  test('an accepted handover is sent on at once', () async {
    await host();
    h.offline = false;
    s().connection.report(true);
    await settle();
    h.requests.clear();
    final answer = await scanner({
      'deviceId': 'phone 2',
      'id': '00000000-0000-4000-8000-000000000001',
      'recipientId': 'r1',
      'mode': 'offline',
      'method': 'manual',
      'deviceTime': '2026-12-18T12:00:00Z',
      'identityChecked': true,
      'stationId': sA,
      'collectedByPersonId': 'p-r1',
    });
    expect(answer['status'], 'accepted');
    await settle();
    expect(
      h.requests.where((r) => r.body.contains('hub_collection')),
      hasLength(1),
    );
  });

  test(
    'a hotspot that went away stops it, with a notice and the way back',
    () async {
      await host();
      addresses = [];
      await s().pullNow();
      await settle();
      expect(s().hostedTitle, isNull);
      expect(s().hubNotice.value!.why, HubStop.interrupted);
      expect(s().hubNotice.value!.distributionId, dId);
      addresses = [InternetAddress.loopbackIPv4];
      expect(await s().startHub(dId, lead(), identity), isTrue);
      expect(s().hubNotice.value, isNull);
    },
  );

  test('an approval to work without the hub ends with the first answer of the server, whatever asked it', () async {
    await h.db.setHubBypass(dId, 'manager');
    await s().refreshConfig(); // offline
    await settle();
    expect(await h.db.hubBypass(dId), 'manager');
    h.offline = false;
    await s().refreshConfig();
    await settle();
    expect(await h.db.hubBypass(dId), isNull);
  });

  test(
    'a login page on the Wi-Fi or a failing server shows this phone as offline',
    () async {
      for (final broken in <Future<http.Response> Function(http.Request)>[
        (_) async => throw const HandshakeException('a login page'),
        (_) async => http.Response('', 503),
      ]) {
        h.offline = false;
        h.handler = broken;
        s().connection.report(true);
        expect(await s().puller.pullAll('c1'), isNotNull);
        await settle();
        expect(s().connection.mode, FieldMode.offline);
      }
    },
  );

  group('an app that was closed while hosting', () {
    test('says so at the next start, until staff put it away', () async {
      await h.db.setHubHosting(dId);
      await s().noticeStoppedHub();
      expect(s().hubNotice.value!.why, HubStop.interrupted);
      s().dismissHubNotice();
      await settle();
      await s().noticeStoppedHub();
      expect(s().hubNotice.value, isNull);
    });

    test('says nothing when the distribution is over', () async {
      await h.db.setHubHosting(dId);
      await h.db.customStatement(
        "UPDATE distributions SET header_json = replace(header_json, 'scheduled', 'closed')",
      );
      await s().noticeStoppedHub();
      expect(s().hubNotice.value, isNull);
      expect(await h.db.hubHosting(), isNull);
    });
  });

  group('the changes feed', () {
    Future<void> said(Map<String, Object?> feed) =>
        s().puller.onFeed!(dId, Changes.fromJson({'cursor': 'c', ...feed}));

    test(
      'a closed, cancelled or deleted distribution frees the phone',
      () async {
        for (final feed in [
          {
            'distribution': {'status': 'closed'},
          },
          {
            'distribution': {'status': 'cancelled'},
          },
          {'wipe': 'distribution', 'wipeReason': 'closed'},
        ]) {
          await host();
          await said(feed);
          expect(s().sync.distribution, isNull, reason: '$feed');
          expect(s().hubNotice.value!.why, HubStop.closed);
        }
      },
    );

    test('a country lock stops it, and it says so', () async {
      await host();
      await said({'wipe': 'distribution', 'wipeReason': 'lockdown'});
      expect(s().sync.distribution, isNull);
      expect(s().hubNotice.value!.why, HubStop.locked);
    });

    test('another hub takes over; this one or none does not stop it', () async {
      await host();
      await said({'hub': null});
      await said({
        'hub': {'deviceId': 'me', 'fingerprint': identity.fingerprint},
      });
      await said({
        'distribution': {'status': 'scheduled'},
      });
      await answers();
      await said({
        'hub': {'deviceId': 'new', 'fingerprint': 'e' * 64},
      });
      expect(s().sync.distribution, isNull);
      expect(s().hubNotice.value!.why, HubStop.replaced);
    });
  });

  group('a server session that ends while hosting', () {
    ApiError refusal(int status, String code) =>
        ApiError(code: code, status: status);

    test('within 72 hours the hub goes on and asks for a sign-in', () async {
      await host();
      s().signals.report(refusal(401, 'unauthenticated'));
      await settle();
      await answers();
      expect(s().signInNeeded.value, isTrue);
      expect(s().signals.status, ApiStatus.ok, reason: 'no sign-out');
      expect(await h.db.currentSession(), isNotNull);
      expect(s().connection.mode, FieldMode.localNetwork);

      // Signing in again on the same phone goes on hosting.
      await s().signedIn(lead());
      await answers();
      expect(s().signInNeeded.value, isFalse);
      expect(s().connection.mode, FieldMode.online);
    });

    test('its country is locked: it stops, sends what it took from the others, then deletes the list', () async {
      await h.db
          .update(h.db.distributions)
          .write(const DistributionsCompanion(countryId: Value('c1')));
      await host();
      final taken = await scanner({
        'deviceId': 'phone 2',
        'id': '00000000-0000-4000-8000-000000000001',
        'recipientId': 'r1',
        'mode': 'offline',
        'method': 'manual',
        'deviceTime': '2026-12-18T12:00:00Z',
        'identityChecked': true,
        'stationId': sA,
        'collectedByPersonId': 'p-r1',
      });
      expect(taken['status'], 'accepted');
      s().signals.report(refusal(401, 'unauthenticated'));
      await settle();
      expect(s().signInNeeded.value, isTrue);

      final order = <String>[];
      h.offline = false;
      h.handler = (r) async {
        order.add(r.url.path.split('/').last);
        return switch (order.last) {
          'config' => http.Response(
            jsonEncode({
              'error': 'country_locked',
              'params': {'countryName': 'Gaza'},
            }),
            423,
          ),
          'changes' => http.Response(
            jsonEncode({
              'cursor': 'c',
              'hub': null,
              'wipe': 'distribution',
              'wipeReason': 'lockdown',
            }),
            200,
          ),
          'sync' => syncResponse(r, null),
          _ => http.Response('{"error":"unauthenticated"}', 401),
        };
      };
      s().sync.pull('c1');
      await settle();
      await settle();
      expect(order, ['config', 'changes', 'sync']);
      expect(
        h.requests.singleWhere((r) => r.url.path.endsWith('/sync')).body,
        contains('hub_collection'),
      );
      expect(s().sync.distribution, isNull);
      expect(s().hubNotice.value!.why, HubStop.locked);
      expect(await h.db.select(h.db.distributions).get(), isEmpty);
      expect(await h.db.select(h.db.queueItems).get(), isEmpty);
    });

    test('someone else signing in stops it', () async {
      await host();
      s().signals.report(refusal(401, 'unauthenticated'));
      await s().signedIn(lead(user: 'u2'));
      expect(s().sync.distribution, isNull);
    });

    test('after 72 hours it is an ordinary end of the session', () async {
      s().startSync('c1');
      await s().startHub(
        dId,
        lead(contact: h.now!.subtract(const Duration(hours: 73))),
        identity,
      );
      s().signals.report(refusal(401, 'unauthenticated'));
      expect(s().signals.status, ApiStatus.unauthorized);
      expect(s().signInNeeded.value, isFalse);
    });

    test(
      'a revoked phone or a wipe stops the hub at once, with no screen open',
      () async {
        for (final (status, code) in [
          (403, 'device_revoked'),
          (410, 'device_wipe'),
        ]) {
          await host();
          s().signals.report(refusal(status, code));
          await settle();
          expect(s().sync.distribution, isNull, reason: code);
          await expectLater(
            scanner(null, const {}),
            throwsA(isA<IOException>()),
          );
          s().signals.clear();
        }
      },
    );
  });

  testWidgets('the app lock drops the screens, not the hub', (tester) async {
    await tester.runAsync(() async {
      await tester.pumpWidget(h.app(SessionRoot(services: s())));
      await settle();
      await host();
      await tester.pumpWidget(const SizedBox());
      await settle();
      await answers();
      await s().sync.stop();
    });
  });

  testWidgets(
    'while signing out is asked nothing new is taken; staying goes on, leaving ends it',
    (tester) async {
      Map<String, dynamic> handover(int n, String recipient) => {
        'deviceId': 'phone 2',
        'id': '00000000-0000-4000-8000-00000000000$n',
        'recipientId': recipient,
        'mode': 'offline',
        'method': 'manual',
        'deviceTime': '2026-12-18T12:00:00Z',
        'identityChecked': true,
        'stationId': sA,
        'collectedByPersonId': 'p-$recipient',
      };
      await tester.runAsync(() async {
        late BuildContext context;
        await tester.pumpWidget(
          h.app(
            Builder(
              builder: (c) {
                context = c;
                return const Scaffold();
              },
            ),
          ),
        );
        await host();
        Future<void> pump() async {
          for (var i = 0; i < 5; i++) {
            await settle();
            await tester.pump(const Duration(milliseconds: 300));
          }
        }

        var flow = signOutFlow(context, s());
        await pump();
        expect((await scanner(handover(1, 'r1')))['code'], 'hub_unavailable');
        expect((await scanner(null, const {}))['code'], 'hub_unavailable');
        expect(await h.db.select(h.db.queueItems).get(), isEmpty);

        await tester.tap(find.byKey(const Key('sign-out-cancel')));
        await pump();
        await flow;
        await answers();

        flow = signOutFlow(context, s());
        await pump();
        await tester.tap(find.byKey(const Key('sign-out-confirm')));
        await pump();
        await flow;
        expect(s().sync.distribution, isNull);
        await expectLater(scanner(null, const {}), throwsA(isA<IOException>()));
      });
    },
  );

  testWidgets(
    'a sign-out question that the app lock dropped does not hold the hub',
    (tester) async {
      await tester.runAsync(() async {
        await tester.pumpWidget(h.app(SessionRoot(services: s())));
        await settle();
        await tester.pump();
        await host();
        unawaited(
          signOutFlow(tester.element(find.byType(Scaffold).first), s()),
        );
        await settle();
        expect((await scanner(null, const {}))['code'], 'hub_unavailable');
        await tester.pumpWidget(const SizedBox());
        await settle();
        await answers();
        await s().sync.stop();
      });
    },
  );

  testWidgets('without a hub the lock ends the pulls as before', (
    tester,
  ) async {
    await tester.runAsync(() async {
      await tester.pumpWidget(h.app(SessionRoot(services: s())));
      await settle();
      s().startSync('c1');
      await tester.pumpWidget(const SizedBox());
      expect(s().sync.country, isNull);
    });
  });

  testWidgets(
    'the list shows the hub running, a sign-in to repeat, and a stop with Start again',
    (tester) async {
      tester.view.physicalSize = const Size(360, 1600);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      var signIns = 0;
      Future<void> pump() async {
        await settle();
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 300));
      }

      await tester.runAsync(() async {
        await tester.pumpWidget(
          h.app(
            DistributionsScreen(
              session: lead(),
              services: s(),
              onSignIn: () async => signIns++,
            ),
          ),
        );
        await host();
        await pump();
        expect(find.byKey(const Key('hub-running')), findsOneWidget);
        expect(find.textContaining('This phone is the hub'), findsOneWidget);
        expect(find.byKey(const Key('hub-sign-in')), findsNothing);

        s().signals.report(refusal401);
        await pump();
        expect(find.byKey(const Key('hub-sign-in')), findsOneWidget);
        await tester.tap(
          find.descendant(
            of: find.byKey(const Key('hub-sign-in')),
            matching: find.byType(TextButton),
          ),
        );
        expect(signIns, 1);

        addresses = [];
        await s().pullNow();
        await pump();
        expect(find.byKey(const Key('hub-running')), findsNothing);
        expect(find.byKey(const Key('hub-sign-in')), findsNothing);
        expect(find.byKey(const Key('hub-stopped')), findsOneWidget);
        expect(find.byKey(const Key('hub-start-again')), findsOneWidget);
        await tester.tap(find.byKey(const Key('hub-stopped-dismiss')));
        await pump();
        expect(find.byKey(const Key('hub-stopped')), findsNothing);
        await s().sync.stop();
      });
    },
  );
}

const refusal401 = ApiError(code: 'unauthenticated', status: 401);
