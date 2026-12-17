import 'dart:convert';

import 'package:bms_field/api/client.dart';
import 'package:bms_field/app.dart';
import 'package:bms_field/auth/device.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/auth/sign_in.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/l10n/app_localizations.dart';
import 'package:bms_field/screens/country_picker.dart';
import 'package:bms_field/screens/distributions_screen.dart';
import 'package:bms_field/security/app_lock.dart';
import 'package:bms_field/theme.dart';
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

class _Auth implements Authenticator {
  @override
  Future<bool> authenticate(String reason) async => true;
}

class _Info implements DeviceInfoSource {
  @override
  Future<DeviceDetails> read() async =>
      const DeviceDetails(model: 'Pixel', osVersion: '14');
}

class _OAuth implements OAuthFlow {
  @override
  Future<String> idToken() async => 'id-token';
}

const eg = CountryOption(id: 'c-eg', code: 'EG');
const gz = CountryOption(id: 'c-gz', code: 'GZ');

/// The choice of country when a person may run distributions in several (mockup gap: built from the app theme).
void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  late AppDatabase db;
  late AppServices services;
  late List<String?> countriesAsked;

  setUp(() {
    FlutterSecureStorage.setMockInitialValues({});
    countriesAsked = [];
    db = AppDatabase(NativeDatabase.memory());
    final device = DeviceIdentity(info: _Info());
    final signals = ApiSignals();
    final api = ApiClient(
      baseUrl: 'https://api.example.test',
      httpClient: MockClient((r) async {
        if (r.url.path == '/api/field/distributions') {
          countriesAsked.add(r.headers['x-country-id']);
          return http.Response(
            jsonEncode({'items': <Object?>[]}),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'},
          );
        }
        return http.Response('{}', 200);
      }),
      deviceId: device.id,
      appVersion: '0.1.0',
      token: () async => 'tok',
      signals: signals,
    );
    services = AppServices(
      db: db,
      lock: AppLock(_Auth())..unlock(),
      api: api,
      signals: signals,
      signIn: SignIn(
        oauth: _OAuth(),
        api: api,
        db: db,
        device: device,
        appVersion: '0.1.0',
      ),
      clock: () => DateTime.utc(2026, 12, 20, 9),
    );
  });
  tearDown(() => db.close());

  Widget host(String lang, Widget home) => MaterialApp(
    debugShowCheckedModeBanner: false,
    locale: Locale(lang),
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    theme: AppTheme.light(languageCode: lang),
    home: home,
  );

  Future<void> size(WidgetTester tester, [double h = 700]) async {
    tester.view.physicalSize = Size(360, h);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
  }

  for (final lang in ['en', 'ar']) {
    testWidgets('the country picker golden, $lang, 360 px wide', (
      tester,
    ) async {
      await size(tester);
      await tester.pumpWidget(
        host(
          lang,
          Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: FilledButton(
                  onPressed: () =>
                      pickCountry(context, [eg, gz], current: 'c-gz'),
                  child: const Text('open'),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
      expect(find.byKey(const Key('country-picker')), findsOneWidget);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('../goldens/country_picker_$lang.png'),
      );
    });

    testWidgets(
      'the distributions screen of a person with two countries shows the switch, $lang',
      (tester) async {
        await size(tester, 520);
        await tester.pumpWidget(
          host(
            lang,
            DistributionsScreen(
              session: Session(
                userId: 'u1',
                name: lang == 'ar' ? 'سامي' : 'Sami',
                token: 'tok',
                lastOnlineContact: DateTime.utc(2026, 12, 20, 9),
                countryId: 'c-gz',
                countryCode: 'GZ',
                countries: const [eg, gz],
              ),
              services: services,
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.byKey(const Key('switch-country')), findsOneWidget);
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile(
            '../goldens/distributions_switch_country_$lang.png',
          ),
        );
      },
    );
  }

  testWidgets('a person with one country has no switch', (tester) async {
    await size(tester);
    await tester.pumpWidget(
      host(
        'en',
        DistributionsScreen(
          session: Session(
            userId: 'u1',
            name: 'Sami',
            token: 'tok',
            lastOnlineContact: DateTime.utc(2026, 12, 20, 9),
            countryId: 'c-gz',
            countryCode: 'GZ',
          ),
          services: services,
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('switch-country')), findsNothing);
  });

  testWidgets(
    'switching country from the app bar reloads that country\'s list without signing out, and keeps the queue',
    (tester) async {
      await size(tester, 800);
      await db.saveSession(
        userId: 'u1',
        name: 'Sami',
        token: 'tok',
        lastOnlineContact: DateTime.utc(2026, 12, 20, 8),
        countryId: 'c-eg',
        countryCode: 'EG',
        countriesJson: CountryOption.listToJson(const [eg, gz]),
      );
      await db.enqueue(payloadJson: '{}', ownerUserId: 'u1');
      await tester.pumpWidget(
        BmsFieldApp(locale: const Locale('en'), services: services),
      );
      await tester.pumpAndSettle();
      expect(countriesAsked.last, 'c-eg');
      expect(find.text('EG'), findsOneWidget);

      await tester.tap(find.byKey(const Key('switch-country')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('country-GZ')));
      await tester.pumpAndSettle();
      for (var i = 0; i < 5; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 30)),
        );
        await tester.pumpAndSettle();
      }

      expect(countriesAsked.last, 'c-gz');
      expect(find.text('GZ'), findsOneWidget);
      final s = (await db.currentSession())!;
      expect(
        [s.userId, s.token, s.countryId, s.countryCode],
        ['u1', 'tok', 'c-gz', 'GZ'],
      );
      expect(await db.queueFor('u1'), hasLength(1));
    },
  );

  testWidgets('closing the picker without choosing changes nothing', (
    tester,
  ) async {
    await size(tester);
    CountryOption? result = eg;
    await tester.pumpWidget(
      host(
        'en',
        Builder(
          builder: (context) => Scaffold(
            body: FilledButton(
              onPressed: () async =>
                  result = await pickCountry(context, [eg, gz]),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tapAt(const Offset(5, 5));
    await tester.pumpAndSettle();
    expect(result, isNull);
  });
}
