import 'dart:convert';
import 'dart:io';

import 'package:bms_field/api/errors.dart';
import 'package:bms_field/l10n/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Future<String> textFor(WidgetTester tester, ApiError error, String lang) async {
  late String out;
  await tester.pumpWidget(
    MaterialApp(
      locale: Locale(lang),
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      home: Builder(
        builder: (context) {
          out = errorText(context, error);
          return const SizedBox();
        },
      ),
    ),
  );
  return out;
}

void main() {
  testWidgets(
    'device_other_user in Arabic is the sentence with the name, never the code',
    (tester) async {
      final text = await textFor(
        tester,
        const ApiError(
          code: 'device_other_user',
          status: 409,
          params: {'ownerName': 'ليلى'},
        ),
        'ar',
      );
      expect(text, contains('ليلى'));
      expect(text, contains('هذا الهاتف مسجّل بالفعل'));
      expect(text, isNot(contains('device_other_user')));
      expect(text, isNot(contains('{')));
    },
  );

  testWidgets('the same in English', (tester) async {
    final text = await textFor(
      tester,
      const ApiError(
        code: 'device_other_user',
        status: 409,
        params: {'ownerName': 'Layla'},
      ),
      'en',
    );
    expect(text, startsWith('This phone is already registered to Layla'));
  });

  testWidgets('a role param reads as a role name, not as its code', (
    tester,
  ) async {
    final text = await textFor(
      tester,
      const ApiError(
        code: 'queue_owner_only',
        status: 403,
        params: {'ownerName': 'Sami', 'needsRole': 'country_manager'},
      ),
      'en',
    );
    expect(text, contains('Sami'));
    expect(text, contains('Country Manager'));
    expect(text, isNot(contains('country_manager')));
  });

  testWidgets('a missing permission names it and the roles that bring it', (
    tester,
  ) async {
    const refused = ApiError(
      code: 'permission_denied',
      status: 403,
      params: {
        'missingPermission': 'distributions',
        'needsRole': 'country_manager, case_worker',
      },
    );
    final en = await textFor(tester, refused, 'en');
    expect(en, contains('the Edit distributions permission'));
    expect(
      en,
      contains('It usually comes with: Country Manager, Case Worker.'),
    );
    expect(en, contains('Ask a System Admin'));
    final ar = await textFor(tester, refused, 'ar');
    expect(ar, contains('تعديل التوزيعات'));
    expect(ar, contains('مدير الدولة'));
    expect(ar, contains('أخصائي الحالات'));
    expect(ar, isNot(contains('_')));
    expect(ar, isNot(contains('{')));
  });

  testWidgets('an unknown code shows the generic text, never the raw code', (
    tester,
  ) async {
    final text = await textFor(
      tester,
      const ApiError(code: 'something_new_2031', status: 500),
      'en',
    );
    expect(text, 'Something went wrong. Please try again.');
  });

  testWidgets('a missing param leaves no braces behind', (tester) async {
    final text = await textFor(
      tester,
      const ApiError(code: 'device_other_user', status: 409),
      'en',
    );
    expect(text, isNot(contains('{')));
  });

  test('every errors_<code> text in the ARB files resolves from its code', () {
    for (final lang in ['en', 'ar']) {
      final arb = jsonDecode(
        File('lib/l10n/app_$lang.arb').readAsStringSync(),
      ) as Map<String, dynamic>;
      final codes = arb.keys
          .where((k) => k.startsWith('errors_'))
          .map((k) => k.substring('errors_'.length));
      expect(codes, isNotEmpty);
      for (final code in codes) {
        expect(hasErrorText(code), isTrue, reason: '$lang: $code');
      }
    }
  });
}
