import 'package:flutter/material.dart';

import '../../../intake/form.dart';
import '../../../theme.dart';
import '../../../widgets/latin_digits.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';

/// The other parent of a single parent's children, or the parents of children in somebody's care, and the list of the children: each
/// has their own page after this one.
class ChildrenStep extends StatelessWidget {
  const ChildrenStep(this.ask, {super.key});
  final Ask ask;

  Future<void> _add() async {
    final flow = ask.flow;
    // What is missing here is asked first; that there is no child yet is what this button is for.
    if (!flow.check() && flow.errors.keys.any((path) => path != 'units')) {
      return;
    }
    final child = IntakePerson.fresh('c');
    flow.edit((f) => f.children.add(child));
    await flow.go('child:${child.key}');
  }

  List<Widget> _status(String path, String label, IntakeStatus status) {
    final Ask(:t, :flow) = ask;
    return [
      ask.select(
        // An unanswered one is named by itself, a wrong one by its part.
        flow.errors.containsKey('$path.status') ? '$path.status' : path,
        label,
        status.status,
        parentStatuses(t),
        (v) => flow.edit((_) => status.status = v),
        required: true,
      ),
      if (status.status == 'other')
        ask.text(
          '$path.explanation',
          t.intake_parentStatus_explain,
          status.explanation,
          (v) => flow.edit((_) => status.explanation = v),
          required: true,
        ),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final type = form.familyType;
    final sayyid = ask.pills(
      'fatherSayyid',
      t.intake_father_sayyid,
      form.fatherSayyid,
      yesNoUnsure(t),
      (v) => flow.edit((f) => f.fatherSayyid = v),
      required: true,
    );
    final care = form.caretaker;
    return PageCards([
      if (type == 'single_mother' || type == 'single_father')
        IntakeCard(
          title: type == 'single_mother'
              ? t.intake_father_title
              : t.intake_mother_title,
          children: [
            if (type == 'single_mother') sayyid,
            ..._status(
              'fatherDetails.status',
              t.intake_father_status,
              form.father,
            ),
          ],
        ),
      if (type == 'kin' || type == 'nonkin')
        IntakeCard(
          title: t.intake_caretaker_title,
          children: [
            sayyid,
            if (type == 'kin')
              ask.text(
                'caretaker.relationship',
                t.intake_caretaker_relationship,
                care.relationship,
                (v) => flow.edit((_) => care.relationship = v),
                required: true,
              ),
            ask.date(
              'caretaker.careSince',
              t.intake_caretaker_careSince,
              care.careSince,
              (v) => flow.edit((_) => care.careSince = v),
              required: true,
            ),
            ask.pills(
              'caretaker.expectedLength',
              t.intake_caretaker_expectedLength,
              care.expectedLength,
              careLengths(t),
              (v) => flow.edit((_) => care.expectedLength = v),
              required: true,
            ),
            if (type == 'nonkin')
              ask.text(
                'caretaker.description',
                t.intake_caretaker_description,
                care.description,
                (v) => flow.edit((_) => care.description = v),
                kind: IntakeInput.notes,
                required: true,
              ),
            ..._status(
              'caretaker.fatherStatus',
              t.intake_caretaker_fatherStatus,
              form.father,
            ),
            ..._status(
              'caretaker.motherStatus',
              t.intake_caretaker_motherStatus,
              care.mother,
            ),
            if (type == 'nonkin') IntakeHint(t.intake_caretaker_safeguarding),
          ],
        ),
      ask.group('units', stepTitle(t, flow.step, type), [
        if (form.children.isEmpty) IntakeHint(t.intake_child_none),
        for (final c in form.children)
          _ChildRow(
            key: Key('child-${c.key}'),
            place: personPlace(t, form, c),
            name: personName(t, form, c),
            born: c.dob,
            open: t.field_intake_open,
            onTap: () => flow.go('child:${c.key}'),
          ),
        IntakeAdd(
          key: const Key('add-child'),
          label: t.intake_child_add,
          onPressed: _add,
        ),
      ], required: true),
    ]);
  }
}

class _ChildRow extends StatelessWidget {
  const _ChildRow({
    super.key,
    required this.place,
    required this.name,
    required this.born,
    required this.open,
    required this.onTap,
  });
  final String place;
  final String name;
  final String born;
  final String open;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: Material(
      color: AppColors.tile,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: const BorderSide(color: AppColors.tileLine),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 56),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
            child: Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        name,
                        style: const TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                          color: AppColors.ink,
                        ),
                      ),
                      IntakeHint(
                        [
                          if (name != place) place,
                          if (born.isNotEmpty) isolatedDate(born),
                        ].join(' · '),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                Text(
                  open,
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w700,
                    color: AppColors.navy,
                    decoration: TextDecoration.underline,
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}
