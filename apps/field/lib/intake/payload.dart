import '../widgets/latin_digits.dart';
import 'answers.dart';
import 'form.dart';
import 'questions.dart';

/// What the payload and the checks need besides the answers.
class IntakeContext {
  const IntakeContext({
    required this.today,
    required this.country,
    required this.phoneCode,
    required this.currency,
    required this.includeMedical,
    required this.questions,
    required this.versions,
    this.gazaArrival,
  });

  /// The day the family signs; its UTC day counts, on the phone as in the shared code.
  final DateTime today;

  /// The country code: some questions are for one country only.
  final String country;

  /// Whether the country asks who came from Gaza; null (an older kit): Egypt only.
  final bool? gazaArrival;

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

/// The questions of the form settings that a staff form asks for by default (`resolveForm({}, 'staff')`), of those a check reads.
const _requiredByDefault = {
  'area',
  'housing',
  'member.role',
  'member.schooling',
  'member.maritalStatus',
  'member.hasWealth',
  'phone',
  'medical.condition',
};

/// Whether a question of the form settings must be answered. [questions]: those of the form; one it does not name is as by default.
bool questionRequired(Map<String, dynamic> questions, String id) =>
    switch ((questions[id] as Map?)?['required']) {
      final bool b => b,
      _ => _requiredByDefault.contains(id),
    };

/// `normalizeDigits` of the shared code: Latin digits and decimal point, no Arabic thousands separator.
String normalizeDigits(String typed) =>
    LatinDigits.convert(typed.replaceAll('\u066c', ''));

/// An ID number as the server reads it: Latin digits, no separators, capital letters.
String canonicalId(String typed) =>
    normalizeDigits(typed).replaceAll(RegExp('[^0-9A-Za-z]'), '').toUpperCase();

/// 5 to 32 digits or letters, separators not counted.
bool isValidIdNumber(String typed) =>
    RegExp(r'^[0-9A-Z]{5,32}$').hasMatch(canonicalId(typed));

/// `normalizePhone` of the shared code: an international number, or a local one with the country's code put before it.
bool isPhone(String typed, String phoneCode) {
  var s = typed.replaceAll(RegExp(r'[\s\-.()]'), '');
  if (s.startsWith('00')) s = '+${s.substring(2)}';
  if (!s.startsWith('+')) {
    final code = normalizeDigits(phoneCode).replaceAll(RegExp(r'[\s\-+]'), '');
    if (!RegExp(r'^\d{1,3}$').hasMatch(code)) return false;
    s = '+$code${s.startsWith('0') ? s.substring(1) : s}';
  }
  return RegExp(r'^\+[1-9]\d{6,14}$').hasMatch(s);
}

/// The `IntakeInput` the server reads (`toPayload` of the web form). Blank answers are left out; an ID number that is not valid
/// is left out too (see `intakeProblems`).
Map<String, dynamic> intakePayload(IntakeForm f, IntakeContext c) {
  final type = f.familyType;
  final caretaker = type == 'kin' || type == 'nonkin';
  final gaza = c.country == 'GZ';
  final payload = _filled({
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
    }),
    'housing': f.housing,
    'children': [
      for (final p in f.children)
        _filled({
          'personKey': p.key,
          'schooling': p.schooling,
          ..._ownParents(f, p),
        }),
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
    if (c.includeMedical &&
        f.answers['medicalNeed'] == 'yes' &&
        f.medical.isNotEmpty)
      'medical': {
        'persons': [
          for (final e in f.medical.entries)
            {
              'personKey': e.key,
              'condition': e.value.condition.trim(),
              'urgency': e.value.urgency,
              // Not asked in Gaza.
              if (!gaza && e.value.evacuated == 'yes') ...{
                'evacuated': true,
                if (e.value.evacuatedOn.isNotEmpty)
                  'evacuatedOn': e.value.evacuatedOn,
              },
              if (!gaza && e.value.evacuated == 'no') 'evacuated': false,
              if (keptAnswers('medical', e.value.answers, e.value.answers)
                  case final kept when kept.isNotEmpty)
                'answers': kept,
            },
        ],
      },
    'caseWorkerNotes': f.caseWorkerNotes.trim(),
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
            'agreed': f.agreed.contains(p.key),
            'wakalah': _wakalah(f.wakalah[p.key]),
            'messaging': _messaging(f, p, c),
          }),
      ],
    }),
  });
  final facts = _facts(f, payload, c);
  final missing = [
    for (final m in f.missing)
      if (m.documentTypeId.isNotEmpty && m.reason.isNotEmpty) m.toJson(),
  ];
  return {
    ...payload,
    if (missing.isNotEmpty) 'missingDocuments': missing,
    'answers': {
      'family': keptAnswers('family', facts.family, f.answers),
      'people': {
        for (final p in f.people)
          if (keptAnswers('person', facts.person(p.key), p.answers)
              case final kept when kept.isNotEmpty)
            p.key: kept,
      },
      'aid': [
        if (f.answers['aidReceived'] == 'yes')
          for (final a in f.aid)
            <String, Object>{
              ...keptAnswers('aid', a, a),
              if (a['givenTo'] case final String to when to.isNotEmpty)
                'givenTo': to,
            },
      ],
    },
    'documents': [
      for (final (i, p) in f.people.indexed)
        for (final MapEntry(key: question, value: d) in p.docs.entries)
          if (questionOf(question) case final q?
              when d.state.isNotEmpty &&
                  (q.scope == 'family'
                      ? i == 0 && q.isAsked(facts.family)
                      : q.isAsked(facts.person(p.key))))
            {
              'personKey': p.key,
              'question': question,
              'state': d.state,
              if (d.state == 'missing' && d.reason.isNotEmpty)
                'reason': d.reason,
            },
    ],
  };
}

/// What the questions of the list depend on right now, with the answers as they are typed: a change shows its follow-up question at
/// once.
class IntakeFacts {
  IntakeFacts._(this.family, this._people);
  factory IntakeFacts.of(IntakeForm f, IntakeContext c) =>
      _facts(f, intakePayload(f, c), c);

  final Facts family;
  final Map<String, Facts> _people;
  Facts person(String key) => _people[key] ?? const {};
}

IntakeFacts _facts(IntakeForm f, Json payload, IntakeContext c) =>
    IntakeFacts._(familyFacts(payload, f.answers, c.country), {
      for (final (i, m) in membersOf(payload).indexed)
        m['key'] as String: personFacts(
          payload,
          m,
          f.people[i].answers,
          c.country,
          c.today,
          gazaArrival: c.gazaArrival,
        ),
    });

/// The own parents of another child: on the form, or the father as described (for this child, or for the one described before).
Json _ownParents(IntakeForm f, IntakePerson c) {
  if (c.kind != 'other') return {};
  final step = c.relation == 'stepchild';
  if (step && c.parentKey.isEmpty) return {};
  final parent = step
      ? f.adults.where((a) => a.key == c.parentKey).firstOrNull
      : null;
  if (parent?.gender == 'male') return {'parentKey': parent!.key};
  final same = c.father.sameAs;
  final other = f.children.where((x) => x.key == same).firstOrNull;
  final (sayyid, status) = same == 'family'
      ? (f.fatherSayyid, f.father)
      : ((other ?? c).father.sayyid, (other ?? c).father.status);
  return {
    'parentKey': ?parent?.key,
    'father': _filled({'sayyid': sayyid, 'status': _status(status)}),
    if (same.isNotEmpty) 'sameFatherAs': same,
  };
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
      'nameArParts': ?_name(p.nameArParts),
      'nameEnParts': ?_name(p.nameEnParts),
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
    if (child && p.answers['childrenHere'] == 'yes')
      'hasChildrenWithThem': true,
  };
}

/// Null when nothing of the name was typed in this language.
Map<String, dynamic>? _name(Map<String, String> typed) {
  final parts = _filled({
    for (final part in nameParts) part: typed[part]!.trim(),
  });
  return parts.isEmpty ? null : parts;
}

/// A child's Sayyid answer is the father's: lineage follows him.
String _childSayyid(IntakeForm f) =>
    f.familyType == 'two_parents' || f.familyType == 'single_father'
    ? f.adults.firstOrNull?.sayyid ?? ''
    : f.fatherSayyid;

/// Blank amounts are 0, except the income and the cash: a blank one goes up blank and is refused, so nobody has 0 by oversight.
Map<String, String>? _wealth(IntakePerson p, String currency) {
  if (p.hasWealth != 'yes' && p.hasWealth != 'no') return null;
  String amount(String field) {
    final typed = p.wealth[field]!.trim();
    if (p.hasWealth == 'no') return '0';
    if (askedAmounts.contains(field) && typed.isEmpty) return '';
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
  if (p.phone.trim().isEmpty || !f.agreed.contains(p.key)) return null;
  return {...box.toJson(), 'wordingVersion': c.versions['messaging']};
}

Map<String, dynamic> _filled(Map<String, dynamic> j) =>
    j..removeWhere((_, v) => v == null || v == '');
