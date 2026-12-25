import 'form.dart';
import 'payload.dart';

typedef _Member = Map<String, dynamic>;

/// Who signs for whom: person key -> the key of the signer. An adult signs for themselves; a minor's signature is that of the head
/// of the family unit the server will put them in (`splitFamilyUnits` and `pickHead` of `packages/shared/src/family-units.ts`).
/// Empty while the family type, the applicant or a real date of birth is missing: nothing can be planned then.
Map<String, String> signersOf(IntakeForm f, DateTime today) {
  if (f.familyType.isEmpty || f.adults.isEmpty) return {};
  if (!f.people.every((p) => isRealDay(p.dob))) return {};
  final members = intakeMembers(f, '');
  final units = <String, List<_Member>>{};
  final starts = {for (final m in members) m['key']: _startsUnit(m, today)};
  final byKey = {for (final m in members) m['key']: m};
  String unitOf(_Member m, [int depth = 0]) {
    final own = starts[m['key']];
    if (own != null) return own;
    final parent = depth < 5 ? byKey[m['attachedTo']] : null;
    return parent == null ? _main : unitOf(parent, depth + 1);
  }

  for (final m in members) {
    (units[unitOf(m)] ??= []).add(m);
  }
  final signers = <String, String>{};
  for (final MapEntry(key: id, value: unit) in units.entries) {
    final leader = id == _main
        ? null
        : unit.firstWhere((m) => starts[m['key']] != null);
    final head = _headOf(unit, f.familyType, leader: leader)['key'] as String;
    for (final m in unit) {
      final key = m['key'] as String;
      signers[key] = ageOn(m['dob'] as String, today) < 18 ? head : key;
    }
  }
  return signers;
}

const _main = 'main';

/// The age in full years on the UTC day of [day]; [dob] is `YYYY-MM-DD`.
int ageOn(String dob, DateTime day) {
  final now = intakeDate(day.toUtc());
  final years = int.parse(now.substring(0, 4)) - int.parse(dob.substring(0, 4));
  return now.substring(5).compareTo(dob.substring(5)) < 0 ? years - 1 : years;
}

/// `YYYY-MM-DD` in Latin digits, and a day the calendar has.
bool isRealDay(String text) {
  if (!RegExp(r'^\d{4}-\d{2}-\d{2}$').hasMatch(text)) return false;
  final day = DateTime.tryParse('${text}T00:00:00Z');
  return day != null && intakeDate(day) == text;
}

bool _isChild(_Member m) => isChildRole(m['roleInHousehold']);

/// The separate family unit this member starts, or null.
String? _startsUnit(_Member m, DateTime today) {
  final key = m['key'];
  if (_isChild(m)) {
    if (ageOn(m['dob'] as String, today) < 15) return null;
    final income = (m['wealth'] as Map?)?['monthlyIncome'] as String?;
    final alone = const {'divorced', 'widowed'}.contains(m['maritalStatus']);
    final supports =
        (double.tryParse(income ?? '') ?? 0) > 0 ||
        m['hasChildrenWithThem'] == true;
    return m['maritalStatus'] == 'married' || (alone && supports)
        ? 'child:$key'
        : null;
  }
  if (m['ownUnit'] != true) return null;
  return switch (m['relationToHead']) {
    'father_in_law' || 'mother_in_law' => 'in_laws',
    'father' || 'mother' => 'parents',
    _ => 'relative:$key',
  };
}

/// The husband of a married couple; else, in a unit split off, who started it ([leader]); else, with caretakers, the man and then
/// the woman; else the applicant.
_Member _headOf(List<_Member> unit, String familyType, {_Member? leader}) {
  bool adult(_Member m) => !_isChild(m) || m == leader;
  _Member? first(bool Function(_Member m) test) => unit.where(test).firstOrNull;
  bool husband(_Member m) =>
      adult(m) && m['maritalStatus'] == 'married' && m['gender'] == 'male';
  final wife = first(
    (m) =>
        adult(m) && m['maritalStatus'] == 'married' && m['gender'] == 'female',
  );
  bool applicant(_Member m) => m['roleInHousehold'] == 'head';
  final man = first((m) => husband(m) && applicant(m)) ?? first(husband);
  if (man != null && wife != null) return man;
  if (leader != null) return leader;
  if (familyType == 'kin' || familyType == 'nonkin') {
    return first((m) => !_isChild(m) && m['gender'] == 'male') ??
        first((m) => !_isChild(m) && m['gender'] == 'female') ??
        first(applicant) ??
        unit.first;
  }
  return first(applicant) ?? first(adult) ?? unit.first;
}
