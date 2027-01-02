import 'dart:convert';

import 'package:bms_field/intake/answers.dart' show personFacts;
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/intake/kit.dart';
import 'package:bms_field/intake/payload.dart';
import 'package:bms_field/intake/questions_data.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:intl/intl.dart';

import '../support/intake_support.dart' show documentTypes, kitJson;
import '../support/queue_support.dart' show uuid;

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
          ..agreed = [wife]
          ..chooseFamilyType('single_mother');
        expect(f.adults.single.gender, 'female');
        expect(f.medical, isEmpty);
        expect(f.agreed, isEmpty);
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
      f.agreed.add(p.key);
    }
    f.removePerson(gone.key);
    expect(jsonEncode(f.toJson()), isNot(contains(gone.key)));
    final left = [f.adults.single.key, stays.key];
    expect(f.medical.keys, left);
    expect(f.wakalah.keys, left);
    expect(f.messaging.keys, left);
    expect(f.missing.map((m) => m.personKey), left);
    expect(f.agreed, left);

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
      'agreed': [1, 'a1'],
      'adults': [
        {...f.adults.single.toJson(), 'later': true},
        'not a person',
      ],
    });
    expect(read.governorate, 'Gaza');
    expect(read.area, '');
    expect(read.medical, isEmpty);
    expect(read.wakalah, isEmpty);
    expect(read.agreed, ['a1']);
    expect(read.adults.single.key, f.adults.single.key);
    expect(IntakeForm.fromJson(const {}).adults, isEmpty);
  });

  group('a registration started before the question list', () {
    Map<String, dynamic> old() => {
      'familyType': 'single_mother',
      'adults': [
        {
          'key': 'a1',
          'nameArParts': {
            'first': 'هدى',
            'father': 'محمود',
            'grandfather': 'خليل',
            'family': 'تجربة',
          },
          'maritalStatus': 'widowed',
          'hasChildrenWithThem': true,
        },
      ],
      'children': [
        {'key': 'c1', 'kind': 'own'},
      ],
      'details': 'Street 5, floor 2',
      'medical': {
        'c1': {'condition': 'asthma', 'urgency': 'urgent'},
      },
      'missing': [
        {'personKey': 'a1', 'documentTypeId': uuid(900), 'reason': 'never_had'},
        {'personKey': 'c1', 'documentTypeId': uuid(902), 'reason': 'lost'},
        {'personKey': 'c1', 'documentTypeId': uuid(904), 'reason': 'other'},
        {'personKey': 'c1', 'documentTypeId': uuid(999), 'reason': 'lost'},
      ],
      'wakalahAck': false,
      // Everyone was ticked beforehand then, so it says nothing about who agreed.
      'unticked': <String>[],
    };
    List<String> fieldsOf(String type) => [
      for (final (n, _, _, field) in documentTypes)
        if (uuid(n) == type) field,
    ];

    test('keeps every answer, in its new place', () {
      final f = IntakeForm.fromJson(old());
      final mother = f.adults.single;
      expect(mother.nameAr, 'هدى محمود خليل تجربة');
      expect(mother.nameArParts['father'], 'محمود خليل');
      expect(mother.answers['childrenHere'], 'yes');
      expect(f.answers, {
        'buildingName': 'Street 5, floor 2',
        'medicalNeed': 'yes',
      });
      expect(f.medical['c1']!.condition, 'asthma');
      expect(
        f.wakalahAck,
        isFalse,
        reason: 'what was not ticked then is not ticked now',
      );
      expect(f.agreed, isEmpty, reason: 'nobody ticked for themselves');
      expect(f.missing, hasLength(4));

      f.placeMissing(fieldsOf);
      expect(
        (mother.docs['idDocument']!.state, mother.docs['idDocument']!.reason),
        ('missing', 'never_had'),
      );
      expect(f.children.single.docs.map((q, d) => MapEntry(q, d.reason)), {
        'birthCertificate': 'lost',
      });
      expect(f.missing.map((m) => m.documentTypeId), [
        uuid(904),
        uuid(999),
      ], reason: 'they answer no question, and are kept');
      final again = IntakeForm.fromJson(
        jsonDecode(jsonEncode(f.toJson())) as Map<String, dynamic>,
      );
      expect(again.toJson(), f.toJson());
    });

    test('an answer given since is not replaced', () {
      final f = IntakeForm.fromJson(old());
      f.adults.single.docs['idDocument'] = IntakeDoc(state: 'file');
      f.placeMissing(fieldsOf);
      expect(f.adults.single.docs['idDocument']!.state, 'file');
      expect(f.missing.first.personKey, 'a1');
    });
  });

  test('a new form has nothing ticked: everybody agrees for themselves', () {
    final f = IntakeForm.initial();
    expect((f.wakalahAck, f.privacyAck), (false, false));
    expect(f.agreed, isEmpty);
    expect(f.wakalah, isEmpty);
    expect(f.messaging, isEmpty);
    expect(f.consentComplete, isFalse);
  });

  group('the father', () {
    IntakeForm mother() => IntakeForm.initial()
      ..chooseFamilyType('single_mother')
      ..children.addAll([
        for (final key in ['c1', 'c2', 'c3']) IntakePerson(key: key),
      ]);

    test("of a single mother's children: where he is follows from her marital status, until it is chosen", () {
      final f = mother();
      final applicant = f.adults.single;
      for (final (marital, status) in [
        ('widowed', 'deceased'),
        ('divorced', 'divorced'),
        ('separated', 'separated_elsewhere'),
      ]) {
        f.chooseMarital(applicant, marital);
        expect(f.father.status, status, reason: marital);
      }
      f.father.status = 'detention';
      f.chooseMarital(applicant, 'widowed');
      expect(f.father.status, 'detention');

      final man = IntakeForm.initial()..chooseFamilyType('single_father');
      man.chooseMarital(man.adults.single, 'widowed');
      expect(man.father.status, '');
    });

    test('of other children is described once', () {
      final f = mother();
      for (final c in f.children) {
        f.chooseChildRelation(c.key, 'niece_nephew');
      }
      expect(f.children.map((c) => c.kind).toSet(), {'other'});
      f
        ..shareFather('c2', 'c1')
        // Who was pointed to moves along.
        ..shareFather('c1', 'c3');
      expect([for (final c in f.children) c.father.sameAs], ['c3', 'c3', '']);
      f.removePerson('c3');
      expect([for (final c in f.children) c.father.sameAs], ['', '']);
    });

    test("is the family's again for an own child", () {
      final f = mother()
        ..chooseChildRelation('c1', 'stepchild')
        ..chooseChildRelation('c2', 'grandchild')
        ..shareFather('c2', 'c1');
      f.children.first.parentKey = f.adults.single.key;
      f.chooseChildRelation('c1', 'daughter');
      final c = f.children.first;
      expect((c.kind, c.gender, c.parentKey), ('own', 'female', ''));
      expect(f.children[1].father.sameAs, '');
    });
  });

  test('a document type is found by the question; without its own, the one for other documents', () {
    IntakeKit kit({bool fields = true}) => IntakeKit.parse(
      jsonDecode(jsonEncode(kitJson(fields: fields))) as Map<String, dynamic>,
      fetchedAt: DateTime.utc(2026, 12, 20),
    );
    String? typeOf(IntakeKit k, String id) =>
        k.typeFor(intakeQuestions.firstWhere((q) => q.id == id))?.id;
    expect(typeOf(kit(), 'photo'), uuid(901));
    expect(typeOf(kit(), 'guardianship'), uuid(904));
    expect(typeOf(kit(fields: false), 'photo'), isNull);
    expect(kit(fields: false).outdated, isTrue);
  });

  test('the switches of the country come with the kit; an older kit keeps the form as it was', () {
    IntakeKit kit(Map<String, Object?> forms) => IntakeKit.parse(
      jsonDecode(jsonEncode(kitJson(forms: forms))) as Map<String, dynamic>,
      fetchedAt: DateTime.utc(2026, 12, 20),
    );
    (bool, bool?, bool) of(IntakeKit k) =>
        (k.staffIntakeOpen, k.gazaArrival, k.displacedHousing);
    expect(of(kit({})), (true, null, true));
    expect(
      of(
        kit({
          'staffIntakeOpen': false,
          'gazaArrival': true,
          'displacedHousing': false,
        }),
      ),
      (false, true, false),
    );

    const member = {'key': 'a', 'roleInHousehold': 'head'};
    const payload = {
      'children': <Object?>[],
      'units': [
        {
          'headKey': 'a',
          'members': [member],
        },
      ],
    };
    Object? asks(String country, [bool? on]) => personFacts(
      payload,
      member,
      const {},
      country,
      DateTime.utc(2026, 12, 20),
      gazaArrival: on,
    )['gazaArrival'];
    expect([asks('EG'), asks('GZ')], ['yes', 'no']);
    expect([asks('EG', false), asks('GZ', true)], ['no', 'yes']);
  });

  test('an ID number counts without its separators, in any digits', () {
    expect(isValidIdNumber(' ٤٠١-٢٣٤ 567 '), isTrue);
    expect(canonicalId(' ab ٤٠١-٢ '), 'AB4012');
    expect(isValidIdNumber('----'), isFalse);
    expect(isValidIdNumber('1234'), isFalse);
  });
}
