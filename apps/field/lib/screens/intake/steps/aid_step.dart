import 'package:flutter/material.dart';

import '../../../intake/answers.dart' show maxAidEntries;
import '../../../intake/questions.dart';
import '../../../theme.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';

/// What the family got from other charities.
class AidStep extends StatelessWidget {
  const AidStep(this.ask, {super.key});
  final Ask ask;

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final received = form.answers['aidReceived'] == 'yes';
    return PageCards([
      IntakeCard(
        children: ask.questions(
          'family',
          flow.facts.family,
          form.answers,
          'answers.family',
          'aid',
        ),
      ),
      if (received) ...[
        for (final (i, a) in form.aid.indexed) _entry(context, i, a),
        ask.group('answers.aid', '', [
          if (form.aid.length < maxAidEntries)
            IntakeAdd(
              key: const Key('add-aid'),
              label: t.field_intake_aidAdd,
              onPressed: () => flow.edit((f) => f.aid.add({})),
            ),
        ]),
      ],
    ]);
  }

  Widget _entry(BuildContext context, int i, Answers a) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    return IntakeCard(
      key: ObjectKey(a),
      title: t.field_intake_aidN(i + 1),
      tile: true,
      trailing: TextButton(
        key: Key('remove-aid-$i'),
        onPressed: () => flow.edit((f) => f.aid.removeAt(i)),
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
        ...ask.questions('aid', a, a, 'answers.aid.$i'),
        ask.select(
          'answers.aid.$i.givenTo',
          t.field_intake_aidFor,
          switch (a['givenTo']) {
            final String key => key,
            _ => _family,
          },
          [
            (_family, t.field_intake_aidFamily),
            for (final p in form.people) (p.key, personName(t, form, p)),
          ],
          (v) => flow.edit(
            (_) => v == _family ? a.remove('givenTo') : a['givenTo'] = v,
          ),
        ),
      ],
    );
  }

  static const _family = 'family';
}
