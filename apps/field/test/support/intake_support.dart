import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/app.dart';
import 'package:bms_field/auth/session.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/intake/form.dart';
import 'package:bms_field/intake/kit.dart';
import 'package:drift/drift.dart' show Value;

import 'queue_support.dart' show uuid;

/// A country id as the server sends it; the kit's own schema wants a UUID.
const gaza = '11111111-1111-4111-8111-111111111111';
const egypt = '11111111-1111-4111-8111-111111111112';

/// The document types of the kit: number, names, and the upload field each is for. There is none for a guardianship.
const documentTypes = [
  (900, 'ID card', 'بطاقة هوية', 'id_document'),
  (901, 'Portrait', 'صورة شخصية', 'portrait_photo'),
  (902, 'Birth paper', 'ورقة ميلاد', 'birth_certificate'),
  (903, 'Death paper', 'ورقة وفاة', 'death_certificate'),
  (904, 'Other paper', 'ورقة أخرى', 'other_documents'),
];

/// `GET /api/field/intake/kit` (`IntakeKitSchema` of the shared code).
Map<String, Object?> kitJson({
  String country = gaza,
  String code = 'GZ',
  String issuedAt = '2026-12-20T09:00:00.000Z',
  bool medical = true,
  String wakalah = 'v1.0',
  String? approvedAt = '2026-12-01T08:00:00.000Z',
  bool fields = true,
  Map<String, Object?> forms = const {},
}) {
  Map<String, Object?> wording(String lang) => {
    for (final field in const [
      'statement',
      'introSelf',
      'introGuardian',
      'orphan',
      'rent',
      'school',
      'other',
      'outro',
    ])
      field: switch (field) {
        'introSelf' || 'introGuardian' => '$field {name} $lang',
        'other' => '$field {project} $lang',
        _ => '$field $lang',
      },
  };
  Map<String, Object?> both(String text) => {
    'textEn': '$text en',
    'textAr': '$text ar',
  };
  return {
    'wipe': null,
    'issuedAt': issuedAt,
    'countryId': country,
    'countryCode': code,
    'phoneCode': '+970',
    'currency': 'ILS',
    'holdsMedical': medical,
    ...forms,
    'form': {
      'version': 3,
      'questions': {
        'area': {
          'labelEn': 'Area',
          'labelAr': 'المنطقة',
          'required': true,
          'locked': false,
        },
      },
    },
    'wakalah': {
      'label': wakalah,
      'textEn': wording('en'),
      'textAr': wording('ar'),
      'approvedAt': approvedAt,
    },
    'privacyNotice': {...both('notice'), 'version': 'v1.0'},
    'messaging': {
      'version': '2026-12-v1',
      'whatsapp': both('whatsapp'),
      'sms': both('sms'),
    },
    'documentTypes': [
      for (final (n, en, ar, field) in documentTypes)
        {
          'id': uuid(n),
          'nameEn': en,
          'nameAr': ar,
          if (fields) 'fields': [field],
        },
    ],
  };
}

/// Signed in with the right to register families.
Future<void> signInToRegister(
  AppDatabase db, {
  String id = 'u1',
  String country = gaza,
  List<String> countries = const [gaza],
  DateTime? contact,
  String token = 'tok',
}) => db.saveSession(
  userId: id,
  name: 'Amina R.',
  token: token,
  lastOnlineContact: contact ?? DateTime.utc(2026, 12, 20, 9),
  countryId: country,
  countryCode: 'GZ',
  intakeCountryIds: countries,
  distributionCountryIds: const [],
);

Future<void> putKit(
  AppDatabase db, {
  String country = gaza,
  String owner = 'u1',
  DateTime? at,
  bool medical = true,
  String wakalah = 'v1.0',
  String? approvedAt = '2026-12-01T08:00:00.000Z',
  bool fields = true,
  String code = 'GZ',
  Map<String, Object?> forms = const {},
}) {
  final time = at ?? DateTime.utc(2026, 12, 20, 9);
  return db
      .into(db.intakeKits)
      .insertOnConflictUpdate(
        IntakeKitsCompanion.insert(
          countryId: country,
          ownerUserId: owner,
          kitJson: jsonEncode(
            kitJson(
              country: country,
              issuedAt: time.toIso8601String(),
              medical: medical,
              wakalah: wakalah,
              approvedAt: approvedAt,
              fields: fields,
              code: code,
              forms: forms,
            ),
          ),
          issuedAt: time,
          fetchedAt: time,
        ),
      );
}

/// A name, an ID number and a medical answer: none of them may be left anywhere once the registration is gone.
const secrets = ['Secret Name', '401234567', 'secret condition'];
const answers = {
  'familyType': 'single_mother',
  'adults': [
    {'key': 'a1', 'nameEn': 'Secret Name', 'idNumber': '401234567'},
  ],
  'medical': {
    'a1': {'condition': 'secret condition', 'urgency': 'routine'},
  },
};

/// A registration on the phone, unfinished unless [finishedAt].
Future<String> putDraft(
  AppDatabase db, {
  required int n,
  String owner = 'u1',
  String country = gaza,
  DateTime? changed,
  DateTime? finishedAt,
}) async {
  final at = changed ?? DateTime.utc(2026, 12, 20, 9);
  await db
      .into(db.intakeDrafts)
      .insert(
        IntakeDraftsCompanion.insert(
          id: uuid(n),
          ownerUserId: owner,
          ownerName: 'Amina R.',
          countryId: country,
          countryCode: 'GZ',
          formJson: '{"version":3,"questions":{}}',
          answersJson: jsonEncode(answers),
          step: 'consent',
          label: 'Secret Name',
          createdAt: at,
          updatedAt: at,
          finishedAt: Value(finishedAt),
        ),
      );
  return uuid(n);
}

/// The queue row of a finished registration (plan section 3.5). [status] sent: cut to what is kept after the server took it.
Future<int> queueIntake(
  AppDatabase db, {
  required int n,
  String owner = 'u1',
  String country = gaza,
  QueueStatus status = QueueStatus.waiting,
  DateTime? at,
}) async {
  final time = at ?? DateTime.utc(2026, 12, 20, 9);
  final sent = status == QueueStatus.sent;
  return db
      .into(db.queueItems)
      .insert(
        QueueItemsCompanion.insert(
          ownerUserId: owner,
          status: Value(status),
          createdAt: Value(time),
          resultJson: Value(
            sent
                ? jsonEncode({
                    'result': 'accepted',
                    'acceptedAt': time.toIso8601String(),
                  })
                : null,
          ),
          payloadJson: jsonEncode({
            'type': 'intake',
            'countryId': country,
            'countryCode': 'GZ',
            'ownerName': 'Amina R.',
            if (!sent) 'label': 'Secret Name',
            'intake': {
              'id': uuid(n),
              'signedAt': time.toIso8601String(),
              if (!sent) ...{
                'formVersion': 3,
                'payload': answers,
                'files': <Object?>[],
              },
            },
          }),
        ),
      );
}

/// Three words as the three parts of a name; '' leaves every part blank.
Map<String, String> nameOf(String whole) {
  final words = whole.split(' ');
  return {
    for (final (i, part) in nameParts.indexed)
      part: words.elementAtOrNull(i) ?? '',
  };
}

/// Two parents and a child of 10 (`a1`, `a2`, `c1`) with nothing to correct, from the shared vectors, and the [secrets]. The father
/// signs a wakalah for himself and for the child.
IntakeForm familyForm() {
  final vectors =
      (jsonDecode(
            File('../../packages/shared/src/intake-vectors.json')
                .readAsStringSync(),
          ) as Map)['vectors']
          as List;
  final vector = vectors.firstWhere(
    (v) => (v as Map)['name'] == 'two parents with a child',
  ) as Map<String, dynamic>;
  final form = IntakeForm.fromJson(vector['form'] as Map<String, dynamic>);
  form.adults.first
    ..nameArParts = nameOf('سامي أحمد الخطيب')
    ..nameEnParts = nameOf('${secrets[0]} Head')
    ..idNumber = secrets[1];
  form.answers['medicalNeed'] = 'yes';
  form.medical['c1'] = IntakeMedical(
    condition: secrets[2],
    answers: {
      'conditions': ['chronic'],
      'treatment': 'no',
    },
  );
  for (final key in ['a1', 'c1']) {
    form.wakalah[key] = IntakeWakalah(
      on: true,
      scopes: ['rent'],
      consentMethod: 'signature',
    );
  }
  return form;
}

Uint8List fileBytes(int n) => Uint8List.fromList([1, 2, 3, n]);

/// A registration with every answer, the father's signature and the portrait of the mother, ready to be finished.
Future<String> readyDraft(AppServices s, {IntakeForm? form}) async {
  final kit = (await currentKit(s))!;
  final session = (await s.db.currentSession())!;
  final id = await s.intakeDrafts.create(Session.fromRow(session), kit);
  await s.intakeDrafts.save(id, form ?? familyForm(), step: 'consent');
  await s.intakeFiles.add(id, 'a1', 'consent_signature', fileBytes(1));
  await s.intakeFiles.add(id, 'a1', 'consent_strokes', fileBytes(2));
  await s.intakeFiles.add(
    id,
    'a2',
    'document',
    fileBytes(3),
    documentTypeId: uuid(901),
    question: 'photo',
  );
  await s.intakeDrafts.consented(id, kit);
  return id;
}

Future<IntakeKit?> currentKit(AppServices s) => s.intakeKits.current(gaza);

/// Everything the database holds, as text.
Future<String> dumpDatabase(AppDatabase db) async {
  final out = StringBuffer();
  for (final t in db.allTables) {
    for (final r
        in await db
            .customSelect('SELECT * FROM "${t.actualTableName}"')
            .get()) {
      out.writeln(r.data);
    }
  }
  return '$out';
}
