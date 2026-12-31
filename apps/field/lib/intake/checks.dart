import 'form.dart';
import 'payload.dart';
import 'signers.dart';

/// Something to correct before the registration can be sent.
class IntakeProblem {
  const IntakeProblem(this.path, this.key);

  /// Where it is in the payload, for example `['units', 0, 'members', 1, 'dob']`.
  final List<Object> path;

  /// The text that says what is wrong, for example `intake.err.date`.
  final String key;

  @override
  String toString() => '${path.join('.')}: $key';
}

/// What the server would refuse, in the order the web form lists it. A copy of `makeValidatedIntakeSchema` (shared) and
/// `validateForm` (web), so the worker hears of a mistake while the family is still there; the server decides. All three are held
/// to `packages/shared/src/intake-vectors.json`.
///
/// As there, a missing or unknown choice of a person or a wakalah hides the checks that need that whole person or wakalah, and
/// those that need the whole form. A person who does not agree is not a problem here (see [IntakeForm.consentComplete]).
List<IntakeProblem> intakeProblems(IntakeForm f, IntakeContext c) {
  final checks = _Checks(f, c)..run();
  final seen = <String>{};
  return [
    for (final p in checks.found)
      if (seen.add('$p')) p,
  ];
}

const _tri = {'yes', 'no', 'unsure'};
const _addressLengths = {'governorate': 200, 'area': 200, 'details': 500};

class _Checks {
  _Checks(this.form, this.c) : payload = intakePayload(form, c);

  final IntakeForm form;
  final IntakeContext c;
  final Map<String, dynamic> payload;
  final found = <IntakeProblem>[];

  /// Goes up with each missing or unknown choice (see [intakeProblems]).
  int _unanswered = 0;

  late final String _today = intakeDate(c.today.toUtc());
  late final List<Map<String, dynamic>> _members =
      (payload['units'] as List).first['members'] as List<Map<String, dynamic>>;

  /// The form settings: a question asked by default and made optional, or the other way round.
  bool _optional(String question) => _question(question) == false;
  bool _required(String question) => _question(question) == true;
  Object? _question(String id) => (c.questions[id] as Map?)?['required'];

  void _bad(List<Object> path, String error) =>
      found.add(IntakeProblem(path, 'intake.err.$error'));

  void run() {
    _choice(payload, 'familyType', [], const {
      'two_parents',
      'single_mother',
      'single_father',
      'kin',
      'nonkin',
      'no_children',
      'elderly',
    });
    if (form.adults.isEmpty) _bad(['units', 0, 'headKey'], 'required');
    for (final (i, m) in _members.indexed) {
      _person(m, ['units', 0, 'members', i]);
    }
    final address = payload['address'] as Map<String, dynamic>;
    for (final MapEntry(:key, :value) in _addressLengths.entries) {
      _length(address, key, ['address'], value);
    }
    _choice(payload, 'housing', [], const {
      'renting',
      'sharing',
      'homeless',
      'hospital',
      'owned',
      'damaged',
      'displaced',
      'other',
    }, optional: _optional('housing'));
    for (final (i, child) in (payload['children'] as List).indexed) {
      _choice(
        child as Map<String, dynamic>,
        'schooling',
        ['children', i],
        const {'in_school', 'not_in_school', 'too_young', 'university'},
        optional: true,
      );
    }
    final father = payload['fatherDetails'] as Map<String, dynamic>?;
    if (father != null) {
      _choice(father, 'sayyid', ['fatherDetails'], _tri, optional: true);
      _parentStatus(father, 'status', ['fatherDetails']);
    }
    _caretaker(payload['caretaker'] as Map<String, dynamic>?);
    for (final (i, m) in _medical.indexed) {
      _medicalAnswers(m, ['medical', 'persons', i]);
    }
    _length(payload, 'caseWorkerNotes', [], 5000);
    for (final (i, m) in _missing.indexed) {
      final at = ['missingDocuments', i];
      if (!_uuid.hasMatch(m['documentTypeId'] as String)) {
        _bad([...at, 'documentTypeId'], 'invalid');
      }
      _choice(m, 'reason', at, const {
        'lost',
        'elsewhere',
        'being_issued',
        'never_had',
        'other',
      });
    }
    _consent(payload['consent'] as Map<String, dynamic>);
    if (_unanswered == 0) {
      _wholeForm();
      _idNumbers();
      _formSettings();
    }
    // Not in the payload when it is not valid, so it is checked apart.
    for (final (i, p) in form.people.indexed) {
      final typed = p.noId ? '' : p.idNumber.trim();
      if (typed.isNotEmpty && !isValidIdNumber(typed)) {
        _bad(['units', 0, 'members', i, 'idNumber'], 'idRange');
      }
    }
  }

  static final _uuid = RegExp(
    r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    caseSensitive: false,
  );

  List<Map<String, dynamic>> get _medical => List<Map<String, dynamic>>.from(
    (payload['medical'] as Map?)?['persons'] as List? ?? const [],
  );
  List<Map<String, dynamic>> get _missing =>
      List<Map<String, dynamic>>.from(payload['missingDocuments'] as List);

  // ---- one answer

  void _choice(
    Map<String, dynamic> j,
    String key,
    List<Object> at,
    Set<String> allowed, {
    bool optional = false,
  }) {
    final v = j[key];
    if (v == null ? optional : allowed.contains(v)) return;
    _unanswered++;
    _bad([...at, key], 'required');
  }

  /// In UTF-16 units, as the server counts.
  void _length(Map<String, dynamic> j, String key, List<Object> at, int max) {
    final v = j[key];
    if (v is String && v.length > max) _bad([...at, key], 'invalid');
  }

  void _day(Map<String, dynamic> j, String key, List<Object> at) {
    final v = j[key];
    if (v is String && !isRealDay(v)) _bad([...at, key], 'date');
  }

  // ---- one part of the form

  void _person(Map<String, dynamic> m, List<Object> at) {
    for (final (field, problem) in const [
      ('nameArParts', 'nameAr'),
      ('nameEnParts', 'nameEn'),
    ]) {
      final name = m[field] as Map<String, dynamic>;
      for (final part in nameParts) {
        if (name[part] == null) {
          _unanswered++;
          _bad([...at, field, part], problem);
        }
        _length(name, part, [...at, field], maxNamePart);
      }
    }
    if (m['dob'] == null) {
      _unanswered++;
      _bad([...at, 'dob'], 'required');
    }
    _day(m, 'dob', at);
    _choice(m, 'gender', at, const {'male', 'female'});
    final phone = m['phone'];
    if (phone is String && !_isPhone(phone)) _bad([...at, 'phone'], 'phone');
    _choice(m, 'maritalStatus', at, const {
      'single',
      'married',
      'divorced',
      'widowed',
    }, optional: true);
    _choice(m, 'muslim', at, _tri);
    _choice(m, 'sayyid', at, _tri);
    _wealth(m['wealth'] as Map?, [...at, 'wealth']);
    _length(m, 'relationToHead', at, 100);
  }

  /// `normalizePhone` of the shared code: an international number, or a local one with the country's code put before it.
  bool _isPhone(String typed) {
    var s = typed.replaceAll(RegExp(r'[\s\-.()]'), '');
    if (s.startsWith('00')) s = '+${s.substring(2)}';
    if (!s.startsWith('+')) {
      final code = normalizeDigits(c.phoneCode)
          .replaceAll(RegExp(r'[\s\-+]'), '');
      if (!RegExp(r'^\d{1,3}$').hasMatch(code)) return false;
      s = '+$code${s.startsWith('0') ? s.substring(1) : s}';
    }
    return RegExp(r'^\+[1-9]\d{6,14}$').hasMatch(s);
  }

  void _wealth(Map? wealth, List<Object> at) {
    if (wealth == null) return;
    final decimals = c.currency == 'JOD' ? 3 : 2;
    final amount = RegExp(r'^\d+(\.\d+)?$');
    // The server first reads every amount, and then counts the decimals the currency allows.
    for (final field in wealthFields) {
      final v = wealth[field] as String;
      if (v.isEmpty) {
        _bad([
          ...at,
          field,
        ], field == 'cash' ? 'cashRequired' : 'incomeRequired');
      } else if (!amount.hasMatch(v)) {
        _bad([...at, field], 'amount');
      }
    }
    for (final field in wealthFields) {
      final v = wealth[field] as String;
      if (amount.hasMatch(v) &&
          v.contains('.') &&
          v.length - v.indexOf('.') - 1 > decimals) {
        _bad([...at, field], 'amount');
      }
    }
  }

  void _parentStatus(Map<String, dynamic> j, String key, List<Object> at) {
    final status = j[key] as Map<String, dynamic>?;
    if (status == null) return;
    _choice(
      status,
      'status',
      [...at, key],
      const {
        'deceased',
        'missing',
        'detention',
        'separated_here',
        'separated_elsewhere',
        'unable',
        'remarried',
        'abandoned',
        'unknown',
        'other',
      },
    );
    _length(status, 'explanation', [...at, key], 1000);
  }

  void _caretaker(Map<String, dynamic>? j) {
    if (j == null) return;
    const at = ['caretaker'];
    _length(j, 'relationship', at, 100);
    _parentStatus(j, 'fatherStatus', at);
    _parentStatus(j, 'motherStatus', at);
    _day(j, 'careSince', at);
    _choice(j, 'expectedLength', at, const {
      'temporary',
      'long_term',
    }, optional: true);
    _length(j, 'description', at, 2000);
  }

  void _medicalAnswers(Map<String, dynamic> m, List<Object> at) {
    _length(m, 'condition', at, 500);
    _choice(m, 'urgency', at, const {'routine', 'urgent', 'critical'});
    _day(m, 'evacuatedOn', at);
  }

  void _consent(Map<String, dynamic> consent) {
    for (final version in ['privacyNoticeVersion', 'wakalahWordingVersion']) {
      if (consent[version] != null) continue;
      _unanswered++;
      _bad(['consent', version], 'required');
    }
    for (final (i, p) in (consent['perPerson'] as List).indexed) {
      final w = (p as Map)['wakalah'] as Map<String, dynamic>?;
      if (w != null) _wakalah(w, ['consent', 'perPerson', i, 'wakalah']);
    }
  }

  void _wakalah(Map<String, dynamic> w, List<Object> at) {
    final before = _unanswered;
    final scopes = List<String>.from(w['scopes'] as List);
    if (!scopes.every(const {'orphan', 'rent', 'school', 'other'}.contains)) {
      _unanswered++;
      _bad([...at, 'scopes'], 'scopes');
    } else if (scopes.isEmpty || scopes.toSet().length != scopes.length) {
      _bad([...at, 'scopes'], 'scopes');
    }
    _length(w, 'otherProject', at, 300);
    _choice(w, 'consentMethod', at, const {
      'signature',
      'thumbprint',
      'verbal_witness',
    });
    _length(w, 'witnessName', at, 200);
    _length(w, 'witnessName2', at, 200);
    _day(w, 'validUntil', at);
    if (_unanswered != before) return;
    if (scopes.contains('other') && w['otherProject'] == null) {
      _bad([...at, 'otherProject'], 'otherProject');
    }
    if (w['consentMethod'] == 'verbal_witness') {
      for (final name in ['witnessName', 'witnessName2']) {
        if (w[name] == null) _bad([...at, name], 'witnesses');
      }
    }
    final until = w['validUntil'] as String?;
    if (until != null && until.compareTo(_today) < 0) {
      _bad([...at, 'validUntil'], 'validUntilPast');
    }
  }

  // ---- the whole form (`refineIntake` of the shared code)

  void _wholeForm() {
    final keys = {for (final m in _members) m['key'] as String};
    if (form.adults.isEmpty) _bad(['units', 0, 'headKey'], 'invalid');
    _attachments(keys);
    for (final (i, m) in _missing.indexed) {
      if (!keys.contains(m['personKey'])) {
        _bad(['missingDocuments', i, 'personKey'], 'invalid');
      }
    }
    for (final (i, m) in _medical.indexed) {
      final at = ['medical', 'persons', i];
      if (!keys.contains(m['personKey'])) _bad([...at, 'personKey'], 'invalid');
      final on = m['evacuatedOn'] as String?;
      if (m['evacuated'] == null) {
        _bad([...at, 'evacuated'], 'evacuatedRequired');
      } else if (m['evacuated'] == true && on == null) {
        _bad([...at, 'evacuatedOn'], 'evacuatedOnRequired');
      } else if (on != null && on.compareTo(_today) > 0) {
        _bad([...at, 'evacuatedOn'], 'evacuatedOnFuture');
      }
    }
    if (!form.wakalahAck) {
      _bad(['consent', 'wakalahAcknowledged'], 'wakalahAck');
    }
    if (!form.privacyAck) {
      _bad(['consent', 'privacyAcknowledged'], 'privacyAck');
    }
    final address = payload['address'] as Map;
    if (address['governorate'] == null) {
      _bad(['address', 'governorate'], 'required');
    }
    if (address['area'] == null && !_optional('area')) {
      _bad(['address', 'area'], 'required');
    }
    _family();
    _otherParents();
  }

  /// Each person belongs to somebody on the form, and nobody, by going round, to themselves.
  void _attachments(Set<String> keys) {
    final to = <String, String>{
      for (final m in _members)
        if (m['attachedTo'] != null)
          m['key'] as String: m['attachedTo'] as String,
    };
    for (final MapEntry(:key, :value) in to.entries) {
      final trail = {key};
      String? next = value;
      while (next != null && trail.add(next)) {
        next = to[next];
      }
      if (!keys.contains(value) || next != null) _bad(['units'], 'invalid');
    }
  }

  void _family() {
    final type = form.familyType;
    final head = _members
        .where((m) => m['roleInHousehold'] == 'head')
        .firstOrNull;
    final kids = _members
        .where((m) => isChildRole(m['roleInHousehold']))
        .length;
    void bad(String error) => _bad(['units'], error);
    if (head == null) bad('oneHead');
    final childless = type == 'no_children' || type == 'elderly';
    if (childless && kids > 0) bad('noChildren');
    if (type == 'elderly' && _members.length != 1) bad('elderlyAlone');
    if (!childless && kids == 0) bad('childRequired');
    _childrenYounger(type, head);
    if (type == 'two_parents') {
      if (head?['gender'] != 'male' || head?['maritalStatus'] != 'married') {
        bad('twoParentHead');
      }
      if (!_members.any(
        (m) => m['roleInHousehold'] == 'spouse' && m['gender'] == 'female',
      )) {
        bad('needWife');
      }
    }
    final gender = head?['gender'];
    if (type == 'single_mother' && gender == 'male') bad('motherHead');
    if (type == 'single_father' && gender == 'female') bad('fatherHead');
  }

  /// `childrenNotYounger` of the shared code: a child of the family is younger than the head, and than at least one wife.
  void _childrenYounger(String type, Map<String, dynamic>? head) {
    if (!const {
      'two_parents',
      'single_mother',
      'single_father',
    }.contains(type)) {
      return;
    }
    final wives = [
      for (final m in _members)
        if (m['roleInHousehold'] == 'spouse' ||
            m['relationToHead'] == 'co_wife')
          m['dob'] as String,
    ];
    for (final (i, m) in _members.indexed) {
      if (m['roleInHousehold'] != 'child') continue;
      final dob = m['dob'] as String;
      bool notAfter(String other) => dob.compareTo(other) <= 0;
      if ((head != null && notAfter(head['dob'] as String)) ||
          (wives.isNotEmpty && wives.every(notAfter))) {
        _bad(['units', 0, 'members', i, 'dob'], 'childNotYounger');
      }
    }
  }

  void _otherParents() {
    final father = payload['fatherDetails'] as Map?;
    if (father != null && father['status'] == null) {
      _bad(['fatherDetails', 'status'], 'parentStatus');
    }
    final caretaker = payload['caretaker'] as Map?;
    if (caretaker != null) {
      for (final field in [
        form.familyType == 'kin' ? 'relationship' : 'description',
        'fatherStatus',
        'motherStatus',
        'careSince',
        'expectedLength',
      ]) {
        if (caretaker[field] == null) _bad(['caretaker', field], 'required');
      }
    }
    for (final (part, field, status) in [
      ('fatherDetails', 'status', father?['status']),
      ('caretaker', 'fatherStatus', caretaker?['fatherStatus']),
      ('caretaker', 'motherStatus', caretaker?['motherStatus']),
    ]) {
      if (status is Map &&
          status['status'] == 'other' &&
          status['explanation'] == null) {
        _bad([part, field, 'explanation'], 'explain');
      }
    }
  }

  /// Everybody has an ID number, or a reason why not. One typed wrong is told apart.
  void _idNumbers() {
    for (final (i, p) in form.people.indexed) {
      if (p.noId ? p.noIdReason.isEmpty : p.idNumber.trim().isEmpty) {
        _bad(['units', 0, 'members', i, 'idNumber'], 'idRequired');
      }
    }
  }

  // ---- questions the form settings of the country made required

  void _formSettings() {
    if (_required('details') &&
        (payload['address'] as Map)['details'] == null) {
      _bad(['address', 'details'], 'required');
    }
    for (final (i, p) in form.people.indexed) {
      final m = _members[i];
      final child = isChildRole(m['roleInHousehold']);
      void need(String question, String field, bool answered) {
        if (_required(question) && !answered) {
          _bad(['units', 0, 'members', i, field], 'required');
        }
      }

      if (i == 0 && !child) need('phone', 'phone', m['phone'] != null);
      if (!child) {
        need(
          'member.maritalStatus',
          'maritalStatus',
          m['maritalStatus'] != null,
        );
      }
      need('member.hasWealth', 'hasWealth', m['wealth'] != null);
      if (child) {
        need('member.schooling', 'schooling', p.schooling.isNotEmpty);
      }
    }
    if (_required('medical.condition')) {
      for (final (i, m) in _medical.indexed) {
        if ((m['condition'] as String).isEmpty) {
          _bad(['medical', 'persons', i, 'condition'], 'required');
        }
      }
    }
  }
}
