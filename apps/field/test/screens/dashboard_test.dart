import 'dart:convert' show jsonEncode, utf8;
import 'dart:io';
import 'dart:ui' as ui;

import 'package:bms_field/data/db.dart';
import 'package:bms_field/env.dart';
import 'package:bms_field/l10n/app_localizations.dart';
import 'package:bms_field/screens/home_screen.dart';
import 'package:drift/drift.dart' show Value, driftRuntimeOptions;
import 'package:flutter/foundation.dart'
    show debugDefaultTargetPlatformOverride;
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/queue_support.dart';
import '../support/scan_harness.dart';

void main() {
  setUpAll(() async {
    driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
    final icons = FontLoader('MaterialIcons')
      ..addFont(rootBundle.load('fonts/MaterialIcons-Regular.otf'));
    await icons.load();
  });
  late ScanHarness h;
  setUp(() async {
    h = ScanHarness(now: DateTime(2026, 12, 20, 11));
    h.services.connection.report(true);
    h.handler = (r) async => http.Response('{"items":[]}', 200);
    await h.seed(
      recipients: [recipientJson(id: 'r1', name: 'Fatima')],
    );
  });
  tearDown(() => h.close());
  Future<void> real(WidgetTester tester, [int rounds = 5]) async {
    for (var i = 0; i < rounds; i++) {
      await tester.runAsync(
        () => Future<void>.delayed(const Duration(milliseconds: 50)),
      );
      await tester.pump(const Duration(milliseconds: 50));
    }
  }

  for (final lang in ['en', 'ar']) {
    testWidgets('account, language and distribution details in $lang', (
      tester,
    ) async {
      h.handler = (_) async => http.Response(
        jsonEncode({
          'items': [
            {
              'id': '11000000-0000-4000-8000-000000000020',
              'date': '2026-12-20',
              'title': 'Morning',
              'status': 'scheduled',
              'lateUntil': '2026-12-23',
              'location': {'name': 'Hall', 'address': 'Test street'},
              'stations': [
                {'id': 'test', 'name': 'Desk B'},
              ],
            },
          ],
        }),
        200,
        headers: json,
      );
      await tester.runAsync(() => signInAs(h.db));
      await tester.pumpWidget(
        h.app(
          HomeScreen(session: h.session, services: h.services),
          lang: lang,
        ),
      );
      await real(tester, 10);
      await tester.tap(find.byKey(const Key('open-account')));
      await tester.pumpAndSettle();
      expect(find.textContaining(Env.appVersion), findsOneWidget);
      final next = lang == 'ar' ? 'en' : 'ar';
      await tester.tap(find.byKey(Key('language-$next')));
      await real(tester, 5);
      await tester.pumpAndSettle();
      expect(h.services.language.value?.languageCode, next);
      h.services.language.value = null;
      await tester.runAsync(h.services.restoreLanguage);
      expect(h.services.language.value?.languageCode, next);
      await tester.tap(find.byKey(const Key('distribution-details')));
      await tester.pumpAndSettle();
      expect(find.text('Desk B'), findsOneWidget);
      expect(find.text('Test street'), findsOneWidget);
      expect(find.textContaining('2026-12-23'), findsOneWidget);
    });

    if (const bool.fromEnvironment('FIELD_STORE_PREVIEWS')) {
      for (final (platform, width, height, ratio) in [
        (TargetPlatform.android, 1080, 1920, 3.0),
        (TargetPlatform.iOS, 1320, 2868, 3.0),
        (TargetPlatform.iOS, 2064, 2752, 2.0),
      ]) {
        testWidgets('synthetic preview $lang $width', (tester) async {
          debugDefaultTargetPlatformOverride = platform;
          addTearDown(() => debugDefaultTargetPlatformOverride = null);
          tester.view.physicalSize = Size(width.toDouble(), height.toDouble());
          tester.view.devicePixelRatio = ratio;
          addTearDown(tester.view.reset);
          final ar = lang == 'ar';
          h.handler = (_) async => http.Response.bytes(
            utf8.encode(
              jsonEncode({
                'items': [
                  for (final day in [20, 21])
                    {
                      'id': '11000000-0000-4000-8000-0000000000$day',
                      'refCode': 'DST-$day',
                      'title': day == 20
                          ? (ar ? 'الفترة الصباحية' : 'Morning session')
                          : (ar ? 'الفترة المسائية' : 'Afternoon session'),
                      'date': '2026-12-$day',
                      'status': 'scheduled',
                      'location': {
                        'name': ar ? 'القاعة الرئيسية' : 'Main hall',
                        'address': '',
                      },
                    },
                ],
              }),
            ),
            200,
            headers: json,
          );
          await tester.runAsync(() => signInAs(h.db));
          const key = Key('store-frame');
          await tester.pumpWidget(
            RepaintBoundary(
              key: key,
              child: h.app(
                HomeScreen(session: h.session, services: h.services),
                lang: lang,
              ),
            ),
          );
          await real(tester, 15);
          for (final id in ['home', 'tools']) {
            await tester.tap(find.byKey(Key('nav-$id')));
            await tester.pumpAndSettle();
            final boundary = tester.renderObject<RenderRepaintBoundary>(
              find.byKey(key),
            );
            await tester.runAsync(() async {
              final image = await boundary.toImage(pixelRatio: ratio);
              expect((image.width, image.height), (width, height));
              final png = await image.toByteData(
                format: ui.ImageByteFormat.png,
              );
              image.dispose();
              final file = File(
                '../../docs/store/previews/${width}x$height/${lang}_$id.png',
              );
              await file.parent.create(recursive: true);
              await file.writeAsBytes(png!.buffer.asUint8List());
            });
          }
          debugDefaultTargetPlatformOverride = null;
        });
      }
    }

    testWidgets('home counts files that are still on the phone, $lang', (
      tester,
    ) async {
      await tester.runAsync(() => signInAs(h.db));
      late StoredFile file;
      await tester.runAsync(() async {
        await queueLostStub(h.db, n: 9);
        file = await addFile(
          h.db,
          h.filesRoot,
          collectionId: uuid(1),
          status: FileStatus.ready,
          kind: 'family_photo',
        );
      });
      await tester.pumpWidget(
        h.app(
          HomeScreen(session: h.session, services: h.services),
          lang: lang,
        ),
      );
      await real(tester, 10);
      Finder count(String n) => find.descendant(
        of: find.byKey(const Key('home-summary')),
        matching: find.text(n),
      );
      expect(count('2'), findsOneWidget);
      await tester.runAsync(
        () => (h.db.update(h.db.files)..where((t) => t.id.equals(file.id)))
            .write(const FilesCompanion(status: Value(FileStatus.uploaded))),
      );
      h.services.uploader.revision.value++;
      await real(tester, 5);
      expect(count('1'), findsOneWidget);
    });

    testWidgets('a language that cannot be saved says so in $lang', (
      tester,
    ) async {
      await tester.runAsync(() => signInAs(h.db));
      await tester.pumpWidget(
        h.app(
          HomeScreen(session: h.session, services: h.services),
          lang: lang,
        ),
      );
      await real(tester, 10);
      await tester.runAsync(() => h.db.customStatement('drop table meta'));
      await tester.tap(find.byKey(const Key('open-account')));
      await tester.pumpAndSettle();
      await tester.tap(
        find.byKey(Key('language-${lang == 'ar' ? 'en' : 'ar'}')),
      );
      await real(tester, 5);
      await tester.pumpAndSettle();
      final t = AppLocalizations.of(tester.element(find.byType(HomeScreen)));
      expect(
        find.descendant(
          of: find.byType(AlertDialog),
          matching: find.text(t.field_home_languageError),
        ),
        findsOneWidget,
      );
      expect(h.services.language.value, isNull);
    });

    testWidgets('signed-in dashboard and tools golden in $lang', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.runAsync(() => signInAs(h.db));
      await tester.pumpWidget(
        h.app(
          HomeScreen(session: h.session, services: h.services),
          lang: lang,
        ),
      );
      await real(tester, 10);
      for (final id in ['home', 'tools']) {
        await tester.tap(find.byKey(Key('nav-$id')));
        await tester.pumpAndSettle();
        await expectLater(
          find.byType(HomeScreen),
          matchesGoldenFile('../goldens/${id}_$lang.png'),
        );
      }
    });

    testWidgets('signed-in destinations support double text in $lang', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 780);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      tester.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      await tester.runAsync(() => signInAs(h.db));
      await tester.pumpWidget(
        h.app(
          HomeScreen(session: h.session, services: h.services),
          lang: lang,
        ),
      );
      await real(tester, 10);
      for (final id in ['home', 'distributions', 'tools']) {
        final button = find.byKey(Key('nav-$id'));
        expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
        await tester.tap(button);
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
      }
    });
  }
}
