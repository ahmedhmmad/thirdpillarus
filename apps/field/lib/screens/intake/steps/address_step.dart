import 'package:flutter/material.dart';

import '../ask.dart';
import '../parts.dart';
import '../words.dart';

/// Where the family lives, and how.
class AddressStep extends StatelessWidget {
  const AddressStep(this.ask, {super.key});
  final Ask ask;

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final facts = flow.facts.family;
    return IntakeCard(
      children: [
        ask.text(
          'address.governorate',
          ask.words('governorate', t.intake_address_governorate),
          form.governorate,
          (v) => flow.edit((f) => f.governorate = v),
          required: true,
        ),
        ask.text(
          'address.area',
          ask.words('area', t.intake_address_area),
          form.area,
          (v) => flow.edit((f) => f.area = v),
          required: flow.asks('area'),
        ),
        ...ask.questions(
          'family',
          facts,
          form.answers,
          'answers.family',
          'address',
        ),
        ask.select(
          'housing',
          ask.words('housing', t.intake_address_housing),
          form.housing,
          [
            for (final h in housings(t))
              if (h.$1 != 'displaced' ||
                  flow.kit.displacedHousing ||
                  form.housing == h.$1)
                h,
          ],
          (v) => flow.edit((f) => f.housing = v),
          required: flow.asks('housing'),
        ),
        ...ask.questions(
          'family',
          facts,
          form.answers,
          'answers.family',
          'housing',
        ),
      ],
    );
  }
}
