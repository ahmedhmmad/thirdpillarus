import 'package:flutter/material.dart';

import '../../../intake/form.dart';
import '../../../intake/signers.dart';
import '../../../theme.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';

/// One person of the family with the zakat questions, as `PersonFields` of the web form asks them.
class PersonStep extends StatelessWidget {
  const PersonStep(this.ask, this.person, {super.key});
  final Ask ask;
  final IntakePerson person;

  bool get _child => ask.flow.form.children.any((c) => c.key == person.key);

  Future<void> _remove(BuildContext context) async {
    final Ask(:t, :flow) = ask;
    if (!await askDelete(
      context,
      title: t.field_intake_removeTitle(nameInText(t, flow.form, person)),
      body: t.field_intake_removeBody,
      yes: t.intake_remove,
    )) {
      return;
    }
    final to = _child ? 'children' : 'adult:${flow.form.adults.first.key}';
    flow.edit((f) => f.removePerson(person.key));
    await flow.go(to);
  }

  Future<void> _addNext() async {
    final flow = ask.flow;
    if (!flow.check()) return;
    final next = IntakePerson.fresh(_child ? 'c' : 'a');
    final child = _child;
    flow.edit((f) => (child ? f.children : f.adults).add(next));
    await flow.go('${child ? 'child' : 'adult'}:${next.key}');
  }

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final p = person;
    final child = _child;
    final applicant = p.key == form.adults.first.key;
    final type = form.familyType;
    final at = 'units.0.members.${flow.indexOf(p)}';
    final age = isRealDay(p.dob) ? ageOn(p.dob, flow.services.clock()) : null;
    void set(void Function() change) => flow.edit((_) => change());

    final sexFixed = applicant
        ? const {'single_mother', 'single_father', 'two_parents'}.contains(type)
        : !child && relationGender(p.relation) != null;
    final last =
        p.key == (child ? form.children : form.adults).last.key &&
        type != 'elderly';

    return PageCards([
      IntakeCard(
        key: Key('person-${p.key}'),
        title: personPlace(t, form, p),
        strong: applicant,
        tile: !applicant,
        trailing: applicant
            ? null
            : TextButton(
                key: const Key('remove-person'),
                onPressed: () => _remove(context),
                style: TextButton.styleFrom(
                  minimumSize: const Size(48, 48),
                  foregroundColor: AppColors.dangerFg,
                ),
                child: Text(
                  t.intake_remove,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
        children: [
          if (!applicant && !child)
            ask.select(
              '$at.relationToHead',
              ask.words('member.role', t.intake_person_relation),
              p.relation,
              [
                for (final r in adultRelations)
                  if (type == 'two_parents' ||
                      (r != 'wife' && r != 'co_wife') ||
                      r == p.relation)
                    (r, relationWord(t, r)),
              ],
              (v) => flow.edit((f) => f.chooseRelation(p.key, v)),
            ),
          if (child)
            ask.pills(
              '$at.kind',
              t.intake_child_kind,
              p.kind,
              childKinds(t),
              (v) => set(() => p.kind = v),
            ),
          for (final (field, title, name, kind) in [
            (
              'nameArParts',
              t.intake_person_nameAr,
              p.nameArParts,
              IntakeInput.arabic,
            ),
            (
              'nameEnParts',
              t.intake_person_nameEn,
              p.nameEnParts,
              IntakeInput.english,
            ),
          ])
            for (final part in nameParts)
              ask.text(
                '$at.$field.$part',
                '$title · ${namePartWord(t, part)}',
                name[part]!,
                (v) => set(() => name[part] = v),
                kind: kind,
                required: true,
              ),
          ask.date(
            '$at.dob',
            ask.words('member.dob', t.intake_person_dob),
            p.dob,
            (v) => set(() => p.dob = v),
            required: true,
          ),
          ask.select(
            '$at.gender',
            ask.words('member.gender', t.intake_person_gender),
            p.gender,
            genders(t),
            sexFixed ? null : (v) => set(() => p.gender = v),
            required: true,
          ),
          if (p.noId)
            ask.select(
              '$at.idNumber',
              t.intake_person_noIdReason,
              p.noIdReason,
              missingReasons(t),
              (v) => set(() => p.noIdReason = v),
              required: true,
            )
          else
            ask.text(
              '$at.idNumber',
              ask.words('member.idNumber', t.intake_person_idNumber),
              p.idNumber,
              (v) => set(() => p.idNumber = v),
              kind: IntakeInput.id,
              required: true,
            ),
          IntakeCheck(
            key: const Key('no-id'),
            value: p.noId,
            label: t.intake_person_noId,
            onChanged: (v) => set(() {
              p.noId = v;
              p.idNumber = '';
              p.noIdReason = '';
            }),
          ),
          ask.text(
            '$at.phone',
            ask.words('phone', t.intake_person_phone),
            p.phone,
            (v) => set(() => p.phone = v),
            kind: IntakeInput.phone,
            required: applicant && flow.asks('phone', usually: false),
          ),
          if (!child || (age ?? 0) >= 15)
            ask.select(
              '$at.maritalStatus',
              ask.words('member.maritalStatus', t.intake_person_marital),
              p.maritalStatus,
              maritalStatuses(t),
              applicant && type == 'two_parents'
                  ? null
                  : (v) => set(() => p.maritalStatus = v),
              required:
                  !child && flow.asks('member.maritalStatus', usually: false),
            ),
          if (child &&
              (age ?? 0) >= 15 &&
              const {'divorced', 'widowed'}.contains(p.maritalStatus))
            IntakeCheck(
              key: const Key('has-children'),
              value: p.hasChildrenWithThem,
              label: t.intake_child_hasChildren,
              onChanged: (v) => set(() => p.hasChildrenWithThem = v),
            ),
          if (child)
            ask.select(
              'children.${form.children.indexOf(p)}.schooling',
              ask.words('member.schooling', t.intake_child_schooling),
              p.schooling,
              schoolings(t),
              (v) => set(() => p.schooling = v),
              required: flow.asks('member.schooling', usually: false),
            ),
          if (!applicant && form.people.length > 1)
            ask.select(
              '$at.attachedTo',
              t.intake_person_attachedTo,
              p.attachedTo.isEmpty ? _main : p.attachedTo,
              [
                (_main, t.intake_person_attachedNone),
                for (final other in form.people)
                  if (other.key != p.key)
                    (other.key, personName(t, form, other)),
              ],
              (v) => set(() => p.attachedTo = v == _main ? '' : v),
            ),
          if (!applicant && !child && p.relation.isNotEmpty)
            IntakeCheck(
              key: const Key('own-unit'),
              value: p.ownUnit,
              label: t.intake_person_ownUnit,
              onChanged: (v) => set(() {
                p
                  ..ownUnit = v
                  ..ownUnitSet = true;
              }),
            ),
        ],
      ),
      IntakeCard(
        title: t.intake_zakat_label,
        tile: !applicant,
        children: [
          ask.pills(
            '$at.muslim',
            child
                ? t.intake_person_muslimChild
                : ask.words('member.muslim', t.intake_person_muslim),
            p.muslim,
            yesNoUnsure(t),
            (v) => set(() => p.muslim = v),
            required: true,
          ),
          if (!child)
            ask.pills(
              '$at.sayyid',
              ask.words('member.sayyid', t.intake_person_sayyid),
              p.sayyid,
              yesNoUnsure(t),
              (v) => set(() => p.sayyid = v),
              required: true,
            ),
          ask.pills(
            '$at.hasWealth',
            child
                ? t.intake_wealth_askChild
                : ask.words('member.hasWealth', t.intake_wealth_ask),
            p.hasWealth,
            yesNo(t),
            (v) => set(() => p.hasWealth = v),
            required: flow.asks('member.hasWealth', usually: false),
          ),
          if (p.hasWealth == 'yes')
            for (final field in wealthFields)
              ask.text(
                '$at.wealth.$field',
                '${ask.words('wealth.$field', wealthWord(t, field))} (${flow.kit.currency})',
                p.wealth[field] ?? '',
                (v) => set(() => p.wealth[field] = v),
                kind: IntakeInput.amount,
                required: askedAmounts.contains(field),
              ),
        ],
      ),
      if (last)
        IntakeAdd(
          key: const Key('add-person'),
          label: child ? t.intake_child_add : t.intake_adult_add,
          onPressed: _addNext,
        ),
    ]);
  }

  static const _main = 'main';
}
