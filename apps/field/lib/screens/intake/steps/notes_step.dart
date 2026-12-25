import 'package:flutter/material.dart';

import '../ask.dart';
import '../parts.dart';

/// What the case worker wants the reviewer to know.
class NotesStep extends StatelessWidget {
  const NotesStep(this.ask, {super.key});
  final Ask ask;

  @override
  Widget build(BuildContext context) => IntakeCard(
    children: [
      ask.text(
        'caseWorkerNotes',
        ask.words('caseWorkerNotes', ask.t.intake_notes_label),
        ask.flow.form.caseWorkerNotes,
        (v) => ask.flow.edit((f) => f.caseWorkerNotes = v),
        kind: IntakeInput.notes,
      ),
    ],
  );
}
