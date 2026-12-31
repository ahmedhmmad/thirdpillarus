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
          required: flow.asks('area', usually: true),
        ),
        ask.text(
          'address.details',
          ask.words('details', t.intake_address_details),
          form.details,
          (v) => flow.edit((f) => f.details = v),
          required: flow.asks('details', usually: false),
        ),
        ask.select(
          'housing',
          ask.words('housing', t.intake_address_housing),
          form.housing,
          housings(t),
          (v) => flow.edit((f) => f.housing = v),
          required: flow.asks('housing', usually: true),
        ),
        if (form.housing == 'displaced')
          ask.pills(
            'wouldRent',
            t.intake_address_wouldRent,
            form.wouldRent,
            yesNo(t),
            (v) => flow.edit((f) => f.wouldRent = v),
          ),
      ],
    );
  }
}
