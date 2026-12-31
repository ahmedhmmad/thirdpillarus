import '../util/uuid.dart';
import 'questions.dart';
import 'questions_data.dart';

/// The answers of one family registration, as the worker typed them: the phone's copy of the web form's model
/// (`apps/web/src/features/intake/model.ts`). Both are held to `packages/shared/src/intake-vectors.json`.
///
/// Every answer is text and `''` means not answered; what a choice may be is in the shared schema. Reading saved answers never
/// fails: what is missing or unknown (another version of the app wrote it) reads as not answered.

/// An object as JSON has it.
typedef Json = Map<String, dynamic>;

String _text(Json j, String key) => switch (j[key]) {
  final String s => s,
  _ => '',
};
bool _flag(Json j, String key) => j[key] == true;
Json _object(Object? v) => v is Map ? Map<String, dynamic>.from(v) : {};
List<Json> _objects(Object? v) => [
  if (v is List)
    for (final o in v)
      if (o is Map) Map<String, dynamic>.from(o),
];
List<String> _texts(Object? v) => [
  if (v is List)
    for (final s in v)
      if (s is String) s,
];
Map<String, T> _byPerson<T>(Object? v, T Function(Json j) read) => {
  for (final e in _object(v).entries)
    if (e.value is Map) e.key: read(_object(e.value)),
};

/// Answers to the question list; what is neither text nor choices reads as not answered.
Answers _answers(Object? v) => {
  for (final e in _object(v).entries)
    if (e.value is String)
      e.key: e.value as String
    else if (e.value is List)
      e.key: _texts(e.value),
};

/// A day as the form keeps it, `YYYY-MM-DD`: built from the numbers of the date that was picked, never through a localized
/// formatter, which writes Arabic digits in the Arabic app.
String intakeDate(DateTime picked) => [
  '${picked.year}'.padLeft(4, '0'),
  '${picked.month}'.padLeft(2, '0'),
  '${picked.day}'.padLeft(2, '0'),
].join('-');

/// The parts of a name the form asks for, in the order it is written (`ASKED_NAME_PARTS` of the shared code). The father's may be
/// left out.
const nameParts = ['first', 'father', 'family'];
const requiredNameParts = ['first', 'family'];
const maxNamePart = 60;

String fullName(Map<String, String> parts) =>
    [for (final part in nameParts) parts[part]!.trim()]
        .where((typed) => typed.isNotEmpty)
        .join(' ');

/// A registration started before the four parts has the name in one piece under [whole]. It goes into the first box, for the
/// worker to divide: guessing the parts would get names like عبد الرحمن wrong. One with a box for the grandfather keeps his name
/// behind the father's, so the full name stays the same.
Map<String, String> nameFrom(Json j, String key, String whole) {
  final parts = _object(j[key]);
  return {
    for (final part in nameParts) part: _text(parts, part),
    if (j[key] == null)
      'first': _text(j, whole)
    else if (_text(parts, 'grandfather').trim().isNotEmpty)
      'father': '${_text(parts, 'father')} ${_text(parts, 'grandfather')}'
          .trim(),
  };
}

/// What a person has, owes and earns; the amounts as typed.
const wealthFields = [
  'monthlyIncome',
  'cash',
  'gold',
  'silver',
  'otherAssets',
  'owedToThem',
  'debts',
];

/// The amounts that must be typed: a blank one is refused, never read as 0.
const askedAmounts = ['monthlyIncome', 'cash'];

const adultRelations = [
  'wife',
  'co_wife',
  'father',
  'mother',
  'brother',
  'sister',
  'father_in_law',
  'mother_in_law',
  'son_in_law',
  'daughter_in_law',
  'other_male_relative',
  'other_female_relative',
];

/// A child's relation to the applicant. The first two are the family's own children.
const childRelations = [
  'son',
  'daughter',
  'stepchild',
  'grandchild',
  'niece_nephew',
  'sibling',
  'cousin',
  'other_child_relative',
  'not_related',
];

/// Whose children count as the family's own: everybody's in a caretaker family, whatever the relation.
String _kindOf(String familyType, String relation) =>
    familyType == 'kin' ||
        familyType == 'nonkin' ||
        const {'', 'son', 'daughter'}.contains(relation)
    ? 'own'
    : 'other';

/// The father's status that follows from a single mother's marital status, or null while that is not answered.
String? _fatherStatusFor(String marital) => switch (marital) {
  '' => null,
  'widowed' => 'deceased',
  'divorced' => 'divorced',
  _ => 'separated_elsewhere',
};

/// The sex a relation to the applicant fixes, or null.
String? relationGender(String relation) => switch (relation) {
  'husband' ||
  'father' ||
  'brother' ||
  'father_in_law' ||
  'son_in_law' ||
  'other_male_relative' => 'male',
  'wife' ||
  'co_wife' ||
  'mother' ||
  'sister' ||
  'mother_in_law' ||
  'daughter_in_law' ||
  'other_female_relative' => 'female',
  _ => null,
};

/// Parents and in-laws of a two-parent family default to their own unit, because the server only splits them when marked.
bool defaultOwnUnit(String familyType, String relation) =>
    familyType == 'two_parents' &&
    const {
      'father',
      'mother',
      'father_in_law',
      'mother_in_law',
    }.contains(relation);

class IntakePerson {
  IntakePerson({
    required this.key,
    this.gender = '',
    this.maritalStatus = '',
    this.relation = '',
  });

  /// Someone new on the form. The key is random and never used again: photos and signatures point at it.
  factory IntakePerson.fresh(
    String prefix, {
    String gender = '',
    String maritalStatus = '',
    String relation = '',
  }) => IntakePerson(
    key: '$prefix${uuidV4().replaceAll('-', '').substring(0, 16)}',
    gender: gender,
    maritalStatus: maritalStatus,
    relation: relation,
  );

  factory IntakePerson.fromJson(Json j, String prefix) {
    final key = _text(j, 'key');
    final wealth = _object(j['wealth']);
    return IntakePerson(
        key: key.isEmpty ? IntakePerson.fresh(prefix).key : key,
        gender: _text(j, 'gender'),
        maritalStatus: _text(j, 'maritalStatus'),
        relation: _text(j, 'relation'),
      )
      ..nameArParts = nameFrom(j, 'nameArParts', 'nameAr')
      ..nameEnParts = nameFrom(j, 'nameEnParts', 'nameEn')
      ..dob = _text(j, 'dob')
      ..idNumber = _text(j, 'idNumber')
      ..noId = _flag(j, 'noId')
      ..noIdReason = _text(j, 'noIdReason')
      ..phone = _text(j, 'phone')
      ..muslim = _text(j, 'muslim')
      ..sayyid = _text(j, 'sayyid')
      ..hasWealth = _text(j, 'hasWealth')
      ..wealth = {for (final f in wealthFields) f: _text(wealth, f)}
      ..kind = _text(j, 'kind') == 'other' ? 'other' : 'own'
      ..schooling = _text(j, 'schooling')
      ..ownUnit = _flag(j, 'ownUnit')
      ..ownUnitSet = _flag(j, 'ownUnitSet')
      ..attachedTo = _text(j, 'attachedTo')
      ..answers = {
        // Of a registration started before the question list.
        if (_flag(j, 'hasChildrenWithThem')) 'childrenHere': 'yes',
        ..._answers(j['answers']),
      }
      ..docs = _byPerson(j['docs'], IntakeDoc.fromJson)
      ..parentKey = _text(j, 'parentKey')
      ..father = IntakeOwnFather.fromJson(_object(j['father']));
  }

  final String key;

  /// The parts of the name, by [nameParts], as typed.
  Map<String, String> nameArParts = {for (final p in nameParts) p: ''};
  Map<String, String> nameEnParts = {for (final p in nameParts) p: ''};
  String get nameAr => fullName(nameArParts);
  String get nameEn => fullName(nameEnParts);
  String dob = '';
  String gender;

  /// As typed. Sent only when it is a valid ID number.
  String idNumber = '';

  /// The person has no ID number: [noIdReason] says why.
  bool noId = false;
  String noIdReason = '';
  String phone = '';
  String maritalStatus;
  String muslim = '';
  String sayyid = '';

  /// `yes`, `no` or `''`: whether [wealth] is asked.
  String hasWealth = '';
  Map<String, String> wealth = {for (final f in wealthFields) f: ''};

  /// The relation to the applicant (`''` for the applicant).
  String relation;

  /// Children: the family's `own` child, or an `other` child in the home. It follows from [relation].
  String kind = 'own';
  String schooling = '';
  bool ownUnit = false;

  /// The worker ticked or unticked [ownUnit] themselves: the default is no longer worked out again.
  bool ownUnitSet = false;

  /// The key of the person whose family unit this one belongs to.
  String attachedTo = '';

  /// To the question list, by question id.
  Answers answers = {};

  /// The documents that were asked for, by question id. The applicant's hold the family's documents too.
  Map<String, IntakeDoc> docs = {};

  /// A stepchild: the adult of the form who is their own parent, or `none`.
  String parentKey = '';

  /// The own father of another child, when he is not on the form.
  IntakeOwnFather father = IntakeOwnFather();

  Json toJson() => {
    'key': key,
    'nameArParts': nameArParts,
    'nameEnParts': nameEnParts,
    'dob': dob,
    'gender': gender,
    'idNumber': idNumber,
    'noId': noId,
    'noIdReason': noIdReason,
    'phone': phone,
    'maritalStatus': maritalStatus,
    'muslim': muslim,
    'sayyid': sayyid,
    'hasWealth': hasWealth,
    'wealth': wealth,
    'relation': relation,
    'kind': kind,
    'schooling': schooling,
    'ownUnit': ownUnit,
    'ownUnitSet': ownUnitSet,
    'attachedTo': attachedTo,
    'answers': answers,
    'docs': {for (final e in docs.entries) e.key: e.value.toJson()},
    'parentKey': parentKey,
    'father': father.toJson(),
  };
}

/// Whether a document is there (`file`: a photo of it was taken) or not now (`missing`, with the reason).
class IntakeDoc {
  IntakeDoc({this.state = '', this.reason = ''});
  factory IntakeDoc.fromJson(Json j) =>
      IntakeDoc(state: _text(j, 'state'), reason: _text(j, 'reason'));

  String state;
  String reason;

  Json toJson() => {'state': state, 'reason': reason};
}

/// The own father of a child who is not the family's.
class IntakeOwnFather {
  IntakeOwnFather({this.sayyid = '', IntakeStatus? status, this.sameAs = ''})
    : status = status ?? IntakeStatus();
  factory IntakeOwnFather.fromJson(Json j) => IntakeOwnFather(
    sayyid: _text(j, 'sayyid'),
    status: IntakeStatus.fromJson(_object(j['status'])),
    sameAs: _text(j, 'sameAs'),
  );

  String sayyid;
  IntakeStatus status;

  /// He was described already: for another child (their key), or for the children of the family (`family`).
  String sameAs;

  Json toJson() => {
    'sayyid': sayyid,
    'status': status.toJson(),
    'sameAs': sameAs,
  };
}

/// Where a parent who is not in the home is, with an explanation for `other`.
class IntakeStatus {
  IntakeStatus({this.status = '', this.explanation = ''});
  factory IntakeStatus.fromJson(Json j) => IntakeStatus(
    status: _text(j, 'status'),
    explanation: _text(j, 'explanation'),
  );

  String status;
  String explanation;

  Json toJson() => {'status': status, 'explanation': explanation};
}

class IntakeCaretaker {
  IntakeCaretaker();
  factory IntakeCaretaker.fromJson(Json j) => IntakeCaretaker()
    ..relationship = _text(j, 'relationship')
    ..mother = IntakeStatus.fromJson(_object(j['mother']))
    ..careSince = _text(j, 'careSince')
    ..expectedLength = _text(j, 'expectedLength')
    ..description = _text(j, 'description');

  String relationship = '';

  /// The father's status is [IntakeForm.father].
  IntakeStatus mother = IntakeStatus();
  String careSince = '';
  String expectedLength = '';
  String description = '';

  Json toJson() => {
    'relationship': relationship,
    'mother': mother.toJson(),
    'careSince': careSince,
    'expectedLength': expectedLength,
    'description': description,
  };
}

/// One person's medical answers.
class IntakeMedical {
  IntakeMedical({
    this.condition = '',
    this.urgency = 'routine',
    this.evacuated = '',
    this.evacuatedOn = '',
    Answers? answers,
  }) : answers = answers ?? {};
  factory IntakeMedical.fromJson(Json j) => IntakeMedical(
    condition: _text(j, 'condition'),
    urgency: _text(j, 'urgency'),
    evacuated: _text(j, 'evacuated'),
    evacuatedOn: _text(j, 'evacuatedOn'),
    answers: _answers(j['answers']),
  );

  String condition;
  String urgency;

  /// `yes`, `no` or `''`; [evacuatedOn] counts only for `yes`.
  String evacuated;
  String evacuatedOn;
  Answers answers;

  Json toJson() => {
    'condition': condition,
    'urgency': urgency,
    'evacuated': evacuated,
    'evacuatedOn': evacuatedOn,
    'answers': answers,
  };
}

/// A document the family could not show, from a registration started before the documents were questions of the list. It becomes the
/// answer to its question ([IntakeForm.placeMissing]); one that belongs to no question is sent as it is.
class MissingDocument {
  MissingDocument({
    required this.personKey,
    this.documentTypeId = '',
    this.reason = '',
  });
  factory MissingDocument.fromJson(Json j) => MissingDocument(
    personKey: _text(j, 'personKey'),
    documentTypeId: _text(j, 'documentTypeId'),
    reason: _text(j, 'reason'),
  );

  String personKey;
  String documentTypeId;
  String reason;

  Json toJson() => {
    'personKey': personKey,
    'documentTypeId': documentTypeId,
    'reason': reason,
  };
}

/// The wakalah one person gives; nothing of it counts while [on] is false.
class IntakeWakalah {
  IntakeWakalah({
    this.on = false,
    List<String>? scopes,
    this.otherProject = '',
    this.consentMethod = '',
    this.witnessName = '',
    this.witnessName2 = '',
    this.validUntil = '',
    this.signer = '',
  }) : scopes = scopes ?? [];
  factory IntakeWakalah.fromJson(Json j) => IntakeWakalah(
    on: _flag(j, 'on'),
    scopes: _texts(j['scopes']),
    otherProject: _text(j, 'otherProject'),
    consentMethod: _text(j, 'consentMethod'),
    witnessName: _text(j, 'witnessName'),
    witnessName2: _text(j, 'witnessName2'),
    validUntil: _text(j, 'validUntil'),
    signer: _text(j, 'signer'),
  );

  bool on;
  List<String> scopes;
  String otherProject;
  String consentMethod;
  String witnessName;
  String witnessName2;
  String validUntil;

  /// The key of the person who gave it. It stays on the phone: when somebody else has to sign for this person, it counts no more.
  String signer;

  Json toJson() => {
    'on': on,
    'scopes': scopes,
    'otherProject': otherProject,
    'consentMethod': consentMethod,
    'witnessName': witnessName,
    'witnessName2': witnessName2,
    'validUntil': validUntil,
    if (signer.isNotEmpty) 'signer': signer,
  };
}

/// The messaging boxes ticked for one person; nothing ticked records nothing.
class IntakeMessaging {
  IntakeMessaging({this.whatsapp = false, this.sms = false});
  factory IntakeMessaging.fromJson(Json j) =>
      IntakeMessaging(whatsapp: _flag(j, 'whatsapp'), sms: _flag(j, 'sms'));

  bool whatsapp;
  bool sms;

  Json toJson() => {'whatsapp': whatsapp, 'sms': sms};
}

class IntakeForm {
  IntakeForm._(this.adults, this.children);

  /// A new form: the applicant, with nothing answered.
  factory IntakeForm.initial() => IntakeForm._([IntakePerson.fresh('a')], []);

  factory IntakeForm.fromJson(Json j) {
    final answers = _answers(j['answers']);
    // Of a registration started before the question list: what it answers there is kept.
    if (!j.containsKey('answers')) {
      final details = _text(j, 'details');
      if (details.trim().isNotEmpty) answers['buildingName'] = details;
      if (_object(j['medical']).isNotEmpty) answers['medicalNeed'] = 'yes';
    }
    return IntakeForm._(
        [for (final p in _objects(j['adults'])) IntakePerson.fromJson(p, 'a')],
        [
          for (final p in _objects(j['children']))
            IntakePerson.fromJson(p, 'c'),
        ],
      )
      ..familyType = _text(j, 'familyType')
      ..governorate = _text(j, 'governorate')
      ..area = _text(j, 'area')
      ..housing = _text(j, 'housing')
      ..fatherSayyid = _text(j, 'fatherSayyid')
      ..father = IntakeStatus.fromJson(_object(j['father']))
      ..caretaker = IntakeCaretaker.fromJson(_object(j['caretaker']))
      ..medical = _byPerson(j['medical'], IntakeMedical.fromJson)
      ..caseWorkerNotes = _text(j, 'caseWorkerNotes')
      ..missing = [
        for (final m in _objects(j['missing'])) MissingDocument.fromJson(m),
      ]
      ..preferredLanguage = _text(j, 'preferredLanguage') == 'en' ? 'en' : 'ar'
      ..privacyAck = _flag(j, 'privacyAck')
      ..wakalahAck = _flag(j, 'wakalahAck')
      ..unticked = _texts(j['unticked'])
      ..wakalah = _byPerson(j['wakalah'], IntakeWakalah.fromJson)
      ..messaging = _byPerson(j['messaging'], IntakeMessaging.fromJson)
      ..answers = answers
      ..aid = [for (final a in _objects(j['aid'])) _answers(a)];
  }

  String familyType = '';

  /// The applicant first.
  List<IntakePerson> adults;
  List<IntakePerson> children;
  String governorate = '';
  String area = '';
  String housing = '';

  /// Of the family to the question list, by question id.
  Answers answers = {};

  /// What the family got from other charities. `givenTo` is the person it was for; without it, the whole family.
  List<Answers> aid = [];

  /// Asked when the father is not on the form as the applicant; the children's own answer follows him.
  String fatherSayyid = '';

  /// The other parent of a single parent's children, or the father of children with a caretaker.
  IntakeStatus father = IntakeStatus();
  IntakeCaretaker caretaker = IntakeCaretaker();

  /// By person; an entry means this person needs medical support.
  Map<String, IntakeMedical> medical = {};
  String caseWorkerNotes = '';
  List<MissingDocument> missing = [];
  String preferredLanguage = 'ar';
  bool privacyAck = false;

  /// Ticked to begin with; it counts only once somebody at the form agreed to something (`DraftStore.consented`).
  bool wakalahAck = true;

  /// The keys of those whose consent was unticked: everyone else agrees.
  List<String> unticked = [];
  Map<String, IntakeWakalah> wakalah = {};
  Map<String, IntakeMessaging> messaging = {};

  List<IntakePerson> get people => [...adults, ...children];

  /// Everybody agrees and both texts were acknowledged. Not one of the problems of a form: finishing asks for it apart.
  bool get consentComplete => unticked.isEmpty && privacyAck && wakalahAck;

  Json toJson() => {
    'familyType': familyType,
    'adults': [for (final p in adults) p.toJson()],
    'children': [for (final p in children) p.toJson()],
    'governorate': governorate,
    'area': area,
    'housing': housing,
    'answers': answers,
    'aid': aid,
    'fatherSayyid': fatherSayyid,
    'father': father.toJson(),
    'caretaker': caretaker.toJson(),
    'medical': {for (final e in medical.entries) e.key: e.value.toJson()},
    'caseWorkerNotes': caseWorkerNotes,
    if (missing.isNotEmpty) 'missing': [for (final m in missing) m.toJson()],
    'preferredLanguage': preferredLanguage,
    'privacyAck': privacyAck,
    'wakalahAck': wakalahAck,
    'unticked': unticked,
    'wakalah': {for (final e in wakalah.entries) e.key: e.value.toJson()},
    'messaging': {for (final e in messaging.entries) e.key: e.value.toJson()},
  };

  /// Fixes the applicant's sex (a single mother is a woman) and shapes the adults and children to the family type.
  void chooseFamilyType(String type) {
    familyType = type;
    if (adults.isEmpty) adults = [IntakePerson.fresh('a')];
    final applicant = adults.first;
    var others = adults.sublist(1);
    if (type == 'single_mother') applicant.gender = 'female';
    if (type == 'single_father') applicant.gender = 'male';
    if (type == 'two_parents') {
      applicant
        ..gender = 'male'
        ..maritalStatus = 'married';
      if (!others.any((a) => a.relation == 'wife')) {
        others.insert(
          0,
          IntakePerson.fresh(
            'a',
            relation: 'wife',
            gender: 'female',
            maritalStatus: 'married',
          ),
        );
      }
    } else {
      others.removeWhere((a) => const {'wife', 'co_wife'}.contains(a.relation));
    }
    if (type == 'elderly') others = [];
    for (final a in others) {
      if (!a.ownUnitSet) a.ownUnit = defaultOwnUnit(type, a.relation);
    }
    final before = [for (final p in people) p.key];
    adults = [applicant, ...others];
    if (type == 'elderly' || type == 'no_children') children = [];
    for (final c in children) {
      c.kind = _kindOf(type, c.relation);
    }
    _prefillFather();
    final left = {for (final p in people) p.key};
    _forget({
      for (final key in before)
        if (!left.contains(key)) key,
    });
  }

  /// The relation of an adult to the applicant, with what follows from it.
  void chooseRelation(String personKey, String relation) {
    final a = adults.firstWhere((a) => a.key == personKey)..relation = relation;
    a.gender = relationGender(relation) ?? a.gender;
    if (!a.ownUnitSet) a.ownUnit = defaultOwnUnit(familyType, relation);
    if (relation == 'wife' && familyType == 'two_parents') {
      a.maritalStatus = 'married';
    }
  }

  /// The relation of a child to the applicant, with what follows from it.
  void chooseChildRelation(String personKey, String relation) {
    final c = children.firstWhere((c) => c.key == personKey);
    c
      ..relation = relation
      ..kind = _kindOf(familyType, relation);
    if (relation == 'son') c.gender = 'male';
    if (relation == 'daughter') c.gender = 'female';
    if (relation != 'stepchild') c.parentKey = '';
    if (c.kind == 'own') _unshareFather({personKey});
  }

  /// The marital status of an adult; a single mother's says where the father is, unless something else was chosen.
  void chooseMarital(IntakePerson p, String status) {
    final before = _fatherStatusFor(p.maritalStatus);
    p.maritalStatus = status;
    if (p.key == adults.firstOrNull?.key) _prefillFather(before);
  }

  void _prefillFather([String? before]) {
    if (familyType != 'single_mother') return;
    if (father.status.isNotEmpty && father.status != before) return;
    father.status = _fatherStatusFor(adults.first.maritalStatus) ?? '';
  }

  /// The father of [childKey] is the one of [sameAs]. Who named this child for their father is pointed there too: the answers are
  /// always at the end of one step.
  void shareFather(String childKey, String sameAs) {
    children.firstWhere((c) => c.key == childKey).father.sameAs = sameAs;
    if (sameAs.isEmpty) return;
    for (final c in children) {
      if (c.father.sameAs == childKey) {
        c.father.sameAs = c.key == sameAs ? '' : sameAs;
      }
    }
  }

  void _unshareFather(Set<String> keys) {
    for (final c in children) {
      if (keys.contains(c.father.sameAs)) c.father.sameAs = '';
    }
  }

  static const _otherPapers = 'otherDocuments';

  /// The question a document of [personKey] answers by its type, whose upload fields are [fields]; null: none. The applicant's are
  /// the family's too.
  String? questionFor(String personKey, List<String> fields) {
    if (fields.contains(otherDocuments)) return _otherPapers;
    final applicant = personKey == adults.firstOrNull?.key;
    return intakeQuestions
        .where(
          (q) =>
              q.isFile &&
              fields.contains(q.field) &&
              (q.scope == 'person' || applicant),
        )
        .firstOrNull
        ?.id;
  }

  /// Turns the old notes about [missing] documents into answers. [fieldsOf]: the upload fields of a document type. A note that is
  /// no answer to a question stays.
  void placeMissing(List<String> Function(String typeId) fieldsOf) {
    missing.removeWhere((m) {
      final p = people.where((p) => p.key == m.personKey).firstOrNull;
      if (p == null) return true;
      final q = questionFor(p.key, fieldsOf(m.documentTypeId));
      // Several documents may be "other": a note about one of them names its type, which the answer could not.
      if (q == null ||
          q == _otherPapers ||
          (p.docs[q]?.state ?? '').isNotEmpty) {
        return false;
      }
      p.docs[q] = IntakeDoc(state: 'missing', reason: m.reason);
      return true;
    });
  }

  /// Says of each document whether there is a photo of it; [photos] are (person, question).
  void notePhotos(Set<(String, String)> photos) {
    for (final p in people) {
      p.docs.removeWhere(
        (q, d) => d.state == 'file' && !photos.contains((p.key, q)),
      );
      for (final (person, q) in photos) {
        if (person == p.key) p.docs[q] = IntakeDoc(state: 'file');
      }
    }
  }

  /// Takes a person off the form with everything that was answered about them. The applicant stays.
  void removePerson(String personKey) {
    if (adults.firstOrNull?.key == personKey) return;
    adults.removeWhere((p) => p.key == personKey);
    children.removeWhere((p) => p.key == personKey);
    _forget({personKey});
  }

  void _forget(Set<String> keys) {
    medical.removeWhere((k, _) => keys.contains(k));
    wakalah.removeWhere((k, _) => keys.contains(k));
    messaging.removeWhere((k, _) => keys.contains(k));
    missing.removeWhere((m) => keys.contains(m.personKey));
    unticked.removeWhere(keys.contains);
    for (final p in people) {
      if (keys.contains(p.attachedTo)) p.attachedTo = '';
      if (keys.contains(p.parentKey)) p.parentKey = '';
    }
    _unshareFather(keys);
    for (final a in aid) {
      if (keys.contains(a['givenTo'])) a.remove('givenTo');
    }
  }
}
