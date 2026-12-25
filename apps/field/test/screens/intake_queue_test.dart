import 'dart:convert';

import 'package:bms_field/api/errors.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/screens/device_blocked_screen.dart';
import 'package:bms_field/screens/distributions_screen.dart';
import 'package:bms_field/screens/intake/intake_flow.dart';
import 'package:bms_field/screens/queue_screen.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/intake_support.dart';
import '../support/intake_ui.dart';
import '../support/queue_support.dart'
    show addFile, json, queueHandover, syncResponse, uuid;
import '../support/scan_harness.dart';

/// What the server refuses a registration with (plan section 3.3): code, params, and a part of the text in each language.
const refusals = <(String, Map<String, Object?>, String, String)>[
  (
    'intake_answers_invalid',
    {'problem': 'units.0.members.0.dob: invalid_date'},
    'missing or not valid',
    'ناقصة أو غير صالحة',
  ),
  (
    'intake_evidence_missing',
    {'count': 2},
    'signatures or thumbprints are missing',
    '(2)',
  ),
  ('intake_kit_unknown', {}, 'never downloaded', 'لم يُنزّل هذا الهاتف'),
  (
    'wakalah_wording_changed',
    {'current': 'v2.0', 'sent': 'v1.0'},
    'v2.0',
    'v2.0',
  ),
  ('form_version_unknown', {'version': 3}, 'version 3', '3'),
  ('consent_missing', {}, 'has not agreed', ''),
  ('invalid_id_number', {}, '5 to 32', '32'),
  ('invalid_document_type', {}, 'document type', ''),
  (
    'permission_denied',
    {
      'missingPermission': 'intake',
      'needsRole': 'intake_only, case_worker, country_manager',
    },
    'Register families',
    'تسجيل',
  ),
  (
    'sync_item_invalid',
    {'problem': 'intake.payload: too_big'},
    'could not read this registration',
    'قراءة هذا التسجيل',
  ),
];

void main() {
  setUpAll(() async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    await loadIcons();
  });

  final start = DateTime.utc(2026, 12, 20, 9);
  late ScanHarness h;
  late List<Map<String, dynamic>> sent;
  setUp(() async {
    h = ScanHarness(now: start)..offline = true;
    h.services.connection.report(false);
    sent = [];
    h.handler = (r) async {
      if (r.url.path != '/api/field/sync') {
        return http.Response('{"items":[]}', 200, headers: json);
      }
      sent.add(jsonDecode(r.body) as Map<String, dynamic>);
      return syncResponse(r, null);
    };
    await signInToRegister(h.db);
    await putKit(h.db);
  });
  tearDown(() => h.close());

  Future<void> show(
    WidgetTester tester, {
    String lang = 'en',
    double height = 1500,
    double width = 360,
  }) async {
    tester.view.physicalSize = Size(width, height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final s = (await tester.runAsync(
      () async => Session.fromRow((await h.db.currentSession())!),
    ))!;
    await tester.pumpWidget(
      h.app(
        QueueScreen(key: UniqueKey(), session: s, services: h.services),
        lang: lang,
      ),
    );
    await real(tester);
  }

  /// The server's answer as the sender writes it down.
  Future<void> answered(
    int row,
    QueueStatus status,
    Map<String, Object?> result,
  ) => (h.db.update(h.db.queueItems)..where((t) => t.id.equals(row))).write(
    QueueItemsCompanion(
      status: Value(status),
      resultJson: Value(jsonEncode(result)),
    ),
  );

  Future<int> refused(
    int n,
    String code,
    Map<String, Object?> params, {
    String owner = 'u1',
    DateTime? at,
  }) async {
    await putDraft(
      h.db,
      n: n,
      owner: owner,
      changed: at ?? start,
      finishedAt: at ?? start,
    );
    final row = await queueIntake(h.db, n: n, owner: owner, at: at);
    await answered(row, QueueStatus.rejected, {
      'result': 'rejected',
      'error': code,
      'params': params,
    });
    return row;
  }

  String reason(WidgetTester tester, int row) =>
      tester.widget<Text>(find.byKey(Key('queue-reason-$row'))).data!;

  for (final lang in ['en', 'ar']) {
    screenTest('every refusal is in words, with a way on, $lang', (
      tester,
    ) async {
      final rows = <int>[];
      await tester.runAsync(() async {
        for (final (i, (code, params, _, _)) in refusals.indexed) {
          rows.add(await refused(i + 1, code, params));
        }
      });
      await show(tester, lang: lang, height: 5000);
      for (final (i, (code, params, en, ar)) in refusals.indexed) {
        final text = reason(tester, rows[i]);
        expect(text, contains(lang == 'en' ? en : ar), reason: code);
        expect(
          text,
          allOf(
            isNot(contains(code)),
            isNot(matches(RegExp('[a-z]_[a-z]|{|}'))),
            isNot(contains('${params['problem'] ?? 'units.0'}')),
          ),
          reason: code,
        );
        final again = const {
          'permission_denied',
          'intake_kit_unknown',
        }.contains(code);
        expect(
          find.byKey(Key('resend-${rows[i]}')),
          again ? findsOneWidget : findsNothing,
          reason: code,
        );
        expect(
          find.byKey(Key('fix-${rows[i]}')),
          again ? findsNothing : findsOneWidget,
          reason: code,
        );
      }
    });
  }

  screenTest('one waiting shows its label, and when the family signed', (
    tester,
  ) async {
    final row = await tester.runAsync(() => queueIntake(h.db, n: 1));
    await show(tester);
    expect(find.text('Registration · Secret Name'), findsOneWidget);
    expect(find.textContaining('2026-12-20'), findsOneWidget);
    expect(find.text('Waiting to be sent'), findsOneWidget);
    expect(find.byKey(Key('fix-$row')), findsNothing);
    expect(find.byKey(Key('resend-$row')), findsNothing);
  });

  screenTest('one sent without its medical answers says so', (tester) async {
    await tester.runAsync(() async {
      final row = await queueIntake(h.db, n: 1, status: QueueStatus.sent);
      await answered(row, QueueStatus.sent, {
        'result': 'accepted',
        'acceptedAt': start.toIso8601String(),
        'flags': ['medical_not_saved'],
      });
    });
    await show(tester);
    expect(find.text('Registration'), findsOneWidget);
    expect(find.text('Sent'), findsOneWidget);
    expect(
      find.textContaining('Sent without the medical answers'),
      findsOneWidget,
    );
  });

  screenTest('the owner opens a refused one at the answer it is about', (
    tester,
  ) async {
    late int row;
    late String id;
    await tester.runAsync(() async {
      id = await readyDraft(h.services);
      await h.services.intakeDrafts.finish(id, (await currentKit(h.services))!);
      row = (await h.db.select(h.db.queueItems).get()).single.id;
      await answered(row, QueueStatus.rejected, {
        'result': 'rejected',
        'error': 'intake_answers_invalid',
        'params': {'problem': 'units.0.members.1.dob: invalid_date'},
      });
    });
    await show(tester);
    await tapKey(tester, 'fix-$row');
    await real(tester, 10);
    expect(find.byType(IntakeFlowScreen), findsOneWidget);
    expect(find.byKey(const Key('refusal')), findsOneWidget);
    expect(
      find.byKey(const Key('error-units.0.members.1.dob')),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox());
    await real(tester, 10);
    final (queue, draft) = (await tester.runAsync(
      () async => (
        await h.db.select(h.db.queueItems).get(),
        await h.services.intakeDrafts.open(id, 'u1'),
      ),
    ))!;
    expect(queue, isEmpty);
    expect(draft, isNotNull);
  });

  screenTest(
    'one that this phone cannot open now stays in the queue, and says why',
    (tester) async {
      final row = (await tester.runAsync(() async {
        await h.db.delete(h.db.intakeKits).go();
        return refused(1, 'consent_missing', {});
      }))!;
      await show(tester);
      await tapKey(tester, 'fix-$row');
      expect(find.byType(IntakeFlowScreen), findsNothing);
      expect(find.textContaining('2027-01-03'), findsOneWidget);
      await tapKey(tester, 'notice-ok');
      expect(find.byKey(Key('queue-item-$row')), findsOneWidget);
    },
  );

  screenTest("another person's: no name, no button, and who can do it", (
    tester,
  ) async {
    final rows = (await tester.runAsync(
      () async => [
        await refused(1, 'consent_missing', {}, owner: 'u2'),
        await refused(2, 'permission_denied', {
          'missingPermission': 'intake',
          'needsRole': 'case_worker',
        }, owner: 'u2'),
      ],
    ))!;
    await show(tester);
    for (final row in rows) {
      expect(find.byKey(Key('fix-$row')), findsNothing);
      expect(find.byKey(Key('resend-$row')), findsNothing);
    }
    expect(find.textContaining('Secret Name'), findsNothing);
    expect(
      find.textContaining('\u2068Amina R.\u2069 must sign in on this phone'),
      findsNWidgets(2),
    );
  });

  screenTest('Send again sends one whose permission came back', (tester) async {
    final row = (await tester.runAsync(
      () => refused(1, 'permission_denied', {
        'missingPermission': 'intake',
        'needsRole': 'case_worker',
      }),
    ))!;
    h.offline = false;
    h.services.connection.report(true);
    await show(tester);
    await tapKey(tester, 'resend-$row');
    await real(tester, 10);
    expect(sent, hasLength(1));
    expect(find.text('Sent'), findsOneWidget);
    expect(find.textContaining('Secret Name'), findsNothing);
    h.services.queue.cancelRetry();
  });

  for (final (error, part) in [
    ('intake_lost', 'before the server confirmed it'),
    ('intake_files_lost', 'some of its photos or signatures'),
  ]) {
    screenTest('a deleted one ($error) shows a date and no name', (
      tester,
    ) async {
      final row = (await tester.runAsync(() async {
        final row = await queueIntake(h.db, n: 1);
        await answered(row, QueueStatus.lost, {
          'result': 'lost',
          'error': error,
        });
        return row;
      }))!;
      await show(tester);
      expect(
        reason(tester, row),
        allOf(contains('2026-12-20'), contains(part)),
      );
      final texts = [
        for (final w in tester.widgetList<Text>(
          find.descendant(
            of: find.byType(ListView),
            matching: find.byType(Text),
          ),
        ))
          (w.data ?? '').toLowerCase(),
      ].join('\n');
      expect(
        texts,
        allOf(
          isNot(contains('secret name')),
          isNot(contains('never received')),
          isNot(contains('does not have')),
          isNot(contains('before it was sent')),
          isNot(contains('before they were sent\n')),
        ),
      );
      expect(find.byKey(Key('fix-$row')), findsNothing);
      expect(find.byKey(Key('resend-$row')), findsNothing);
    });
  }

  screenTest('from day 10 one not sent says when the phone deletes it', (
    tester,
  ) async {
    late int old;
    late int fresh;
    await tester.runAsync(() async {
      old = await refused(1, 'consent_missing', {});
      await putDraft(
        h.db,
        n: 2,
        changed: start.add(const Duration(days: 9)),
        finishedAt: start,
      );
      fresh = await queueIntake(h.db, n: 2);
    });
    h.now = start.add(const Duration(days: 9));
    await show(tester);
    expect(find.byKey(Key('queue-deleted-$old')), findsNothing);
    h.now = start.add(const Duration(days: 10));
    await show(tester);
    expect(
      find.descendant(
        of: find.byKey(Key('queue-deleted-$old')),
        matching: find.textContaining('2027-01-03'),
        matchRoot: true,
      ),
      findsOneWidget,
    );
    expect(find.byKey(Key('queue-deleted-$fresh')), findsNothing);
  });

  screenTest('an unfinished one: the queue does not say all was sent', (
    tester,
  ) async {
    await tester.runAsync(() async {
      await putDraft(h.db, n: 1);
      await addFile(
        h.db,
        h.filesRoot,
        collectionId: uuid(1),
        status: FileStatus.pendingHandover,
        kind: 'intake:${uuid(50)}',
      );
    });
    await show(tester);
    expect(find.textContaining('Nothing is waiting'), findsNothing);
    expect(
      find.textContaining('Registrations not finished: 1'),
      findsOneWidget,
    );
    expect(find.byKey(const Key('files-waiting')), findsNothing);
  });

  screenTest('a refused photo or signature is named without a raw code', (
    tester,
  ) async {
    await tester.runAsync(() async {
      await queueIntake(h.db, n: 1, status: QueueStatus.sent);
      for (final (n, status, error) in [
        (50, FileStatus.rejected, 'file_mismatch'),
        (51, FileStatus.blocked, 'permission_denied'),
        (52, FileStatus.rejected, 'file_not_expected'),
      ]) {
        final f = await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(1),
          status: status,
          kind: 'intake:${uuid(n)}',
        );
        await (h.db.update(h.db.files)..where((t) => t.id.equals(f.id))).write(
          FilesCompanion(lastError: Value(error)),
        );
      }
    });
    await show(tester);
    expect(find.textContaining('photo or signature file'), findsOneWidget);
    expect(find.textContaining('Register families'), findsOneWidget);
    expect(find.textContaining('handover'), findsNothing);
  });

  group('signing out', () {
    var signedOut = 0;
    setUp(() {
      signedOut = 0;
      h.services.signedOut.addListener(() => signedOut++);
    });

    Future<void> list(WidgetTester tester, {String lang = 'en'}) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final s = (await tester.runAsync(
        () async => Session.fromRow((await h.db.currentSession())!),
      ))!;
      await tester.pumpWidget(
        h.app(
          DistributionsScreen(session: s, services: h.services),
          lang: lang,
        ),
      );
      await real(tester);
    }

    screenTest('with only an unfinished registration it asks first', (
      tester,
    ) async {
      await tester.runAsync(() => putDraft(h.db, n: 1));
      await list(tester);
      await tapKey(tester, 'sign-out');
      expect(find.text('Some registrations are not finished'), findsOneWidget);
      expect(
        find.textContaining('Registrations not finished: 1.'),
        findsOneWidget,
      );
      expect(find.textContaining('0 waiting'), findsNothing);
      await tapKey(tester, 'sign-out-keep');
      await real(tester);
      expect(signedOut, 0);
      expect(
        await tester.runAsync(() => h.db.select(h.db.intakeDrafts).get()),
        hasLength(1),
      );

      await tapKey(tester, 'sign-out');
      await tapKey(tester, 'sign-out-discard');
      await real(tester, 20);
      expect(signedOut, 1);
      expect(
        await tester.runAsync(() => h.db.select(h.db.intakeDrafts).get()),
        isEmpty,
      );
    });

    screenTest('with something to send too, it is a line of its own', (
      tester,
    ) async {
      await tester.runAsync(() async {
        await putDraft(h.db, n: 1);
        await queueHandover(h.db, n: 2, country: gaza);
      });
      await list(tester);
      await tapKey(tester, 'sign-out');
      expect(find.textContaining('Not sent yet: 1.'), findsOneWidget);
      expect(
        find.textContaining('Registrations not finished: 1.'),
        findsOneWidget,
      );
      await tapKey(tester, 'sign-out-send');
      await real(tester, 12);
      expect(find.textContaining('Not sent: 1 waiting'), findsOneWidget);
      expect(
        find.textContaining('Registrations not finished: 1.'),
        findsOneWidget,
      );
      await tapKey(tester, 'sign-out-keep');
      h.services.queue.cancelRetry();
    });

    for (final lang in ['en', 'ar']) {
      screenTest('unfinished registrations, golden, $lang', (tester) async {
        await tester.runAsync(() => putDraft(h.db, n: 1));
        await list(tester, lang: lang);
        await tapKey(tester, 'sign-out');
        await tester.pumpAndSettle();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('../goldens/sign_out_drafts_$lang.png'),
        );
      });
    }
  });

  screenTest('a wiped phone counts the unfinished registration it deleted', (
    tester,
  ) async {
    await tester.runAsync(() => putDraft(h.db, n: 1));
    await tester.pumpWidget(
      h.app(
        DeviceBlockedScreen(
          services: h.services,
          error: const ApiError(code: 'device_wipe', status: 410),
        ),
      ),
    );
    await real(tester, 25);
    expect(
      tester.widget<Text>(find.byKey(const Key('blocked-lost'))).data,
      allOf(
        contains('1 saved record was deleted'),
        contains('may not have it'),
      ),
    );
  });

  for (final lang in ['en', 'ar']) {
    screenTest('queue with registrations golden, $lang', (tester) async {
      await tester.runAsync(() async {
        await refused(1, 'wakalah_wording_changed', {
          'current': 'v2.0',
          'sent': 'v1.0',
        });
        await refused(2, 'permission_denied', {
          'missingPermission': 'intake',
          'needsRole': 'case_worker, country_manager',
        });
        await refused(3, 'consent_missing', {}, owner: 'u2');
        final lost = await queueIntake(h.db, n: 4);
        await answered(lost, QueueStatus.lost, {
          'result': 'lost',
          'error': 'intake_lost',
        });
        await queueIntake(h.db, n: 5);
        final done = await queueIntake(h.db, n: 6, status: QueueStatus.sent);
        await answered(done, QueueStatus.sent, {
          'result': 'accepted',
          'acceptedAt': start.toIso8601String(),
          'flags': ['medical_not_saved'],
        });
        await putDraft(h.db, n: 7);
      });
      h.now = start.add(const Duration(days: 10));
      await show(tester, lang: lang, height: 2300);
      await tester.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/queue_registrations_$lang.png'),
      );
    });
  }

  for (final lang in ['en', 'ar']) {
    screenTest('fits 320 px at 200% text, $lang', (tester) async {
      await tester.runAsync(() async {
        await refused(1, 'consent_missing', {});
        await refused(2, 'permission_denied', {
          'missingPermission': 'intake',
          'needsRole': 'case_worker',
        });
      });
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await show(tester, lang: lang, width: 320, height: 5000);
      expect(tester.takeException(), isNull);
    });
  }
}
