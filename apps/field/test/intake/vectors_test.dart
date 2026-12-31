import 'dart:convert';
import 'dart:io';

import 'package:bms_field/intake/checks.dart';
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/intake/payload.dart';
import 'package:bms_field/intake/signers.dart';
import 'package:flutter_test/flutter_test.dart';

/// `packages/shared/src/intake-vectors.json` also holds the web form and the shared schema: a rule changed on one side fails there.
void main() {
  final file = jsonDecode(
    File('../../packages/shared/src/intake-vectors.json').readAsStringSync(),
  ) as Map<String, dynamic>;
  final vectors = List<Map<String, dynamic>>.from(file['vectors'] as List);
  Object? plain(Object? v) => jsonDecode(jsonEncode(v));

  IntakeContext contextOf(Map<String, dynamic> v, {bool settings = true}) =>
      IntakeContext(
        today: DateTime.parse('${v['today']}T12:00:00Z'),
        country: v['country'] as String,
        phoneCode: v['phoneCode'] as String,
        currency: v['currency'] as String,
        includeMedical: v['includeMedical'] as bool,
        questions: {
          if (settings) ...file['defaultQuestions'] as Map<String, dynamic>,
          if (settings) ...v['questions'] as Map<String, dynamic>,
        },
        versions: Map<String, String>.from(file['versions'] as Map),
      );

  test('there are vectors', () => expect(vectors.length, greaterThan(85)));

  for (final v in vectors) {
    group(v['name'] as String, () {
      late IntakeForm form;
      setUp(
        () => form = IntakeForm.fromJson(v['form'] as Map<String, dynamic>),
      );
      List<Object?> problems({bool settings = true}) => [
        for (final p in intakeProblems(form, contextOf(v, settings: settings)))
          {'path': p.path, 'key': p.key},
      ];

      test('payload', () {
        expect(plain(intakePayload(form, contextOf(v))), v['payload']);
      });

      test('problems', () {
        expect(problems(), v['problems']);
        // A phone that could not read the settings gives the answers of the default form.
        if ((v['questions'] as Map).isEmpty) {
          expect(problems(settings: false), v['problems']);
        }
      });

      test('signers', () {
        expect(signersOf(form, contextOf(v).today), v['signers']);
      });

      test('the saved answers read back the same', () {
        final saved = plain(form.toJson()) as Map<String, dynamic>;
        expect(plain(IntakeForm.fromJson(saved).toJson()), saved);
        for (final e in (v['form'] as Map<String, dynamic>).entries) {
          if (e.key != 'medical') expect(saved[e.key], e.value, reason: e.key);
        }
      });
    });
  }
}
