import 'dart:convert';

import 'package:bms_field/app.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/scan_harness.dart';

/// Plan call 15 and the carried puller items: the changes puller belongs to the signed-in session.
void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late List<Map<String, Object?>> remote;
  late int changesCalls;
  late int listCalls;
  late int configAnswers;
  Map<String, Object?> changes = {};

  Map<String, Object?> feed({List<String> removed = const []}) => {
    'cursor': 'c',
    'revokedHashes': <String>[],
    'removedRecipientIds': removed,
    'collectedRecipientIds': <Object?>[],
  };

  setUp(() async {
    h = ScanHarness();
    remote = [
      {
        'id': dId,
        'refCode': 'DST-1',
        'title': 'Winter food parcels',
        'date': '2026-12-20',
        'status': 'scheduled',
        'location': {'name': 'Hall', 'address': ''},
      },
    ];
    changesCalls = 0;
    listCalls = 0;
    configAnswers = 0;
    changes = feed();
    h.handler = (r) async {
      final json = {'content-type': 'application/json; charset=utf-8'};
      switch (r.url.path) {
        case '/api/field/config':
          configAnswers++;
          return http.Response(
            jsonEncode({
              'onlineTimeoutMs': 3000,
              'minAppVersion': '0.0.0',
              'packageMaxAgeHours': 24,
              'changesIntervalSeconds': 5,
            }),
            200,
            headers: json,
          );
        case '/api/field/distributions':
          listCalls++;
          return http.Response(
            jsonEncode({'items': remote}),
            200,
            headers: json,
          );
        case '/api/field/distributions/$dId/changes':
          changesCalls++;
          return http.Response(jsonEncode(changes), 200, headers: json);
      }
      return http.Response('{}', 200);
    };
    await h.seed(
      recipients: [
        recipientJson(
          id: 'r1',
          name: 'Fatima Abu Hasan',
          tokens: [tokenJson('t1')],
        ),
      ],
    );
    await h.db.saveSession(
      userId: 'u1',
      name: 'Amina R.',
      token: 'tok',
      lastOnlineContact: h.now,
      countryId: 'c1',
    );
  });
  tearDown(() => h.close());

  Future<void> start(WidgetTester tester) async {
    tester.view.physicalSize = const Size(360, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(h.app(SessionRoot(services: h.services)));
    await tester.pumpAndSettle();
  }

  testWidgets(
    'the puller runs at the interval the config answered, not the default, while another screen is on top',
    (tester) async {
      await start(tester);
      expect(configAnswers, 1);
      final first = changesCalls;
      expect(first, greaterThanOrEqualTo(1));

      // A screen on top of the list (the scan screens) does not stop it.
      final base = changesCalls;
      final navigator = Navigator.of(
        tester.element(find.byType(Scaffold).first),
      );
      navigator.push(
        MaterialPageRoute<void>(
          builder: (_) => const Scaffold(body: Text('on top')),
        ),
      );
      await tester.pumpAndSettle();

      await tester.pump(const Duration(seconds: 5));
      expect(
        changesCalls,
        base + 1,
        reason: 'every 5 seconds, as the config said',
      );
      await tester.pump(const Duration(seconds: 5));
      expect(changesCalls, base + 2);

      // Gone from the tree: the session is over and so is the pulling.
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 20));
      expect(changesCalls, base + 2);
    },
  );

  testWidgets(
    'the list reloads after a pull that changed something, and not after one that did not',
    (tester) async {
      await start(tester);
      expect(find.text('Winter food parcels'), findsOneWidget);
      expect(find.text('Ramadan baskets'), findsNothing);

      // Nothing changes: the list is not read again.
      final lists = listCalls;
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
      expect(listCalls, lists);

      remote = [
        ...remote,
        {
          'id': otherDId,
          'refCode': 'DST-2',
          'title': 'Ramadan baskets',
          'date': '2026-12-20',
          'status': 'scheduled',
          'location': {'name': 'Hall', 'address': ''},
        },
      ];
      changes = feed(removed: ['r1']);
      await tester.pump(const Duration(seconds: 5));
      await tester.pumpAndSettle();
      expect(find.text('Ramadan baskets'), findsOneWidget);
      expect(listCalls, greaterThan(lists));
    },
  );
}
