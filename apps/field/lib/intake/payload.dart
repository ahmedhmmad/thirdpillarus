import '../widgets/latin_digits.dart';
import 'form.dart';

/// What the payload and the checks need besides the answers.
class IntakeContext {
  const IntakeContext({
    required this.today,
    required this.phoneCode,
    required this.currency,
    required this.includeMedical,
    required this.questions,
    required this.versions,
  });

  /// The day the family signs; its UTC day counts, on the phone as in the shared code.
  final DateTime today;

  /// The country's calling code ("+970"), for phone numbers typed without it.
  final String phoneCode;
  final String currency;

  /// Only for a user who holds the medical permission.
  final bool includeMedical;

  /// The questions the registration was started with, by id (`form.questions` of the kit).
  final Map<String, dynamic> questions;

  /// `wakalah`, `privacy` and `messaging`: the versions of the texts that were shown.
  final Map<String, String> versions;
}

/// `normalizeDigits` of the shared code: Latin digits and decimal point, no Arabic thousands separator.
String normalizeDigits(String typed) =>
    LatinDigits.convert(typed.replaceAll('\u066c', ''));

/// An ID number as the server reads it: Latin digits, no separators, capital letters.
String canonicalId(String typed) =>
    normalizeDigits(typed).replaceAll(RegExp('[^0-9A-Za-z]'), '').toUpperCase();

/// 5 to 32 digits or letters, separators not counted.
bool isValidIdNumber(String typed) =>
    RegExp(r'^[0-9A-Z]{5,32}$').hasMatch(canonicalId(typed));

/// The `IntakeInput` the server reads (`toPayload` of the web form). Blank answers are left out; an ID number that is not valid
/// is left out too (see `intakeProblems`).
Map<String, dynamic> intakePayload(IntakeForm f, IntakeContext c) {
  final type = f.familyType;
  final caretaker = type == 'kin' || type == 'nonkin';
  return _filled({
    'familyType': type,
    'units': [
      {
        'key': 'main',
        'headKey': f.adults.firstOrNull?.key ?? '',
        'members': intakeMembers(f, c.currency),
      },
    ],
    'address': _filled({
      'governorate': f.governorate.trim(),
      'area': f.area.trim(),
      'details': f.details.trim(),
    }),
    'housing': f.housing,
    if (f.housing == 'displaced' && f.wouldRent.isNotEmpty)
      'wouldRent': f.wouldRent == 'yes',
    'children': [
      for (final p in f.children)
        _filled({'personKey': p.key, 'schooling': p.schooling}),
    ],
    if (type == 'single_mother' || type == 'single_father')
      'fatherDetails': _filled({
        'sayyid': f.fatherSayyid,
        'status': _status(f.father),
      }),
    if (caretaker)
      'caretaker': _filled({
        'related': type == 'kin',
        'relationship': f.caretaker.relationship.trim(),
        'fatherStatus': _status(f.father),
        'motherStatus': _status(f.caretaker.mother),
        'careSince': f.caretaker.careSince,
        'expectedLength': f.caretaker.expectedLength,
        'description': f.caretaker.description.trim(),
      }),
    if (c.includeMedical && f.medical.isNotEmpty)
      'medical': {
        'persons': [
          for (final e in f.medical.entries)
            {
              'personKey': e.key,
              'condition': e.value.condition.trim(),
              'urgency': e.value.urgency,
              if (e.value.evacuated == 'yes') ...{
                'evacuated': true,
                if (e.value.evacuatedOn.isNotEmpty)
                  'evacuatedOn': e.value.evacuatedOn,
              },
              if (e.value.evacuated == 'no') 'evacuated': false,
            },
        ],
      },
    'caseWorkerNotes': f.caseWorkerNotes.trim(),
    'missingDocuments': [
      for (final m in f.missing)
        if (m.documentTypeId.isNotEmpty && m.reason.isNotEmpty) m.toJson(),
    ],
    'preferredLanguage': f.preferredLanguage,
    'consent': _filled({
      'privacyNoticeVersion': c.versions['privacy'],
      'wakalahWordingVersion': c.versions['wakalah'],
      'wakalahAcknowledged': f.wakalahAck,
      'privacyAcknowledged': f.privacyAck,
      'perPerson': [
        for (final p in f.people)
          _filled({
            'personKey': p.key,
            'agreed': !f.unticked.contains(p.key),
            'wakalah': _wakalah(f.wakalah[p.key]),
            'messaging': _messaging(f, p, c),
          }),
      ],
    }),
  });
}

/// The people of the form as the server reads them: what the units are planned from.
List<Map<String, dynamic>> intakeMembers(IntakeForm f, String currency) => [
  for (final (i, p) in f.adults.indexed)
    _member(f, p, i == 0 ? 'head' : _adultRole(p.relation), currency),
  for (final p in f.children)
    _member(f, p, p.kind == 'other' ? 'other_child' : 'child', currency),
];

bool isChildRole(Object? role) => role == 'child' || role == 'other_child';

String _adultRole(String relation) => switch (relation) {
  'husband' || 'wife' => 'spouse',
  'father' || 'mother' => 'parent',
  'brother' || 'sister' => 'sibling',
  _ => 'other_adult',
};

Map<String, dynamic> _member(
  IntakeForm f,
  IntakePerson p,
  String role,
  String currency,
) {
  final child = isChildRole(role);
  final id = p.noId ? '' : p.idNumber.trim();
  return {
    ..._filled({
      'key': p.key,
      'nameArParts': _name(p.nameArParts),
      'nameEnParts': _name(p.nameEnParts),
      'dob': p.dob,
      'gender': p.gender,
      'noIdReason': p.noId ? p.noIdReason : '',
      'phone': normalizeDigits(p.phone.trim()),
      'maritalStatus': p.maritalStatus,
      'muslim': p.muslim,
      'sayyid': child ? _childSayyid(f) : p.sayyid,
      'roleInHousehold': role,
      'relationToHead': p.relation,
      'attachedTo': p.attachedTo,
    }),
    if (id.isEmpty || isValidIdNumber(id)) 'idNumber': id,
    'wealth': ?_wealth(p, currency),
    if (!child && p.relation.isNotEmpty && p.ownUnit) 'ownUnit': true,
    if (child && p.hasChildrenWithThem) 'hasChildrenWithThem': true,
  };
}

Map<String, dynamic> _name(Map<String, String> typed) =>
    _filled({for (final part in nameParts) part: typed[part]!.trim()});

/// A child's Sayyid answer is the father's: lineage follows him.
String _childSayyid(IntakeForm f) =>
    f.familyType == 'two_parents' || f.familyType == 'single_father'
    ? f.adults.firstOrNull?.sayyid ?? ''
    : f.fatherSayyid;

/// Blank amounts are 0, except the income: a blank one goes up blank and is refused, so nobody has 0 by oversight.
Map<String, String>? _wealth(IntakePerson p, String currency) {
  if (p.hasWealth != 'yes' && p.hasWealth != 'no') return null;
  String amount(String field) {
    final typed = p.wealth[field]!.trim();
    if (p.hasWealth == 'no') return '0';
    if (field == 'monthlyIncome' && typed.isEmpty) return '';
    final latin = normalizeDigits(typed);
    return latin.isEmpty ? '0' : latin;
  }

  return {
    'currency': currency,
    for (final field in wealthFields) field: amount(field),
  };
}

Map<String, String>? _status(IntakeStatus s) => s.status.isEmpty
    ? null
    : {
        'status': s.status,
        if (s.explanation.trim().isNotEmpty)
          'explanation': s.explanation.trim(),
      };

Map<String, dynamic>? _wakalah(IntakeWakalah? w) {
  if (w == null || !w.on) return null;
  final verbal = w.consentMethod == 'verbal_witness';
  return _filled({
    'scopes': w.scopes,
    'otherProject': w.scopes.contains('other') ? w.otherProject.trim() : '',
    'consentMethod': w.consentMethod,
    'witnessName': verbal ? w.witnessName.trim() : '',
    'witnessName2': verbal ? w.witnessName2.trim() : '',
    'validUntil': w.validUntil,
  });
}

/// A box counts only for a person who agrees and has a phone: the consent is recorded on that number.
Map<String, dynamic>? _messaging(
  IntakeForm f,
  IntakePerson p,
  IntakeContext c,
) {
  final box = f.messaging[p.key];
  if (box == null || !(box.whatsapp || box.sms)) return null;
  if (p.phone.trim().isEmpty || f.unticked.contains(p.key)) return null;
  return {...box.toJson(), 'wordingVersion': c.versions['messaging']};
}

Map<String, dynamic> _filled(Map<String, dynamic> j) =>
    j..removeWhere((_, v) => v == null || v == '');
