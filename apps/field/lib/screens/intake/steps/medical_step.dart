import 'package:flutter/material.dart';

import '../../../intake/form.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';

/// Who needs medical support. Only asked of staff who hold the medical permission.
class MedicalStep extends StatelessWidget {
  const MedicalStep(this.ask, {super.key});
  final Ask ask;

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final order = form.medical.keys.toList();
    return PageCards([
      IntakeHint(t.intake_medical_note),
      for (final p in form.people)
        IntakeCard(
          key: Key('medical-${p.key}'),
          tile: true,
          children: [
            IntakeCheck(
              key: Key('needs-${p.key}'),
              value: form.medical.containsKey(p.key),
              label: t.intake_medical_needs(nameInText(t, form, p)),
              framed: false,
              onChanged: (on) => flow.edit(
                (f) => on
                    ? f.medical[p.key] = IntakeMedical()
                    : f.medical.remove(p.key),
              ),
            ),
            if (form.medical[p.key] case final m?)
              ..._answers(m, 'medical.persons.${order.indexOf(p.key)}'),
          ],
        ),
    ]);
  }

  List<Widget> _answers(IntakeMedical m, String at) {
    final Ask(:t, :flow) = ask;
    return [
      ask.text(
        '$at.condition',
        ask.words('medical.condition', t.intake_medical_condition),
        m.condition,
        (v) => flow.edit((_) => m.condition = v),
        required: flow.asks('medical.condition', usually: false),
      ),
      ask.select(
        '$at.urgency',
        ask.words('medical.urgency', t.intake_medical_urgency),
        m.urgency,
        urgencies(t),
        (v) => flow.edit((_) => m.urgency = v),
      ),
      ask.pills(
        '$at.evacuated',
        ask.words('medical.evacuated', t.intake_medical_evacuated),
        m.evacuated,
        yesNo(t),
        (v) => flow.edit((_) {
          m.evacuated = v;
          if (v != 'yes') m.evacuatedOn = '';
        }),
        required: true,
      ),
      if (m.evacuated == 'yes')
        ask.date(
          '$at.evacuatedOn',
          ask.words('medical.evacuatedOn', t.intake_medical_evacuatedOn),
          m.evacuatedOn,
          (v) => flow.edit((_) => m.evacuatedOn = v),
          required: true,
        ),
    ];
  }
}
