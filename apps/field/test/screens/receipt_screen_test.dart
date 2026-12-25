import 'dart:convert';
import 'dart:io';

import 'package:bms_field/handover/attachments.dart';
import 'package:bms_field/handover/handover_request.dart';
import 'package:bms_field/handover/photo.dart';
import 'package:bms_field/scan/distribution_info.dart';
import 'package:bms_field/scan/recipient_view.dart';
import 'package:bms_field/screens/family_screen.dart';
import 'package:bms_field/screens/receipt_screen.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart' show openAttempt, uuid;
import '../support/scan_harness.dart';

void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late ScanHarness h;

  Future<void> setUpHarness({String fundingSource = 'pool'}) async {
    // Local clock times, so the HH:mm the screens show (and the goldens) do not depend on the machine's time zone.
    h = ScanHarness(now: DateTime(2026, 12, 20, 11), realHandover: true);
    h.services.connection.report(true);
    await h.seed(
      fundingSource: fundingSource,
      recipients: [
        recipientJson(id: 'r1', name: 'Fatima Abu Hasan', ref: 'TP-GZ-00418'),
        recipientJson(
          id: 'r2',
          name: 'Samira Haddad',
          ref: 'TP-GZ-00502',
          itemKind: 'cash',
          people: [
            {
              'id': 'p9',
              'name': 'Samira Haddad',
              'role': 'head',
              'mayCollect': true,
            },
          ],
        ),
      ],
    );
  }

  setUp(setUpHarness);
  tearDown(() => h.close());

  Future<HandoverRequest> request(String id, {bool heldTrust = false}) async {
    final dist = (await DistributionInfo.load(h.db, dId))!;
    final view = (await RecipientView.local(h.db, dist, id))!;
    return HandoverRequest(
      distributionId: dId,
      countryId: 'c1',
      recipient: view,
      collectedByPersonId: id == 'r1' ? 'p-r1' : 'p9',
      method: 'scan',
      online: true,
      deviceTime: h.now!,
      staffName: 'Amina R.',
      ownerUserId: 'u1',
      stationId: sA,
      stationName: 'Hall A',
      tokenHash: 'a' * 64,
      heldTrust: heldTrust,
    );
  }

  Future<void> show(
    WidgetTester tester, {
    String id = 'r2',
    String lang = 'en',
    bool heldTrust = false,
    Size size = const Size(360, 1000),
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      h.app(
        ReceiptScreen(
          services: h.services,
          request: await request(id, heldTrust: heldTrust),
        ),
        lang: lang,
      ),
    );
    await tester.pumpAndSettle();
  }

  Future<void> sign(WidgetTester tester) async {
    final pad = find.byKey(const Key('signature-pad'));
    final g = await tester.startGesture(tester.getCenter(pad));
    await g.moveBy(const Offset(60, 20));
    await g.moveBy(const Offset(-30, 40));
    await g.moveBy(const Offset(80, -10));
    await g.up();
    await tester.pumpAndSettle();
  }

  /// A tap on Save, then lets the real work (PNG encoding, files, the fake server) finish.
  Future<void> save(WidgetTester tester) async {
    await tester.ensureVisible(find.byKey(const Key('save-receipt')));
    // Real time: the PNG encoder and the files do not run on the fake clock.
    await tester.runAsync(() async {
      await tester.tap(find.byKey(const Key('save-receipt')));
      await Future<void>.delayed(const Duration(milliseconds: 300));
    });
    // Wait (in real time, up to ~10 s) until the button is no longer busy; a loaded machine can be slow.
    for (var i = 0; i < 60; i++) {
      await tester.pump();
      if (find.text('Saving…').evaluate().isEmpty &&
          find.text('جارٍ الحفظ…').evaluate().isEmpty) {
        break;
      }
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 150)),
      );
    }
    await tester.pumpAndSettle();
  }

  FilledButton saveButton(WidgetTester tester) =>
      tester.widget<FilledButton>(find.byKey(const Key('save-receipt')));

  http.Response created() => http.Response(
    jsonEncode({'collection': {}, 'events': [], 'replay': false}),
    201,
    headers: {'content-type': 'application/json; charset=utf-8'},
  );

  List<File> storedFiles() =>
      h.filesRoot.listSync(recursive: true).whereType<File>().toList();

  testWidgets(
    'cash cannot be saved until a receipt is given; a signature saves PNG and strokes in private storage',
    (tester) async {
      h.handler = (r) async => created();
      await show(tester);
      expect(saveButton(tester).onPressed, isNull);
      expect(find.textContaining('Cash needs a receipt'), findsOneWidget);
      expect(find.text('Waiting for signature'), findsOneWidget);

      await sign(tester);
      expect(find.text('Signature captured'), findsOneWidget);
      expect(saveButton(tester).onPressed, isNotNull);

      await save(tester);
      expect(find.byKey(const Key('done-title')), findsOneWidget);
      expect(find.text('Handover recorded'), findsOneWidget);
      expect(find.textContaining('Signed on screen'), findsOneWidget);
      expect(find.textContaining('Samira Haddad'), findsWidgets);
      expect(find.textContaining('Amina R.'), findsOneWidget);

      final names = storedFiles()
          .map((f) => f.path.split(RegExp(r'[\\/]')).last)
          .toSet();
      expect(names, {'signature.png.sealed', 'signature_strokes.json.sealed'});
      // What was captured, once opened with the phone's own key.
      final opened = (await tester.runAsync(
        () async => {
          for (final f in await h.db.select(h.db.files).get())
            f.kind: await openReceiptFile(
              h.db,
              f.kind,
              f.path,
              File('${h.filesRoot.path}/${f.path}').readAsBytesSync(),
            ),
        },
      ))!;
      final png = opened['signature']!;
      expect(png.sublist(0, 8), [137, 80, 78, 71, 13, 10, 26, 10]);
      final strokes = jsonDecode(
        utf8.decode(opened['signature_strokes']!),
      ) as Map<String, dynamic>;
      expect(strokes['width'], 1400);
      expect((strokes['strokes'] as List).single, hasLength(4));
      expect(await h.db.queueFor('u1'), isEmpty);
    },
  );

  testWidgets('Clear takes the ink away and cash is blocked again', (
    tester,
  ) async {
    await show(tester);
    await sign(tester);
    await tester.tap(find.byKey(const Key('clear-pad')));
    await tester.pump();
    expect(find.text('Waiting for signature'), findsOneWidget);
    expect(saveButton(tester).onPressed, isNull);
  });

  testWidgets('a supporting document cannot substitute for a cash receipt', (
    tester,
  ) async {
    await h.db.customStatement('update distributions set manifest_json = ?', [
      '{"attachments":true}',
    ]);
    h.photoCamera.next = tinyPng;
    await show(tester, size: const Size(400, 1500));
    await tester.tap(find.byKey(const Key('capture-document')));
    await tester.pumpAndSettle();
    expect(h.resizer.shrunk, hasLength(1));
    expect(saveButton(tester).onPressed, isNull);
    await tester.tap(find.byIcon(Icons.delete_outline));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.delete_outline), findsNothing);
  });

  testWidgets(
    'a thumbprint photo is shrunk by the resizer and uploaded as the receipt',
    (tester) async {
      h.handler = (r) async => created();
      h.photoCamera.next = tinyPng;
      await show(tester);
      await tester.tap(find.byKey(const Key('tab-thumbprint')));
      await tester.pumpAndSettle();
      expect(saveButton(tester).onPressed, isNull);
      await tester.tap(find.byKey(const Key('take-photo')));
      await tester.pumpAndSettle();
      expect(h.photoCamera.opened, 1);
      expect(h.resizer.shrunk, hasLength(1));
      expect(find.text('Photo attached'), findsOneWidget);
      expect(saveButton(tester).onPressed, isNotNull);

      await save(tester);
      expect(
        find.text('Thumbprint photo'),
        findsNothing,
      ); // inside the done line
      expect(find.textContaining('Thumbprint photo'), findsOneWidget);
      final body = jsonDecode(h.requests.single.body) as Map<String, dynamic>;
      expect(body['receipt'], 'thumbprint');
      expect((body['files'] as List).single['kind'], 'thumbprint');
      expect(
        storedFiles().single.path.endsWith('thumbprint.jpg.sealed'),
        isTrue,
      );
    },
  );

  for (final scope in [
    null,
    'u1/c1/$dId/r1/p9/document',
    'u2/c1/$dId/r2/p9/thumbprint',
  ]) {
    testWidgets('a lost camera result requires the same handover ($scope)', (
      tester,
    ) async {
      if (scope != null) {
        await h.db.customStatement(
          "insert into meta (key,value) values ('camera.pending',?)",
          [scope],
        );
      }
      h.photoCamera.lost = tinyPng;
      await show(tester);
      expect(h.resizer.shrunk, isEmpty);
      expect(find.byKey(const Key('photo-preview')), findsNothing);
      expect(saveButton(tester).onPressed, isNull);
    });
  }

  testWidgets(
    'the photo of a registration is not asked for, and its note stays',
    (tester) async {
      await h.db.customStatement(
        "insert into meta (key,value) values ('camera.pending',?)",
        ['intake/x/a1/consent_thumbprint/'],
      );
      h.photoCamera.lost = tinyPng;
      await show(tester);
      expect(h.photoCamera.lost, isNotNull);
      expect(await h.db.select(h.db.meta).get(), hasLength(1));
      expect(find.byKey(const Key('photo-preview')), findsNothing);
    },
  );

  testWidgets(
    'a photo whose result was lost when Android ended the app is picked up on return',
    (tester) async {
      await h.db.customStatement(
        "insert into meta (key,value) values ('camera.pending',?)",
        ['u1/c1/$dId/r2/p9/thumbprint'],
      );
      h.photoCamera.lost = tinyPng;
      await show(tester);
      expect(h.resizer.shrunk, hasLength(1));
      expect(find.byKey(const Key('photo-preview')), findsOneWidget);
      expect(find.text('Photo attached'), findsOneWidget);
      expect(saveButton(tester).onPressed, isNotNull);
    },
  );

  testWidgets('a photo that fails says what to do instead', (tester) async {
    h.photoCamera.next = tinyPng;
    h.resizer.failure = const ReceiptPhotoTooLarge();
    await show(tester);
    await tester.tap(find.byKey(const Key('tab-thumbprint')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('take-photo')));
    await tester.pumpAndSettle();
    expect(find.textContaining('larger than 2 MB'), findsOneWidget);
    expect(saveButton(tester).onPressed, isNull);
  });

  for (final (lang, failed, tooLarge, attached, remove) in [
    (
      'en',
      'The optional photo could not be taken',
      'or save the handover without it',
      'Family photo attached',
      'Remove the family photo',
    ),
    (
      'ar',
      'تعذّر التقاط الصورة الاختيارية',
      'أو احفظ التسليم من دونها',
      'أُرفقت صورة الأسرة',
      'إزالة صورة الأسرة',
    ),
  ]) {
    testWidgets(
      'an optional photo has its own errors, preview and labels, $lang',
      (tester) async {
        await h.db.customStatement(
          'update distributions set manifest_json = ?',
          ['{"attachments":true}'],
        );
        await show(tester, lang: lang, size: const Size(400, 1800));
        final capture = find.byKey(const Key('capture-family_photo'));
        final error = find.byKey(const Key('attachment-error'));

        h.photoCamera.failure = StateError('permission denied');
        await tester.tap(capture);
        await tester.pumpAndSettle();
        expect(
          find.descendant(of: error, matching: find.textContaining(failed)),
          findsOneWidget,
        );
        await tester.tap(find.byKey(const Key('tab-thumbprint')));
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('photo-error')), findsNothing);

        h.photoCamera
          ..failure = null
          ..next = tinyPng;
        h.resizer.failure = const ReceiptPhotoTooLarge();
        await tester.tap(capture);
        await tester.pumpAndSettle();
        expect(
          find.descendant(of: error, matching: find.textContaining(tooLarge)),
          findsOneWidget,
        );

        h.resizer.failure = null;
        await tester.tap(capture);
        await tester.pumpAndSettle();
        expect(error, findsNothing);
        expect(
          find.byKey(const Key('attachment-preview-family_photo')),
          findsOneWidget,
        );
        expect(find.text(attached), findsOneWidget);
        expect(find.byTooltip(remove), findsOneWidget);
        // The document was not taken: still offered.
        expect(find.byKey(const Key('capture-document')), findsOneWidget);
        expect(
          find.byKey(const Key('attachment-preview-document')),
          findsNothing,
        );

        await tester.tap(find.byTooltip(remove));
        await tester.pumpAndSettle();
        expect(find.text(attached), findsNothing);
        expect(capture, findsOneWidget);
      },
    );
  }

  testWidgets('the paper sheet is a receipt with no files', (tester) async {
    h.handler = (r) async => created();
    await show(tester);
    await tester.tap(find.byKey(const Key('tab-paper')));
    await tester.pumpAndSettle();
    expect(saveButton(tester).onPressed, isNull);
    await tester.tap(find.byKey(const Key('paper-toggle')));
    await tester.pumpAndSettle();
    expect(saveButton(tester).onPressed, isNotNull);
    await save(tester);
    expect(find.textContaining('Signed on paper sheet'), findsOneWidget);
    final body = jsonDecode(h.requests.single.body) as Map<String, dynamic>;
    expect(body['receipt'], 'paper');
    expect(body.containsKey('files'), isFalse);
    expect(storedFiles(), isEmpty);
  });

  testWidgets('a handover that is not cash needs no receipt', (tester) async {
    h.handler = (r) async => created();
    await show(tester, id: 'r1');
    expect(saveButton(tester).onPressed, isNotNull);
    expect(find.textContaining('A receipt is optional'), findsOneWidget);
    await save(tester);
    expect(find.text('Handover recorded'), findsOneWidget);
    expect(find.textContaining('No receipt'), findsOneWidget);
  });

  testWidgets(
    'offline, the handover is saved on the phone and the screen says it will be sent later',
    (tester) async {
      h.offline = true;
      await show(tester);
      await sign(tester);
      await save(tester);
      expect(find.byKey(const Key('done-title')), findsOneWidget);
      expect(find.textContaining('Saved on this phone'), findsOneWidget);
      expect(await h.db.queueFor('u1'), hasLength(1));
    },
  );

  testWidgets(
    'a 409 already_collected shows the Arabic sentence with the staff name, and nothing is saved',
    (tester) async {
      h.handler = (r) async => http.Response(
        jsonEncode({
          'error': 'already_collected',
          'message': 'x',
          'params': {
            'at': DateTime(2026, 12, 20, 10, 15).toUtc().toIso8601String(),
            'stationName': 'Hall A',
            'staffName': 'Omar K.',
          },
        }),
        409,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
      await show(tester, lang: 'ar');
      await sign(tester);
      await save(tester);
      expect(find.byKey(const Key('already-collected')), findsOneWidget);
      expect(find.textContaining('Omar K.'), findsOneWidget);
      expect(find.textContaining('تم الاستلام سابقًا'), findsOneWidget);
      expect(find.byKey(const Key('done-title')), findsNothing);
      expect(await h.db.queueFor('u1'), isEmpty);
      expect(storedFiles(), isEmpty);
    },
  );

  testWidgets(
    'held trust with no answer: the held-zakat message, the screen stays, nothing is queued',
    (tester) async {
      await h.close();
      await setUpHarness(fundingSource: 'held_trust');
      h.offline = true;
      await show(tester, heldTrust: true);
      await sign(tester);
      await save(tester);
      expect(
        find.text(
          'No connection. This distribution pays from held zakat and needs a connection. Try again.',
        ),
        findsOneWidget,
      );
      expect(find.byKey(const Key('save-receipt')), findsOneWidget);
      expect(await h.db.queueFor('u1'), isEmpty);
      // The files are kept under that UUID (the server may have written it): two rows, two files.
      final kept = await h.db.select(h.db.files).get();
      expect(kept, hasLength(2));
      expect(storedFiles(), hasLength(2));

      // Try again with the signal back: it goes through under the same UUID.
      h.offline = false;
      h.handler = (r) async => created();
      await save(tester);
      expect(find.byKey(const Key('done-title')), findsOneWidget);
      final after = await h.db.select(h.db.files).get();
      expect(after, hasLength(2));
      expect(
        after.every((f) => f.collectionId == kept.first.collectionId),
        isTrue,
      );
    },
  );

  for (final (lang, note, how) in [
    (
      'en',
      'An earlier save for this family has no answer yet',
      'Signed on screen',
    ),
    ('ar', 'لم يصل ردّ بعد على حفظ سابق لهذه الأسرة', 'وُقّع على الشاشة'),
  ]) {
    testWidgets(
      'opened again after a save without an answer it says so, and Save finishes that one without a new receipt ($lang)',
      (tester) async {
        await tester.runAsync(
          () => openAttempt(h.db, n: 1, recipient: 'r2', receipt: 'signature'),
        );
        h.handler = (r) async => created();
        await show(tester, lang: lang);
        expect(find.textContaining(note), findsOneWidget);
        expect(find.byKey(const Key('signature-pad')), findsNothing);
        expect(find.byKey(const Key('tab-paper')), findsNothing);
        expect(saveButton(tester).onPressed, isNotNull);

        await save(tester);
        expect(find.byKey(const Key('done-title')), findsOneWidget);
        expect(find.textContaining(how), findsOneWidget);
        final sent = jsonDecode(h.requests.single.body) as Map;
        expect(sent['id'], uuid(1));
        expect(sent['receipt'], 'signature');
      },
    );
  }

  testWidgets(
    'Confirm on the family screen leads to the receipt and, once saved, back to the scanner',
    (tester) async {
      h.handler = (r) async => created();
      tester.view.physicalSize = const Size(360, 1000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final dist = (await DistributionInfo.load(h.db, dId))!;
      final view = (await RecipientView.local(h.db, dist, 'r2'))!;
      await tester.pumpWidget(
        h.app(
          Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: TextButton(
                  key: const Key('open-family'),
                  onPressed: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) => FamilyScreen(
                        session: h.session,
                        services: h.services,
                        dist: dist,
                        recipient: view,
                        method: 'manual',
                        stationId: sA,
                        openedAt: h.now!,
                      ),
                    ),
                  ),
                  child: const Text('open'),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.byKey(const Key('open-family')));
      await tester.pumpAndSettle();
      await ScanHarness.settleImages(tester);
      await tester.ensureVisible(find.byKey(const Key('identity-check')));
      await tester.tap(find.byKey(const Key('identity-check')));
      await tester.pumpAndSettle();
      await tester.ensureVisible(find.byKey(const Key('confirm')));
      await tester.tap(find.byKey(const Key('confirm')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('save-receipt')), findsOneWidget);

      await sign(tester);
      await save(tester);
      expect(find.byKey(const Key('done-title')), findsOneWidget);
      await tester.tap(find.byKey(const Key('receipt-next')));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('open-family')), findsOneWidget);
    },
  );

  for (final lang in ['en', 'ar']) {
    testWidgets('receipt golden, signature, $lang, 360 px wide', (
      tester,
    ) async {
      await show(tester, lang: lang);
      await sign(tester);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/receipt_signature_$lang.png'),
      );
    });

    testWidgets('receipt golden, thumbprint with a photo, $lang', (
      tester,
    ) async {
      h.photoCamera.next = tinyPng;
      await show(tester, lang: lang);
      await tester.tap(find.byKey(const Key('tab-thumbprint')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('take-photo')));
      await tester.pumpAndSettle();
      await ScanHarness.settleImages(tester);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/receipt_thumbprint_$lang.png'),
      );
    });

    testWidgets('receipt golden, paper sheet, $lang', (tester) async {
      await show(tester, lang: lang);
      await tester.tap(find.byKey(const Key('tab-paper')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('paper-toggle')));
      await tester.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/receipt_paper_$lang.png'),
      );
    });

    testWidgets('receipt golden, recorded, $lang', (tester) async {
      h.handler = (r) async => created();
      await show(tester, lang: lang);
      await sign(tester);
      await save(tester);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/receipt_done_$lang.png'),
      );
    });

    testWidgets('receipt golden, already collected, $lang', (tester) async {
      h.handler = (r) async => http.Response(
        jsonEncode({
          'error': 'already_collected',
          'message': 'x',
          'params': {
            'at': DateTime(2026, 12, 20, 10, 15).toUtc().toIso8601String(),
            'stationName': 'Hall A',
            'staffName': 'Omar K.',
          },
        }),
        409,
        headers: {'content-type': 'application/json; charset=utf-8'},
      );
      await show(tester, lang: lang);
      await sign(tester);
      await save(tester);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/receipt_already_$lang.png'),
      );
    });
  }
}
