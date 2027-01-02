import 'form.dart';
import 'payload.dart';
import 'questions.dart';
import 'questions_data.dart';
import 'signers.dart';

/// The rules of the question list applied to a whole registration: `packages/shared/src/forms/intake-answers.ts`. They read the
/// payload, as there.

typedef BadAnswer = void Function(List<Object> path, String error);

const maxAnswer = 1000;
const maxAidEntries = 20;

/// The place of a document answer: people and questions have no order there.
List<Object> documentPath(String person, String question) => [
  'documents',
  person,
  question,
];

List<Json> membersOf(Json payload) => List<Json>.from(
  ((payload['units'] as List).first as Map)['members'] as List,
);

String applicantOf(Json payload) =>
    ((payload['units'] as List).first as Map)['headKey'] as String;

Json? _childOf(Json payload, Object? key) =>
    List<Json>.from(payload['children'] as List)
        .where((c) => c['personKey'] == key)
        .firstOrNull;

String _yesNo(bool b) => b ? 'yes' : 'no';

/// What the family's questions depend on. [answers]: those of the family.
Facts familyFacts(Json payload, Answers answers, String country) => {
  ...answers,
  'country': country,
  'familyType': payload['familyType'],
  'housing': payload['housing'],
  'hasChildren': _yesNo(
    !const {'no_children', 'elderly'}.contains(payload['familyType']),
  ),
  'fatherStatus':
      ((payload['fatherDetails'] as Map?)?['status'] as Map?)?['status'],
};

/// The own father of a child: `none` (it is the family's child), `unset` (nobody said who the stepchild's parent is), `onform`,
/// `shared` (given already, for another child) or `ask`.
String ownFather(Json payload, Json member) {
  final type = payload['familyType'];
  if (member['roleInHousehold'] != 'other_child' ||
      type == 'kin' ||
      type == 'nonkin') {
    return 'none';
  }
  final child = _childOf(payload, member['key']);
  if (member['relationToHead'] == 'stepchild') {
    final parent = membersOf(payload)
        .where((m) => m['key'] == child?['parentKey'])
        .firstOrNull;
    if (parent?['gender'] == 'male') return 'onform';
    if (parent == null && child?['father'] == null) return 'unset';
  }
  return child?['sameFatherAs'] != null ? 'shared' : 'ask';
}

/// What the questions about one person depend on. [answers]: theirs.
Facts personFacts(
  Json payload,
  Json member,
  Answers answers,
  String country,
  DateTime today, {
  bool? gazaArrival,
}) {
  final child = isChildRole(member['roleInHousehold']);
  final entry = _childOf(payload, member['key']);
  final own = ownFather(payload, member);
  final type = payload['familyType'];
  Object? statusIn(String part, String field) =>
      ((payload[part] as Map?)?[field] as Map?)?['status'];
  final status = !child
      ? null
      : switch (own) {
          'ask' || 'shared' =>
            ((entry?['father'] as Map?)?['status'] as Map?)?['status'],
          'none' =>
            statusIn('caretaker', 'fatherStatus') ??
                statusIn('fatherDetails', 'status'),
          _ => null,
        };
  final marital = member['maritalStatus'];
  final dob = member['dob'];
  final everMarried =
      child &&
      dob is String &&
      isRealDay(dob) &&
      ageOn(dob, today) >= 15 &&
      marital != null &&
      marital != 'single';
  final income = (member['wealth'] as Map?)?['monthlyIncome'] as String?;
  return {
    ...answers,
    'country': country,
    'gazaArrival': _yesNo(gazaArrival ?? country == 'EG'),
    'familyType': type,
    'role': child
        ? 'child'
        : member['key'] == applicantOf(payload)
        ? 'applicant'
        : 'adult',
    'maritalStatus': marital,
    'schooling': entry?['schooling'],
    'noIdNumber': _yesNo(
      member['noIdReason'] != null && (member['idNumber'] ?? '') == '',
    ),
    'ownFather': own,
    'fatherStatus': type == 'single_father' ? null : status,
    'orphan': _yesNo(type != 'single_father' && status == 'deceased'),
    'everMarried': _yesNo(everMarried),
    'ownFamily': _yesNo(
      everMarried &&
          (marital == 'married' ||
              member['hasChildrenWithThem'] == true ||
              (double.tryParse(income ?? '') ?? 0) > 0),
    ),
  };
}

bool isBlankAnswer(Object? a) => switch (a) {
  final String s => s.trim().isEmpty,
  final List<Object?> l => l.isEmpty,
  _ => true,
};

/// What is wrong with an answer (`intake.err.<code>`), or null. A blank one is not wrong here.
String? answerProblem(
  IntakeQuestion q,
  Object? a, {
  required String phoneCode,
  required String today,
}) {
  if (isBlankAnswer(a)) return null;
  final choices = intakeChoices[q.choices] ?? const {};
  if (q.type == 'multi') {
    return a is List &&
            a.every(choices.containsKey) &&
            a.toSet().length == a.length
        ? null
        : 'invalid';
  }
  if (a is! String) return 'invalid';
  final s = normalizeDigits(a.trim());
  bool fits(String pattern) => RegExp(pattern).hasMatch(s);
  return switch (q.type) {
    'choice' => choices.containsKey(s) ? null : 'invalid',
    'count' => fits(r'^\d{1,2}$') ? null : 'count',
    'amount' => fits(r'^\d{1,12}(\.\d{1,2})?$') ? null : 'amount',
    'phone' => isPhone(s, phoneCode) ? null : 'phone',
    'date' =>
      !isRealDay(s)
          ? 'date'
          : s.compareTo(today) > 0
          ? 'dateFuture'
          : null,
    _ => null,
  };
}

/// The answers worth sending: asked, trimmed, with Latin digits.
Answers keptAnswers(String scope, Facts facts, Answers answers) => {
  for (final q in intakeQuestions)
    if (q.scope == scope && !q.isFile && q.isAsked(facts))
      if (answers[q.id] case final a? when !isBlankAnswer(a))
        q.id: switch (a) {
          final String s when q.type == 'text' => s.trim(),
          final String s => normalizeDigits(s.trim()),
          _ => a,
        },
};

/// Every question of the list, and every fixed question the form settings require, that is missing or answered wrongly.
void checkAnswers(Json payload, IntakeContext c, BadAnswer bad) {
  final today = intakeDate(c.today.toUtc());
  final members = membersOf(payload);
  final applicant = applicantOf(payload);
  final answers = payload['answers'] as Map;
  final documents = {
    for (final d in payload['documents'] as List)
      ((d as Map)['personKey'], d['question']): d,
  };
  bool required(String id) => questionRequired(c.questions, id);

  void check(
    String scope,
    Facts facts,
    Answers given,
    List<Object> at,
    String owner,
  ) {
    for (final q in askedNow(scope, facts)) {
      if (q.isFile) {
        final d = documents[(owner, q.id)];
        final answered =
            d != null && (d['state'] == 'file' || d['reason'] != null);
        if (d == null ? q.isNeeded(facts) : !answered) {
          bad(documentPath(owner, q.id), 'required');
        }
        continue;
      }
      final a = given[q.id];
      final problem = answerProblem(q, a, phoneCode: c.phoneCode, today: today);
      if (problem != null) {
        bad([...at, q.id], problem);
      } else if (isBlankAnswer(a) && q.isNeeded(facts)) {
        bad([...at, q.id], 'required');
      }
    }
  }

  final given = answers['family'] as Answers;
  final family = familyFacts(payload, given, c.country);
  check('family', family, given, ['answers', 'family'], applicant);

  final adults = members
      .where((m) => !isChildRole(m['roleInHousehold']))
      .length;
  int? count(String id) => switch (family[id]) {
    final String s when RegExp(r'^\d+$').hasMatch(s) => int.parse(s),
    _ => null,
  };
  if (count('adultsInHome') case final n? when n < adults) {
    bad(const ['answers', 'family', 'adultsInHome'], 'adultsCount');
  }
  final (own, others) = (count('ownChildren'), count('otherChildren'));
  if (family['hasChildren'] == 'yes' &&
      own != null &&
      others != null &&
      own + others != members.length - adults) {
    bad(const ['answers', 'family', 'ownChildren'], 'childrenCount');
  }

  final children = List<Json>.from(payload['children'] as List);
  final people = answers['people'] as Map;
  for (final (i, m) in members.indexed) {
    final key = m['key'] as String;
    final child = isChildRole(m['roleInHousehold']);
    void need(String setting, String field, bool answered) {
      if (!answered && required(setting)) {
        bad(['units', 0, 'members', i, field], 'required');
      }
    }

    final at = children.indexWhere((x) => x['personKey'] == key);
    final entry = at < 0 ? null : children[at];
    if (key != applicant) {
      need('member.role', 'relationToHead', m['relationToHead'] != null);
    }
    if (!child) {
      need('phone', 'phone', m['phone'] != null);
      need('member.maritalStatus', 'maritalStatus', m['maritalStatus'] != null);
    }
    need('member.hasWealth', 'hasWealth', m['wealth'] != null);
    if (child) {
      need('member.schooling', 'schooling', entry?['schooling'] != null);
    }
    switch (ownFather(payload, m)) {
      case 'unset':
        bad(['children', at, 'parentKey'], 'required');
      case 'ask':
        final father = entry?['father'] as Map?;
        final status = father?['status'] as Map?;
        if (father?['sayyid'] == null) {
          bad(['children', at, 'father', 'sayyid'], 'required');
        }
        if (status == null) {
          bad(['children', at, 'father', 'status'], 'required');
        } else if (status['status'] == 'other' &&
            status['explanation'] == null) {
          bad(['children', at, 'father', 'status', 'explanation'], 'explain');
        }
    }
    final theirs = (people[key] as Answers?) ?? const {};
    check(
      'person',
      personFacts(
        payload,
        m,
        theirs,
        c.country,
        c.today,
        gazaArrival: c.gazaArrival,
      ),
      theirs,
      ['answers', 'people', key],
      key,
    );
  }

  if (c.includeMedical && given['medicalNeed'] == 'yes') {
    final persons = (payload['medical'] as Map?)?['persons'] as List? ?? [];
    if (persons.isEmpty) bad(const ['medical', 'persons'], 'medicalWho');
    for (final (i, p) in persons.indexed) {
      final at = ['medical', 'persons', i];
      if (((p as Map)['condition'] as String).isEmpty &&
          required('medical.condition')) {
        bad([...at, 'condition'], 'required');
      }
      final theirs = (p['answers'] as Answers?) ?? const {};
      check(
        'medical',
        {...theirs, 'country': c.country},
        theirs,
        [...at, 'answers'],
        p['personKey'] as String,
      );
    }
  }

  if (given['aidReceived'] == 'yes') {
    final aid = answers['aid'] as List;
    if (aid.isEmpty) bad(const ['answers', 'aid'], 'aidList');
    for (final (i, entry) in aid.indexed) {
      check('aid', entry as Answers, entry, ['answers', 'aid', i], applicant);
      final to = entry['givenTo'];
      if (to is String &&
          to.isNotEmpty &&
          !members.any((m) => m['key'] == to)) {
        bad(['answers', 'aid', i, 'givenTo'], 'invalid');
      }
    }
  }
}
