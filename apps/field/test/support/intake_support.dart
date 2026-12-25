import 'dart:convert';

import 'package:bms_field/data/db.dart';
import 'package:drift/drift.dart' show Value;

import 'queue_support.dart' show uuid;

/// A country id as the server sends it; the kit's own schema wants a UUID.
const gaza = '11111111-1111-4111-8111-111111111111';
const egypt = '11111111-1111-4111-8111-111111111112';

/// `GET /api/field/intake/kit` (`IntakeKitSchema` of the shared code).
Map<String, Object?> kitJson({
  String country = gaza,
  String code = 'GZ',
  String issuedAt = '2026-12-20T09:00:00.000Z',
  bool medical = true,
  String wakalah = 'v1.0',
  String? approvedAt = '2026-12-01T08:00:00.000Z',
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
      {'id': uuid(900), 'nameEn': 'ID card', 'nameAr': 'بطاقة هوية'},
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
}) {
  final time = at ?? DateTime.utc(2026, 12, 20, 9);
  return db
      .into(db.intakeKits)
      .insertOnConflictUpdate(
        IntakeKitsCompanion.insert(
          countryId: country,
          ownerUserId: owner,
          kitJson: jsonEncode(
            kitJson(country: country, issuedAt: time.toIso8601String()),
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
