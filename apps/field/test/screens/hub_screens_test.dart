import 'dart:convert';

import 'package:bms_field/data/db.dart';
import 'package:bms_field/handover/handover_request.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/l10n/app_localizations.dart';
import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:bms_field/screens/distributions_screen.dart';
import 'package:bms_field/screens/receipt_screen.dart';
import 'package:bms_field/screens/scan_screen.dart';
import 'package:bms_field/security/supervisor_pin.dart';
import 'package:bms_field/sync/connection.dart';
import 'package:bms_field/sync/hub_identity.dart';
import 'package:bms_field/widgets/mode_banner.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/hub_support.dart';
import '../support/queue_support.dart' show queueHandover;
import '../support/scan_harness.dart';

/// The hub keys of the phone without Android: it holds the key of [mine] and makes [fresh] for a new hub.
class _Identities extends HubIdentities {
  _Identities(this.fresh);
  final HubIdentity fresh;
  String? mine;

  @override
  Future<HubIdentity> prepare(String distributionId) async => fresh;

  @override
  Future<bool> holds(String distributionId, String fingerprint) async =>
      mine == fingerprint;
}

/// What staff see and answer about the hub, on every screen that has something to say about it.
void main() {
  late HubIdentity fresh;
  late _Identities keys;
  late ScanHarness h;
  final oldHub = {'deviceId': 'old', 'fingerprint': '1' * 64};
  const route = '/api/field/distributions/$dId/supervisor-pin';

  setUpAll(() async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    fresh = (await testHubIdentity()).identity;
  });

  Future<void> manifest(Map<String, Object?> extra) => h.db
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
              'fieldPolicy': {
                'hubRequired': true,
                'supervisorPinRequired': true,
              },
              ...extra,
            }),
          ),
        ),
      );

  String credential({Duration left = const Duration(hours: 5)}) => hubToken(
    country: 'c1',
    distribution: dId,
    user: 'u1',
    issued: h.now!.subtract(const Duration(hours: 1)),
    expires: h.now!.add(left),
  );

  setUp(() async {
    keys = _Identities(fresh);
    h = ScanHarness(
      now: DateTime(2026, 12, 20, 11),
      realHandover: true,
      hubIdentities: keys,
    );
    await h.seed(
      recipients: [
        recipientJson(id: 'r1', name: 'Fatima Abu Hasan'),
        recipientJson(id: 'r2', name: 'Reem Awad'),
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
    h.handler = (r) async => http.Response(
      jsonEncode(switch (r.url.path) {
        '/api/field/distributions' => {
          'items': [
            {
              'id': dId,
              'refCode': 'DST-1',
              'title': 'Winter food parcels',
              'date': '2026-12-20',
              'status': 'scheduled',
              'location': {'name': 'Hall', 'address': ''},
            },
          ],
        },
        _ => <String, Object?>{},
      }),
      200,
      headers: {'content-type': 'application/json; charset=utf-8'},
    );
  });
  tearDown(() => h.close());

  void size(WidgetTester tester) {
    tester.view.physicalSize = const Size(360, 1500);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
  }

  Future<AppLocalizations> list(
    WidgetTester tester, {
    String lang = 'en',
    bool tools = false,
  }) async {
    size(tester);
    await tester.pumpWidget(
      h.app(
        DistributionsScreen(
          session: Session(
            userId: 'u1',
            name: 'Amina R.',
            token: 'tok',
            lastOnlineContact: h.now,
            countryId: 'c1',
            leadCountryIds: const ['c1'],
          ),
          services: h.services,
          navigation: tools,
        ),
        lang: lang,
      ),
    );
    await tester.pumpAndSettle();
    if (tools) {
      await tester.tap(find.byKey(const Key('nav-tools')));
      await tester.pumpAndSettle();
    }
    return AppLocalizations.of(tester.element(find.byType(Scaffold).first));
  }

  /// Lets work on real time (the PIN's key derivation, files) finish.
  Future<void> work(WidgetTester tester) async {
    for (var i = 0; i < 12; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 100)),
      );
      await tester.pump(const Duration(milliseconds: 50));
    }
    await tester.pumpAndSettle();
  }

  Future<void> enrolled(WidgetTester tester, Map<String, Object?> extra) async {
    await manifest({
      'supervisors': {'m1': 'Huda M.'},
      ...extra,
    });
    SupervisorPins.newQueue();
    final scope = SupervisorScope('c1', dId, 'm1', await h.api.deviceId());
    await tester.runAsync(() => SupervisorPins().enroll(scope, '246810'));
  }

  Future<void> pin(WidgetTester tester, String action, String value) async {
    await tester.tap(find.text('Huda M.'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField).last, value);
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, action));
    await work(tester);
  }

  for (final lang in ['en', 'ar']) {
    testWidgets(
      'a phone that cannot work with the hub says so at the download and before scanning, $lang',
      (tester) async {
        for (final (extra, text)
            in <(Map<String, Object?>, String Function(AppLocalizations)?)>[
              ({'hub': oldHub, 'hubToken': credential()}, null),
              (
                {'hub': oldHub, 'hubToken': credential(), 'hubChanged': true},
                (t) => t.field_hub_gap_changed,
              ),
              (
                {'hubState': 'not_assigned'},
                (t) => t.field_hub_gap_notAssigned,
              ),
              ({'hubState': 'none'}, (t) => t.field_hub_gap_none),
              (
                {
                  'hub': oldHub,
                  'hubToken': credential(left: const Duration(minutes: -1)),
                },
                (t) => t.field_hub_gap_expired,
              ),
            ]) {
          await manifest(extra);
          final t = await list(tester, lang: lang);
          final onCard = find.byKey(const Key('hub-gap-$dId'));
          expect(onCard, text == null ? findsNothing : findsOneWidget);
          if (text != null) expect(find.text(text(t)), findsOneWidget);
          await tester.pumpWidget(
            h.app(
              ScanScreen(
                session: h.session,
                services: h.services,
                distributionId: dId,
              ),
              lang: lang,
            ),
          );
          await tester.pumpAndSettle();
          final onScan = find.byKey(const Key('hub-gap'));
          expect(onScan, text == null ? findsNothing : findsOneWidget);
          if (text != null) expect(find.text(text(t)), findsOneWidget);
          await tester.pumpWidget(const SizedBox());
        }
      },
    );
  }

  testWidgets('where the hub is optional a missing hub is no matter', (
    tester,
  ) async {
    await manifest({
      'hubState': 'none',
      'fieldPolicy': {'hubRequired': false, 'supervisorPinRequired': false},
    });
    await list(tester);
    expect(find.byKey(const Key('hub-gap-$dId')), findsNothing);
  });

  testWidgets(
    'Transfer is offered only when there is a hub to take over from',
    (tester) async {
      await manifest({'hubState': 'none'});
      var t = await list(tester, tools: true);
      expect(find.text(t.field_hub_transfer), findsNothing);
      await tester.pumpWidget(const SizedBox());
      await manifest({'hub': oldHub});
      t = await list(tester, tools: true);
      expect(find.text(t.field_hub_transfer), findsOneWidget);
    },
  );

  testWidgets(
    'a lost hub is taken over with a reason and a PIN, after a plain warning',
    (tester) async {
      await enrolled(tester, {'hub': oldHub});
      final t = await list(tester, tools: true);
      await tester.tap(find.text(t.field_hub_transfer));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('hub-lost')));
      await tester.pumpAndSettle();
      expect(find.text(t.field_hub_lostWarning), findsOneWidget);
      FilledButton confirm() =>
          tester.widget(find.byKey(const Key('hub-lost-confirm')));
      expect(confirm().onPressed, isNull, reason: 'no reason given yet');
      await tester.enterText(
        find.byKey(const Key('hub-lost-reason')),
        ' Fell in water ',
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('hub-lost-confirm')));
      await tester.pumpAndSettle();
      await pin(tester, t.field_hub_approveTransfer, '246810');
      final sent = h.requests.singleWhere(
        (r) => r.url.path == '$route/takeover',
      );
      expect(jsonDecode(sent.body), {
        'previous': oldHub['fingerprint'],
        'fingerprint': fresh.fingerprint,
        'supervisorId': 'm1',
        'pin': '246810',
        'lost': {'reason': 'Fell in water'},
      });
    },
  );

  testWidgets(
    'a released hub is taken over without a reason; a wrong PIN sends nothing',
    (tester) async {
      await enrolled(tester, {'hub': oldHub});
      final t = await list(tester, tools: true);
      for (final (value, sent) in [('111111', 0), ('246810', 1)]) {
        await tester.tap(find.text(t.field_hub_transfer));
        await tester.pumpAndSettle();
        await tester.tap(
          find.widgetWithText(FilledButton, t.field_hub_transfer),
        );
        await tester.pumpAndSettle();
        await pin(tester, t.field_hub_approveTransfer, value);
        final takeovers = h.requests.where(
          (r) => r.url.path == '$route/takeover',
        );
        expect(takeovers, hasLength(sent));
        expect(
          find.text(sent == 0 ? t.errors_pin_denied : t.field_hub_transferred),
          findsOneWidget,
        );
        await tester.tap(find.byKey(const Key('notice-ok')));
        await tester.pumpAndSettle();
        for (final r in takeovers) {
          expect((jsonDecode(r.body) as Map).containsKey('lost'), isFalse);
        }
      }
    },
  );

  testWidgets('the hub phone is not released while it holds handovers', (
    tester,
  ) async {
    await manifest({'hub': oldHub});
    keys.mine = oldHub['fingerprint'];
    await tester.runAsync(() => queueHandover(h.db, n: 1));
    // The server takes nothing now.
    final answer = h.handler!;
    h.handler = (r) async => r.url.path == '/api/sync'
        ? http.Response('<html>', 502)
        : await answer(r);
    final t = await list(tester, tools: true);
    await tester.tap(find.text(t.field_hub_transfer));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, t.field_hub_transfer));
    await work(tester);
    expect(find.text(t.errors_hub_queue_waiting), findsOneWidget);
    expect(h.requests.any((r) => r.url.path == '$route/release'), isFalse);
    expect(await h.db.hubRetired(dId, oldHub['fingerprint']!), isFalse);
    h.services.queue.cancelRetry();
  });

  testWidgets(
    'after a release the phone says what to do on the one that takes over',
    (tester) async {
      await manifest({'hub': oldHub});
      keys.mine = oldHub['fingerprint'];
      final t = await list(tester, tools: true);
      await tester.tap(find.text(t.field_hub_transfer));
      await tester.pumpAndSettle();
      await tester.tap(find.widgetWithText(FilledButton, t.field_hub_transfer));
      await work(tester);
      expect(h.requests.any((r) => r.url.path == '$route/release'), isTrue);
      await tester.pump(const Duration(seconds: 30));
      expect(find.text(t.field_hub_released), findsOneWidget);
      expect(find.text(t.field_hub_transferred), findsNothing);
    },
  );

  for (final lang in ['en', 'ar']) {
    testWidgets(
      'a refused transfer stays on screen until it is read; Arabic digits work, $lang',
      (tester) async {
        await enrolled(tester, {'hub': oldHub});
        final answer = h.handler!;
        h.handler = (r) async => r.url.path == '$route/takeover'
            ? http.Response(
                '{"error":"field_distribution_over"}',
                409,
                headers: {'content-type': 'application/json'},
              )
            : await answer(r);
        final t = await list(tester, tools: true, lang: lang);
        await tester.tap(find.text(t.field_hub_transfer));
        await tester.pumpAndSettle();
        await tester.tap(
          find.widgetWithText(FilledButton, t.field_hub_transfer),
        );
        await tester.pumpAndSettle();
        await pin(tester, t.field_hub_approveTransfer, '٢٤٦٨١٠');
        final sent = h.requests.singleWhere(
          (r) => r.url.path == '$route/takeover',
        );
        expect((jsonDecode(sent.body) as Map)['pin'], '246810');
        await tester.pump(const Duration(seconds: 30));
        expect(find.text(t.errors_field_distribution_over), findsOneWidget);
        await tester.tap(find.byKey(const Key('notice-ok')));
        await tester.pumpAndSettle();
        expect(find.text(t.errors_field_distribution_over), findsNothing);
      },
    );
  }

  testWidgets('the PIN shown once is not closed by the back button', (
    tester,
  ) async {
    await manifest({'hub': oldHub});
    final answer = h.handler!;
    h.handler = (r) async => r.url.path == route
        ? http.Response(
            '{"pin":"975310"}',
            200,
            headers: {'content-type': 'application/json'},
          )
        : await answer(r);
    final t = await list(tester, tools: true);
    await tester.tap(find.text(t.field_pin_setup));
    await tester.pumpAndSettle();
    await tester.tap(find.text(t.field_pin_issue));
    await tester.pumpAndSettle();
    expect(find.text('975310'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.text('975310'), findsOneWidget);
    await tester.tap(find.text('OK'));
    await work(tester);
    expect(find.text('975310'), findsNothing);
    // The enrolment was not confirmed: said in a dialog, not in passing.
    expect(
      find.descendant(
        of: find.byType(AlertDialog),
        matching: find.text(t.errors_pin_denied),
      ),
      findsOneWidget,
    );
  });

  testWidgets('Replace my PIN asks for a new one and waits for a slow answer', (
    tester,
  ) async {
    await manifest({'hub': oldHub});
    final answer = h.handler!;
    h.handler = (r) async {
      if (r.url.path != route) return answer(r);
      await Future<void>.delayed(const Duration(seconds: 10));
      return http.Response(
        '{"pin":"975310"}',
        200,
        headers: {'content-type': 'application/json'},
      );
    };
    final t = await list(tester, tools: true);
    await tester.tap(find.text(t.field_pin_setup));
    await tester.pumpAndSettle();
    await tester.tap(find.text(t.field_pin_replace));
    await tester.pump();
    await tester.pump(const Duration(seconds: 11));
    await tester.pumpAndSettle();
    expect(find.text('975310'), findsOneWidget);
    expect(jsonDecode(h.requests.last.body), {'replace': true});
  });

  group('saving while the hub is out of reach', () {
    Future<void> receipt(WidgetTester tester, String id) async {
      size(tester);
      late HandoverRequest request;
      await tester.runAsync(() async {
        final dist = (await DistributionInfo.load(h.db, dId))!;
        request = HandoverRequest(
          distributionId: dId,
          countryId: 'c1',
          recipient: (await RecipientView.local(h.db, dist, id))!,
          collectedByPersonId: 'p-$id',
          method: 'manual',
          online: false,
          deviceTime: h.now!,
          staffName: 'Amina R.',
          ownerUserId: 'u1',
          stationId: sA,
          stationName: 'Hall A',
        );
      });
      await tester.pumpWidget(
        h.app(
          ReceiptScreen(
            key: ValueKey(id),
            services: h.services,
            request: request,
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('save-receipt')));
      await tester.tap(find.byKey(const Key('save-receipt')));
      await work(tester);
    }

    setUp(() => h.offline = true);

    testWidgets(
      'a supervisor approves once, and the next family is saved without asking',
      (tester) async {
        await enrolled(tester, {});
        await receipt(tester, 'r1');
        final t = AppLocalizations.of(tester.element(find.text('Huda M.')));
        expect(find.text(t.field_hub_bypassWhy), findsOneWidget);
        await pin(tester, t.field_hub_bypassApprove, '246810');
        expect(find.byKey(const Key('done-title')), findsOneWidget);
        await receipt(tester, 'r2');
        expect(find.byKey(const Key('done-title')), findsOneWidget);
        final queued = await h.db.queueFor('u1');
        expect(queued, hasLength(2));
        for (final row in queued) {
          final body =
              (jsonDecode(row.payloadJson) as Map)['collection'] as Map;
          expect(body['hubBypassBy'], 'm1');
        }
      },
    );

    testWidgets('with no PIN on this phone it says who can help', (
      tester,
    ) async {
      await manifest({});
      await receipt(tester, 'r1');
      final t = AppLocalizations.of(tester.element(find.byType(Scaffold)));
      expect(find.text(t.errors_hub_no_pin), findsOneWidget);
      expect(await h.db.queueFor('u1'), isEmpty);
    });
  });

  testWidgets('the banner shows Online, Local network or Offline', (
    tester,
  ) async {
    final connection = ConnectionMode();
    await tester.pumpWidget(
      h.app(Scaffold(body: ModeBanner(connection: connection))),
    );
    final t = AppLocalizations.of(tester.element(find.byType(ModeBanner)));
    expect(find.text(t.field_mode_offline), findsOneWidget);
    connection.reportHub(true);
    await tester.pump();
    expect(find.text(t.field_mode_localNetwork), findsOneWidget);
    connection.report(true);
    await tester.pump();
    expect(find.text(t.field_mode_online), findsOneWidget);
    connection.report(false);
    await tester.pump();
    expect(find.text(t.field_mode_localNetwork), findsOneWidget);
    connection.reportHub(false);
    await tester.pump();
    expect(find.text(t.field_mode_offline), findsOneWidget);
  });
}
