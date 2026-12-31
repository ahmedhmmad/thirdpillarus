import 'dart:convert';

import 'package:flutter/material.dart';

import '../../../intake/form.dart';
import '../../../theme.dart';
import '../../../widgets/marks.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';

/// Which describes this family? One card per type, as in Intake.dc.html.
class FamilyTypeStep extends StatelessWidget {
  const FamilyTypeStep(this.ask, {super.key});
  final Ask ask;

  Future<void> _choose(BuildContext context, String type) async {
    final flow = ask.flow;
    if (type == flow.form.familyType) return;
    final t = ask.t;
    // Whom the new type leaves no place for: asked first when something was filled in about them.
    final after = IntakeForm.fromJson(
      jsonDecode(jsonEncode(flow.form.toJson())) as Map<String, dynamic>,
    )..chooseFamilyType(type);
    final stay = {for (final p in after.people) p.key};
    final gone = [
      for (final p in flow.form.people)
        if (!stay.contains(p.key) &&
            (_started(p) || flow.files.any((f) => f.personKey == p.key)))
          nameInText(t, flow.form, p),
    ];
    if (gone.isNotEmpty &&
        !await askDelete(
          context,
          title: t.field_intake_typeTitle,
          body: t.field_intake_typeBody(gone.join('، ')),
          yes: t.field_intake_typeYes,
        )) {
      return;
    }
    flow.edit((f) => f.chooseFamilyType(type));
  }

  static bool _started(IntakePerson p) =>
      [
        p.nameAr,
        p.nameEn,
        p.dob,
        p.idNumber,
        p.phone,
        p.muslim,
        p.sayyid,
        p.hasWealth,
      ].any((v) => v.trim().isNotEmpty) ||
      p.answers.isNotEmpty ||
      p.docs.isNotEmpty;

  @override
  Widget build(BuildContext context) => PageCards([
    ask.group('familyType', ask.t.intake_chooseOne, [
      for (final (id, text) in familyTypes(ask.t))
        _TypeCard(
          key: Key('type-$id'),
          text: text,
          chosen: ask.flow.form.familyType == id,
          onTap: () => _choose(context, id),
        ),
    ], required: true),
    IntakeCard(
      children: ask.questions(
        'family',
        ask.flow.facts.family,
        ask.flow.form.answers,
        'answers.family',
        'home',
      ),
    ),
  ]);
}

class _TypeCard extends StatelessWidget {
  const _TypeCard({
    super.key,
    required this.text,
    required this.chosen,
    required this.onTap,
  });
  final String text;
  final bool chosen;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: Semantics(
      inMutuallyExclusiveGroup: true,
      selected: chosen,
      button: true,
      child: Material(
        color: chosen ? AppColors.navy : AppColors.surface,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(color: chosen ? AppColors.navy : AppColors.divider),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(12),
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: 56),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      text,
                      style: TextStyle(
                        fontSize: 16,
                        fontWeight: FontWeight.w700,
                        color: chosen ? AppColors.cream : AppColors.ink,
                      ),
                    ),
                  ),
                  if (chosen) const TickMark(color: AppColors.gold),
                ],
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
