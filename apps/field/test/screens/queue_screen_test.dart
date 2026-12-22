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
  }) async {
    tester.view.physicalSize = const Size(360, 1500);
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
          '2 handovers by Sami K. are waiting. Sami K. or a Country Manager of GZ must sign in to send them.',
        ),
        findsOneWidget,
      );
      await tester.tap(find.byKey(const Key('send-now')));
      await settle(tester);
      expect(syncs, isEmpty);
    },
  );

  testWidgets(
    'a Country Manager of that country sends them, and there is no notice',
    (tester) async {
      await tester.runAsync(() async {
        await queueHandover(h.db, n: 1, owner: 'u2', ownerName: 'Sami K.');
      });
      await show(tester, user: 'u9', name: 'Lena', leads: ['c1']);
      expect(find.textContaining('must sign in to send them'), findsNothing);
      await tester.tap(find.byKey(const Key('send-now')));
      await settle(tester);
      expect(syncs, hasLength(1));
      expect(
        (await tester.runAsync(() => h.db.queueFor('u2')))!.single.status,
        QueueStatus.sent,
      );
    },
  );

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
        find.text('Receipt files waiting to be uploaded: 1.'),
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
