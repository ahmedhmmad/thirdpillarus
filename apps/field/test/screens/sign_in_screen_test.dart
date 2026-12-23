import 'dart:async';

import 'package:bms_field/api/errors.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/l10n/app_localizations.dart';
import 'package:bms_field/screens/sign_in_screen.dart';
import 'package:bms_field/sync/queue_recovery.dart';
import 'package:bms_field/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Widget app(String lang, Future<void> Function() onSignIn) => MaterialApp(
  debugShowCheckedModeBanner: false,
  locale: Locale(lang),
  localizationsDelegates: AppLocalizations.localizationsDelegates,
  supportedLocales: AppLocalizations.supportedLocales,
  theme: AppTheme.light(languageCode: lang),
  home: SignInScreen(onSignIn: onSignIn),
);

/// Shows the screen with the logo already decoded (an asset image loads outside the fake clock).
Future<void> show(WidgetTester tester, Widget app) async {
  await tester.pumpWidget(app);
  await tester.runAsync(
    () => precacheImage(
      const AssetImage('assets/brand/logo-352.webp'),
      tester.element(find.byType(SignInScreen)),
    ),
  );
  await tester.pumpAndSettle();
}

void phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(360, 640);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
}

void main() {
  testWidgets(
    'sending the queue only: a save without an answer is named, and is no failure',
    (tester) async {
      for (final (done, texts, absent) in [
        (
          const RecoveryOutcome(ok: true, sent: true, open: 2),
          ['Saved records sent', 'without an answer yet: 2'],
          ['could not be sent'],
        ),
        (
          const RecoveryOutcome(ok: true, open: 1),
          ['without an answer yet: 1'],
          ['could not be sent', 'Saved records sent'],
        ),
        (
          const RecoveryOutcome(open: 1),
          ['could not be sent', 'without an answer yet: 1'],
          ['Saved records sent'],
        ),
        (
          const RecoveryOutcome(ok: true, sent: true),
          ['Saved records sent'],
          ['could not be sent', 'without an answer'],
        ),
      ]) {
        phone(tester);
        await show(
          tester,
          MaterialApp(
            key: UniqueKey(),
            localizationsDelegates: AppLocalizations.localizationsDelegates,
            supportedLocales: AppLocalizations.supportedLocales,
            theme: AppTheme.light(languageCode: 'en'),
            home: SignInScreen(
              onSignIn: () async {},
              hasPending: () async => true,
              onRecover: () async => done,
            ),
          ),
        );
        final button = find.text('Sign in to send my queue only');
        await tester.ensureVisible(button);
        await tester.tap(button);
        await tester.pumpAndSettle();
        for (final text in texts) {
          expect(find.textContaining(text), findsOneWidget);
        }
        for (final text in absent) {
          expect(find.textContaining(text), findsNothing);
        }
      }
    },
  );

  testWidgets('change language before authentication in both directions', (
    tester,
  ) async {
    phone(tester);
    final locale = ValueNotifier(const Locale('en'));
    addTearDown(locale.dispose);
    await show(
      tester,
      ValueListenableBuilder<Locale>(
        valueListenable: locale,
        builder: (_, value, child) => MaterialApp(
          locale: value,
          localizationsDelegates: AppLocalizations.localizationsDelegates,
          supportedLocales: AppLocalizations.supportedLocales,
          home: SignInScreen(
            onSignIn: () async => fail('unexpected authentication'),
            onLanguage: (code) async {
              locale.value = Locale(code);
            },
          ),
        ),
      ),
    );
    for (final direction in [TextDirection.rtl, TextDirection.ltr]) {
      final button = find.byIcon(Icons.language);
      await tester.ensureVisible(button);
      await tester.tap(button);
      await tester.pumpAndSettle();
      expect(Directionality.of(tester.element(button)), direction);
    }
  });

  for (final lang in ['en', 'ar']) {
    testWidgets('sign-in screen golden, $lang, 360 px wide', (tester) async {
      phone(tester);
      await show(tester, app(lang, () async {}));
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/sign_in_$lang.png'),
      );
    });

    testWidgets('sign-in screen with a refusal golden, $lang', (tester) async {
      phone(tester);
      await show(
        tester,
        app(
          lang,
          () async => throw const ApiError(
            code: 'device_other_user',
            status: 409,
            params: {'ownerName': 'ليلى'},
          ),
        ),
      );
      await tester.tap(find.byType(FilledButton));
      await tester.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/sign_in_error_$lang.png'),
      );
    });
  }

  testWidgets('English text is mirrored in Arabic: RTL direction', (
    tester,
  ) async {
    phone(tester);
    await tester.pumpWidget(app('ar', () async {}));
    await tester.pumpAndSettle();
    final dir = Directionality.of(tester.element(find.byType(SignInScreen)));
    expect(dir, TextDirection.rtl);
    expect(find.text('تسجيل الدخول'), findsOneWidget);
  });

  testWidgets('the button shows progress and is disabled while signing in', (
    tester,
  ) async {
    phone(tester);
    final done = Completer<void>();
    await tester.pumpWidget(app('en', () => done.future));
    await tester.tap(find.byType(FilledButton));
    await tester.pump();
    expect(find.text('Signing in...'), findsOneWidget);
    expect(
      tester.widget<FilledButton>(find.byType(FilledButton)).onPressed,
      isNull,
    );
    done.complete();
    await tester.pumpAndSettle();
    expect(find.text('Sign in'), findsWidgets);
  });

  testWidgets('a failed language change says so, not that sign-in failed', (
    tester,
  ) async {
    phone(tester);
    var full = true;
    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('en'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: SignInScreen(
          onSignIn: () async {},
          onLanguage: (_) async {
            if (full) throw StateError('storage full');
          },
        ),
      ),
    );
    final language = find.byIcon(Icons.language);
    await tester.ensureVisible(language);
    await tester.tap(language);
    await tester.pumpAndSettle();
    expect(find.textContaining('language could not be saved'), findsOneWidget);
    expect(find.textContaining('Sign-in failed'), findsNothing);
    full = false;
    await tester.ensureVisible(language);
    await tester.tap(language);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('sign-in-error')), findsNothing);
  });

  testWidgets('a refusal is shown as the sentence, never the code', (
    tester,
  ) async {
    phone(tester);
    await tester.pumpWidget(
      app(
        'en',
        () async => throw const ApiError(
          code: 'device_other_user',
          status: 409,
          params: {'ownerName': 'Layla'},
        ),
      ),
    );
    await tester.tap(find.byType(FilledButton));
    await tester.pumpAndSettle();
    expect(find.textContaining('already registered to Layla'), findsOneWidget);
    expect(find.textContaining('device_other_user'), findsNothing);
  });

  testWidgets(
    'cancelling shows nothing; a network failure says to check the connection; no access says so',
    (tester) async {
      phone(tester);
      Object? next = const SignInCancelled();
      await tester.pumpWidget(app('en', () async => throw next!));
      await tester.tap(find.byType(FilledButton));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('sign-in-error')), findsNothing);
      expect(find.textContaining('failed'), findsNothing);

      next = const ApiUnreachable('timeout');
      await tester.tap(find.byType(FilledButton));
      await tester.pumpAndSettle();
      expect(find.textContaining('Sign-in failed'), findsOneWidget);

      next = const ApiError(code: 'http_403', status: 403);
      await tester.tap(find.byType(FilledButton));
      await tester.pumpAndSettle();
      expect(find.textContaining('no access'), findsOneWidget);

      next = const NotConfigured();
      await tester.tap(find.byType(FilledButton));
      await tester.pumpAndSettle();
      expect(find.textContaining('not set up'), findsOneWidget);
    },
  );
}
