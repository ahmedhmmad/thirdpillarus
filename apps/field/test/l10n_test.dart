import 'dart:convert';
import 'dart:io';

import 'package:bms_field/app.dart';
import 'package:bms_field/l10n/app_localizations.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> arb(String lang) =>
    jsonDecode(File('lib/l10n/app_$lang.arb').readAsStringSync())
        as Map<String, dynamic>;

Set<String> textKeys(Map<String, dynamic> m) =>
    m.keys.where((k) => !k.startsWith('@')).toSet();

void main() {
  testWidgets('Arabic returns the Arabic text and lays out right to left', (
    tester,
  ) async {
    await tester.pumpWidget(const BmsFieldApp(locale: Locale('ar')));
    await tester.pumpAndSettle();
    final context = tester.element(find.byType(Scaffold));
    expect(AppLocalizations.of(context).common_loading, 'جارٍ التحميل...');
    expect(Directionality.of(context), TextDirection.rtl);
    expect(find.text('جارٍ التحميل...'), findsOneWidget);
  });

  testWidgets('English returns the English text and lays out left to right', (
    tester,
  ) async {
    await tester.pumpWidget(const BmsFieldApp(locale: Locale('en')));
    await tester.pumpAndSettle();
    final context = tester.element(find.byType(Scaffold));
    expect(AppLocalizations.of(context).common_loading, 'Loading...');
    expect(Directionality.of(context), TextDirection.ltr);
  });

  test('every key is in both ARB files', () {
    final en = textKeys(arb('en'));
    final ar = textKeys(arb('ar'));
    expect(en.difference(ar), isEmpty, reason: 'missing in app_ar.arb');
    expect(ar.difference(en), isEmpty, reason: 'missing in app_en.arb');
    expect(en, contains('common_loading'));
  });

  test(
    'the phone uses one Arabic name for the hub, the queue and each role',
    () {
      final ar = arb('ar');
      for (final k in textKeys(ar).where(
        (k) =>
            RegExp('^(field|errors_(hub|pin|field|device|queue|sync))_')
                .hasMatch(k),
      )) {
        expect(
          ar[k],
          isNot(
            matches(
              RegExp(
                'إخلا|أخل|يُخل|أُخل|مركز (ال)?(توزيع|اتصال)|المركز|مدير البلد|مسؤول النظام|قائمة الانتظار|[٠-٩]',
              ),
            ),
          ),
          reason: k,
        );
      }
      expect(ar['field_assistanceLog_monthly_cash'], 'نقد شهري');
      expect(ar['field_assistanceLog_medical'], 'علاج');
    },
  );

  test('both languages use the same placeholders in every message', () {
    final placeholder = RegExp(r'\{([A-Za-z_][A-Za-z0-9_]*)\}');
    final en = arb('en');
    final ar = arb('ar');
    for (final k in textKeys(en)) {
      final a = placeholder
          .allMatches(en[k] as String)
          .map((m) => m.group(1))
          .toSet();
      final b = placeholder
          .allMatches((ar[k] ?? '') as String)
          .map((m) => m.group(1))
          .toSet();
      expect(b, a, reason: 'placeholders differ for $k');
    }
  });
}
