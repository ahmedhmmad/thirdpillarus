import 'dart:convert';

import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/screens/distributions_screen.dart';
import 'package:bms_field/screens/queue_screen.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;
  late List<http.Request> syncs;
  Map<String, Object?> Function(String id)? answer;

  setUp(() async {
    // Local clock times, so the HH:mm shown (and the goldens) do not depend on the machine's time zone.
    h = ScanHarness(now: DateTime(2026, 12, 20, 11));
    h.services.connection.report(true);
    syncs = [];
    answer = null;
    h.handler = (r) async {
      if (r.url.path == '/api/field/sync') {
        syncs.add(r);
        return syncResponse(r, answer);
      }
      return http.Response('{}', 200);
    };
    await h.seed(
      recipients: [
        recipientJson(id: 'r1', name: 'Fatima Abu Hasan', ref: 'TP-GZ-00418'),
      ],
    );
  });
  tearDown(() => h.close());

  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 4; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 60)),
      );
      await tester.pump();
    }
    await tester.pumpAndSettle();
  }

  Future<void> show(
    WidgetTester tester, {
    String lang = 'en',
    String user = 'u1',
    String name = 'Amina R.',
    List<String> leads = const [],
    double height = 1500,
  }) async {
    tester.view.physicalSize = Size(360, height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.runAsync(
      () => signInAs(h.db, id: user, name: name, leads: leads),
    );
    final session = (await tester.runAsync(
      () async => (await h.db.currentSession())!,
    ))!;
    await tester.pumpWidget(
      h.app(
        QueueScreen(session: Session.fromRow(session), services: h.services),
        lang: lang,
      ),
    );
    await settle(tester);
  }

  Future<void> reject(
    WidgetTester tester,
    int row,
    String error, [
    Map<String, Object?> params = const {},
  ]) async {
    await tester.runAsync(() async {
      await h.db.setQueueStatus(row, QueueStatus.rejected);
      await (h.db.update(
        h.db.queueItems,
      )..where((t) => t.id.equals(row))).write(
        QueueItemsCompanion(
          resultJson: Value(
            jsonEncode({
              'result': 'rejected',
              'error': error,
              'params': params,
            }),
          ),
        ),
      );
    });
  }

  testWidgets('an item the server failed on waits and says so', (tester) async {
    late int id;
    await tester.runAsync(() async {
      id = await queueHandover(h.db, n: 1);
      await h.db.customStatement(
        '''UPDATE queue SET result_json = '{"result":"retry","error":"sync_item_failed","params":{}}' ''',
      );
    });
    for (final (lang, status, text) in [
      ('en', 'Waiting', 'It stays on this phone and is sent again'),
      ('ar', 'بانتظار', 'ويُعاد إرساله تلقائيًا'),
    ]) {
      await show(tester, lang: lang);
      expect(
        find.descendant(
          of: find.byKey(Key('queue-status-$id')),
          matching: find.textContaining(status),
        ),
        findsOneWidget,
      );
      expect(
        tester.widget<Text>(find.byKey(Key('queue-reason-$id'))).data,
        contains(text),
      );
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('a duplicate shows "Collected twice: sent for review"', (
    tester,
  ) async {
    late int id;
    await tester.runAsync(() async {
      id = await queueHandover(h.db, n: 1);
      await h.db.setQueueStatus(id, QueueStatus.sent);
      await (h.db.update(h.db.queueItems)..where((t) => t.id.equals(id))).write(
        QueueItemsCompanion(
          resultJson: Value(jsonEncode({'result': 'duplicate'})),
        ),
      );
    });
    await show(tester);
    expect(
      find.descendant(
        of: find.byKey(Key('queue-status-$id')),
        matching: find.text('Collected twice: sent for review'),
      ),
      findsOneWidget,
    );
    expect(find.text('Handover · Fatima Abu Hasan'), findsOneWidget);
  });

  testWidgets('a held-trust rejection says it in words and can be sent again', (
    tester,
  ) async {
    late int id;
    await tester.runAsync(() async {
      id = await queueHandover(h.db, n: 1);
    });
    await reject(tester, id, 'held_trust_online_only');
    await show(tester);
    expect(
      tester.widget<Text>(find.byKey(Key('queue-reason-$id'))).data,
      contains(
        'held trust funds can only be recorded while the phone is online',
      ),
    );
    expect(find.byKey(Key('resend-$id')), findsOneWidget);
  });

  testWidgets(
    'a closed distribution: the rejected handover stays visible, and Send again sends it after the cause is fixed',
    (tester) async {
      late int id;
      await tester.runAsync(() async {
        id = await queueHandover(h.db, n: 1);
      });
      await reject(tester, id, 'distribution_closed', {
        'needsPermission': 'approve_overrides',
      });
      await show(tester);
      expect(
        tester.widget<Text>(find.byKey(Key('queue-reason-$id'))).data,
        allOf(
          contains('This distribution is closed'),
          contains('Approve overrides'),
          isNot(contains('approve_overrides')),
        ),
      );

      // Reopened since: the server takes it now.
      await tester.tap(find.byKey(Key('resend-$id')));
      await settle(tester);
      expect(syncs, hasLength(1));
      expect(
        (await tester.runAsync(() => queueRow(h.db, id)))!.status,
        QueueStatus.sent,
      );
      expect(
        find.descendant(
          of: find.byKey(Key('queue-status-$id')),
          matching: find.text('Sent'),
        ),
        findsOneWidget,
      );
      expect(find.byKey(Key('queue-reason-$id')), findsNothing);
    },
  );

  testWidgets(
    'another user signed in: the owner and country are named, and nothing is sent',
    (tester) async {
      await tester.runAsync(() async {
        await queueHandover(h.db, n: 1, owner: 'u2', ownerName: 'Sami K.');
        await queueHandover(h.db, n: 2, owner: 'u2', ownerName: 'Sami K.');
      });
      await show(tester, user: 'u9', name: 'Lena');
      expect(
        find.text(
          '2 saved records by \u2068Sami K.\u2069 are waiting. \u2068Sami K.\u2069 must sign in on this phone to send them for GZ.',
        ),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const Key('send-now')));
      await settle(tester);
      expect(syncs, isEmpty);
    },
  );

  testWidgets('a manager sees the owner notice and cannot send', (
    tester,
  ) async {
    await tester.runAsync(() async {
      await queueHandover(h.db, n: 1, owner: 'u2', ownerName: 'Sami K.');
    });
    await show(tester, user: 'u9', name: 'Lena', leads: ['c1']);
    expect(find.textContaining('must sign in on this phone'), findsOneWidget);
    await tester.tap(find.byKey(const Key('send-now')));
    await settle(tester);
    expect(syncs, isEmpty);
    expect(
      (await tester.runAsync(() => h.db.queueFor('u2')))!.single.status,
      QueueStatus.waiting,
    );
  });

  testWidgets(
    'files waiting and refused are counted, the refusal with its reason',
    (tester) async {
      await tester.runAsync(() async {
        await queueHandover(h.db, n: 1);
        await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(1),
          status: FileStatus.pendingHandover,
        );
        final f = await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(2),
          status: FileStatus.rejected,
          kind: 'thumbprint',
        );
        await (h.db.update(h.db.files)..where((t) => t.id.equals(f.id))).write(
          const FilesCompanion(lastError: Value('file_mismatch')),
        );
      });
      await show(tester);
      expect(
        find.text('Photos and signatures waiting to be uploaded: 1.'),
        findsOneWidget,
      );
      expect(find.textContaining('could not be uploaded'), findsOneWidget);
      expect(
        find.textContaining('does not match what the phone declared'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'a file refused for a missing permission names the permission and the roles that bring it',
    (tester) async {
      await tester.runAsync(() async {
        await queueHandover(h.db, n: 1);
        final f = await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(1),
          status: FileStatus.blocked,
        );
        await (h.db.update(h.db.files)..where((t) => t.id.equals(f.id))).write(
          const FilesCompanion(lastError: Value('permission_denied')),
        );
      });
      await show(tester);
      expect(
        find.textContaining('the Edit distributions permission'),
        findsOneWidget,
      );
      expect(
        find.textContaining('Country Manager, Case Worker'),
        findsOneWidget,
      );
    },
  );

  testWidgets(
    'the distributions list links to the queue only when something is saved',
    (tester) async {
      h.handler = (r) async => r.url.path == '/api/field/distributions'
          ? http.Response(jsonEncode({'items': []}), 200, headers: json)
          : http.Response('{}', 200);
      tester.view.physicalSize = const Size(360, 800);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        h.app(DistributionsScreen(session: h.session, services: h.services)),
      );
      await settle(tester);
      expect(find.byKey(const Key('open-queue')), findsNothing);

      await tester.runAsync(() => queueHandover(h.db, n: 1));
      h.services.queue.revision.value++;
      await settle(tester);
      expect(find.text('Queue (1)'), findsOneWidget);
      await tester.tap(find.byKey(const Key('open-queue')));
      await settle(tester);
      expect(find.byKey(const Key('send-now')), findsOneWidget);
    },
  );

  testWidgets(
    'a save without an answer is listed with what to do, and by whom',
    (tester) async {
      await tester.runAsync(() async {
        await openAttempt(h.db, n: 1);
        await openAttempt(h.db, n: 2, owner: 'u2', ownerName: 'Sami');
      });
      await show(tester);
      expect(find.text('NO ANSWER YET'), findsOneWidget);
      expect(find.textContaining('Fatima Abu Hasan'), findsNWidgets(2));
      expect(find.textContaining('11:00 · Hall A'), findsNWidgets(2));
      expect(
        find.textContaining('Open the family and press Save confirmation'),
        findsOneWidget,
      );
      expect(
        find.textContaining('Sami must sign in on this phone'),
        findsOneWidget,
      );
      expect(find.textContaining('Nothing is waiting'), findsNothing);
    },
  );

  testWidgets('a refused assistance record says its own reason', (
    tester,
  ) async {
    final expected = <String, Matcher>{
      'permission_denied': allOf(
        contains('the Log assistance permission'),
        contains('Case Worker, Country Manager'),
        isNot(contains('assistance_log')),
      ),
      'device_not_registered': contains('not registered for field work'),
      'field_assistance_conflict': contains('with other details'),
      'possible_duplicate': contains('similar record already exists'),
      'not_eligible': contains('eligibility check failed'),
      'brand_new_code': allOf(
        contains('brand_new_code'),
        contains('Country Manager'),
      ),
    };
    final ids = <String, int>{};
    await tester.runAsync(() async {
      for (final code in expected.keys) {
        ids[code] = await h.db.enqueue(
          ownerUserId: 'u1',
          payloadJson: jsonEncode({
            'type': 'assistance',
            'distributionId': dId,
            'assistance': {'id': uuid(ids.length + 1), 'recipientId': 'r1'},
          }),
        );
      }
    });
    for (final MapEntry(key: code, value: id) in ids.entries) {
      await reject(tester, id, code, {
        if (code == 'permission_denied') ...{
          'missingPermission': 'assistance_log',
          'needsRole': 'case_worker, country_manager',
        },
      });
    }
    await show(tester, height: 3000);
    for (final MapEntry(key: code, value: id) in ids.entries) {
      expect(
        tester.widget<Text>(find.byKey(Key('queue-reason-$id'))).data,
        expected[code],
        reason: code,
      );
    }
  });

  testWidgets('each reason a file was refused for is shown', (tester) async {
    await tester.runAsync(() async {
      for (final (n, kind, error) in [
        (1, 'family_photo', 'file_mismatch'),
        (2, 'signature', 'queue_owner_only'),
        (3, 'signature', null),
      ]) {
        final f = await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(n),
          status: FileStatus.rejected,
          kind: kind,
        );
        await (h.db.update(h.db.files)..where((t) => t.id.equals(f.id))).write(
          FilesCompanion(lastError: Value(error)),
        );
      }
    });
    await show(tester);
    expect(find.textContaining('could not be uploaded: 1'), findsNWidgets(3));
    expect(find.textContaining('The uploaded family photo file'), findsOne);
    expect(find.textContaining('These records belong to'), findsOne);
    expect(find.textContaining('refused this item for a reason'), findsOne);
    expect(find.textContaining('Nothing is waiting'), findsNothing);
  });

  testWidgets('the queue refused as a whole says why, also with a new code', (
    tester,
  ) async {
    await tester.runAsync(() => queueHandover(h.db, n: 1));
    h.handler = (r) async => r.url.path == '/api/field/sync'
        ? refusal(409, 'brand_new_code')
        : http.Response('{}', 200);
    await show(tester);
    await tester.tap(find.byKey(const Key('send-now')));
    await settle(tester);
    expect(find.textContaining('brand_new_code'), findsOneWidget);
    h.services.queue.cancelRetry();
  });

  testWidgets('an empty queue says so', (tester) async {
    await show(tester);
    expect(
      find.text(
        'Nothing is waiting. Everything saved on this phone has been sent.',
      ),
      findsOneWidget,
    );
  });

  testWidgets(
    'an unreadable saved item says why and who to tell, and offers no Send again',
    (tester) async {
      late int id;
      await tester.runAsync(() async {
        id = await h.db.enqueue(payloadJson: 'not json', ownerUserId: 'u1');
        await h.services.queue.rejectUnreadable();
      });
      await show(tester);
      expect(
        tester.widget<Text>(find.byKey(Key('queue-reason-$id'))).data,
        allOf(contains('cannot be read'), contains('Country Manager')),
      );
      expect(find.byKey(Key('resend-$id')), findsNothing);
    },
  );

  testWidgets(
    'an item deleted before it was sent says so, and that the server never got it',
    (tester) async {
      late int id;
      await tester.runAsync(() async {
        id = await queueLostStub(h.db, n: 7);
      });
      await show(tester);
      expect(
        find.descendant(
          of: find.byKey(Key('queue-status-$id')),
          matching: find.text('Deleted before it was sent'),
        ),
        findsOneWidget,
      );
      expect(
        tester.widget<Text>(find.byKey(Key('queue-reason-$id'))).data,
        allOf(
          contains('more than 14 days old'),
          contains('never received it'),
          contains('Country Manager'),
        ),
      );
      expect(find.byKey(Key('resend-$id')), findsNothing);
    },
  );

  for (final lang in ['en', 'ar']) {
    testWidgets(
      'queue with lost and unreadable items golden, $lang, 360 px wide',
      (tester) async {
        await tester.runAsync(() async {
          await queueLostStub(h.db, n: 7);
          await h.db.enqueue(payloadJson: 'not json', ownerUserId: 'u1');
          await h.services.queue.rejectUnreadable();
        });
        await show(tester, user: 'u1', lang: lang);
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('../goldens/queue_lost_$lang.png'),
        );
      },
    );
  }

  for (final lang in ['en', 'ar']) {
    testWidgets('queue golden, $lang, 360 px wide', (tester) async {
      await tester.runAsync(() async {
        final sent = await queueHandover(h.db, n: 1);
        await h.db.setQueueStatus(sent, QueueStatus.sent);
        final dup = await queueHandover(h.db, n: 2);
        await h.db.setQueueStatus(dup, QueueStatus.sent);
        await (h.db.update(
          h.db.queueItems,
        )..where((t) => t.id.equals(dup))).write(
          QueueItemsCompanion(
            resultJson: Value(jsonEncode({'result': 'duplicate'})),
          ),
        );
        await queueHandover(h.db, n: 3);
        await queueHandover(h.db, n: 4, owner: 'u2', ownerName: 'Sami K.');
        final closed = await queueHandover(h.db, n: 5);
        await h.db.setQueueStatus(closed, QueueStatus.rejected);
        await (h.db.update(
          h.db.queueItems,
        )..where((t) => t.id.equals(closed))).write(
          QueueItemsCompanion(
            resultJson: Value(
              jsonEncode({
                'result': 'rejected',
                'error': 'distribution_closed',
                'params': {'needsPermission': 'approve_overrides'},
              }),
            ),
          ),
        );
        await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(3),
          status: FileStatus.pendingHandover,
        );
      });
      await show(tester, user: 'u1', lang: lang);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/queue_$lang.png'),
      );
    });
  }
}
