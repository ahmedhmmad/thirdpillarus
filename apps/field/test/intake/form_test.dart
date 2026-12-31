import 'dart:convert';

import 'package:bms_field/intake/form.dart';
import 'package:bms_field/intake/payload.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:intl/intl.dart';

void main() {
  test('a date chosen in the Arabic app is stored in Latin digits', () async {
    await initializeDateFormatting('ar_EG');
    Intl.defaultLocale = 'ar_EG';
    addTearDown(() => Intl.defaultLocale = null);
    final picked = DateTime(2016, 5, 1);
    expect(DateFormat.yMd().format(picked), isNot(contains('2016')));
    expect(intakeDate(picked), '2016-05-01');
    expect(intakeDate(DateTime(987, 12, 31)), '0987-12-31');
  });

  test('renting is asked of a displaced family only, and kept in a draft', () {
    final context = IntakeContext(
      today: DateTime(2026, 12, 31),
      phoneCode: '+20',
      currency: 'EGP',
      includeMedical: false,
      questions: const {},
      versions: const {},
    );
    Object? sent(String housing, String answer) => intakePayload(
      IntakeForm.fromJson(
        (IntakeForm.initial()
              ..housing = housing
              ..wouldRent = answer)
            .toJson(),
      ),
      context,
    )['wouldRent'];
    expect(sent('displaced', 'yes'), true);
    expect(sent('displaced', 'no'), false);
    expect(sent('displaced', ''), isNull);
    expect(sent('renting', 'yes'), isNull);
  });

  group('the family type', () {
    test('two parents: a married man, and the wife is added once', () {
      final f = IntakeForm.initial()..chooseFamilyType('two_parents');
      expect(
        (f.adults.first.gender, f.adults.first.maritalStatus),
        ('male', 'married'),
      );
      final wife = f.adults.last;
      expect(
        (wife.relation, wife.gender, wife.maritalStatus),
        ('wife', 'female', 'married'),
      );
      f.chooseFamilyType('two_parents');
      expect(f.adults, hasLength(2));
      expect(f.adults.last.key, wife.key);
    });

    test(
      'another type takes the wives off, with what was answered about them',
      () {
        final f = IntakeForm.initial()..chooseFamilyType('two_parents');
        final wife = f.adults.last.key;
        f
          ..medical = {wife: IntakeMedical()}
          ..unticked = [wife]
          ..chooseFamilyType('single_mother');
        expect(f.adults.single.gender, 'female');
        expect(f.medical, isEmpty);
        expect(f.unticked, isEmpty);
      },
    );

    test('no children: the children go and the other adults stay; elderly: only the applicant', () {
      final f = IntakeForm.initial()
        ..adults.add(IntakePerson.fresh('a', relation: 'mother'))
        ..children.add(IntakePerson.fresh('c'))
        ..chooseFamilyType('no_children');
      expect((f.adults.length, f.children.length), (2, 0));
      f
        ..children.add(IntakePerson.fresh('c'))
        ..chooseFamilyType('elderly');
      expect((f.adults.length, f.children.length), (1, 0));
    });

    test(
      'parents get their own unit with two parents, unless the worker chose',
      () {
        final f = IntakeForm.initial()..chooseFamilyType('two_parents');
        final father = IntakePerson.fresh('a');
        final mother = IntakePerson.fresh('a');
        f.adults.addAll([father, mother]);
        f
          ..chooseRelation(father.key, 'father')
          ..chooseRelation(mother.key, 'mother');
        expect([father.gender, mother.gender], ['male', 'female']);
        expect([father.ownUnit, mother.ownUnit], [true, true]);
        mother
          ..ownUnit = true
          ..ownUnitSet = true;
        f.chooseFamilyType('single_mother');
        expect([father.ownUnit, mother.ownUnit], [false, true]);
      },
    );
  });

  test('removing a person removes their medical, document, consent and messaging answers', () {
    final f = IntakeForm.initial()..chooseFamilyType('single_mother');
    final gone = IntakePerson.fresh('c');
    final stays = IntakePerson.fresh('c')..attachedTo = gone.key;
    f.children.addAll([gone, stays]);
    for (final p in f.people) {
      f.medical[p.key] = IntakeMedical();
      f.wakalah[p.key] = IntakeWakalah(on: true);
      f.messaging[p.key] = IntakeMessaging(sms: true);
      f.missing.add(MissingDocument(personKey: p.key));
      f.unticked.add(p.key);
    }
    f.removePerson(gone.key);
    expect(jsonEncode(f.toJson()), isNot(contains(gone.key)));
    final left = [f.adults.single.key, stays.key];
    expect(f.medical.keys, left);
    expect(f.wakalah.keys, left);
    expect(f.messaging.keys, left);
    expect(f.missing.map((m) => m.personKey), left);
    expect(f.unticked, left);

    f.removePerson(f.adults.single.key);
    expect(f.adults, hasLength(1), reason: 'the applicant stays');
  });

  test(
    'person keys are random, short enough for the server, and never the same',
    () {
      final keys = {for (var i = 0; i < 500; i++) IntakePerson.fresh('a').key};
      expect(keys, hasLength(500));
      expect(keys.every((k) => k.length <= 64), isTrue);
    },
  );

  test('an unknown key or a wrong value in saved answers is ignored, so an app update never breaks a draft', () {
    final f = IntakeForm.initial()
      ..chooseFamilyType('single_mother')
      ..governorate = 'Gaza';
    final saved = f.toJson();
    final read = IntakeForm.fromJson({
      ...saved,
      'fromALaterVersion': {'x': 1},
      'area': 5,
      'medical': ['not', 'a', 'map'],
      'wakalah': {'someone': 7},
      'unticked': [1, 'a1'],
      'adults': [
        {...f.adults.single.toJson(), 'later': true},
        'not a person',
      ],
    });
    expect(read.governorate, 'Gaza');
    expect(read.area, '');
    expect(read.medical, isEmpty);
    expect(read.wakalah, isEmpty);
    expect(read.unticked, ['a1']);
    expect(read.adults.single.key, f.adults.single.key);
    expect(IntakeForm.fromJson(const {}).adults, isEmpty);
  });

  test('an ID number counts without its separators, in any digits', () {
    expect(isValidIdNumber(' ٤٠١-٢٣٤ 567 '), isTrue);
    expect(canonicalId(' ab ٤٠١-٢ '), 'AB4012');
    expect(isValidIdNumber('----'), isFalse);
    expect(isValidIdNumber('1234'), isFalse);
  });
}
