import 'package:flutter/material.dart';

import '../../intake/flow.dart';
import '../../l10n/app_localizations.dart';
import 'parts.dart';
import 'words.dart';

/// The questions of the open page: each with its label, its red star, and what is wrong with its answer. [path] is where the answer
/// is in the payload, as the problems name it.
class Ask {
  Ask(this.context, this.flow, this.anchors) : t = AppLocalizations.of(context);

  final BuildContext context;
  final IntakeFlow flow;
  final IntakeAnchors anchors;
  final AppLocalizations t;

  /// The country's own words for [question], or [usual].
  String words(String question, String usual) =>
      flow.wordsOf(question, isArabic(context) ? 'ar' : 'en') ?? usual;

  Widget _answer(
    String path,
    String label,
    bool required,
    Widget Function(BuildContext context, FocusNode node, bool wrong) builder,
  ) => IntakeAnswer(
    key: Key('answer-$path'),
    path: path,
    label: label,
    required: required,
    anchors: anchors,
    error: switch (flow.errors[path]) {
      final key? => problemText(t, key),
      _ => null,
    },
    builder: builder,
  );

  Widget text(
    String path,
    String label,
    String value,
    ValueChanged<String> onChanged, {
    IntakeInput kind = IntakeInput.words,
    bool required = false,
  }) => _answer(
    path,
    label,
    required,
    (_, node, wrong) => IntakeText(
      value: value,
      onChanged: onChanged,
      label: spokenLabel(label, required),
      kind: kind,
      node: node,
      wrong: wrong,
    ),
  );

  Widget date(
    String path,
    String label,
    String value,
    ValueChanged<String> onChanged, {
    bool required = false,
  }) => _answer(
    path,
    label,
    required,
    (_, node, wrong) => IntakeDate(
      value: value,
      onChanged: onChanged,
      label: spokenLabel(label, required),
      node: node,
      wrong: wrong,
    ),
  );

  Widget select(
    String path,
    String label,
    String value,
    Choices options,
    ValueChanged<String>? onChanged, {
    bool required = false,
  }) => _answer(
    path,
    label,
    required,
    (_, node, wrong) => IntakeSelect(
      value: value,
      options: options,
      onChanged: onChanged,
      label: spokenLabel(label, required),
      node: node,
      wrong: wrong,
    ),
  );

  Widget pills(
    String path,
    String label,
    String value,
    Choices options,
    ValueChanged<String> onChanged, {
    bool required = false,
  }) => _answer(
    path,
    label,
    required,
    (_, node, _) => Focus(
      focusNode: node,
      skipTraversal: true,
      child: Semantics(
        container: true,
        explicitChildNodes: true,
        label: spokenLabel(label, required),
        child: IntakePills(
          value: value,
          options: options,
          onChanged: onChanged,
        ),
      ),
    ),
  );

  /// Several boxes to tick under one question.
  Widget group(
    String path,
    String label,
    List<Widget> children, {
    bool required = false,
  }) => _answer(
    path,
    label,
    required,
    (_, node, _) => Focus(
      focusNode: node,
      skipTraversal: true,
      child: Semantics(
        container: true,
        explicitChildNodes: true,
        label: spokenLabel(label, required),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final (i, child) in children.indexed) ...[
              if (i > 0) const SizedBox(height: 8),
              child,
            ],
          ],
        ),
      ),
    ),
  );
}

/// The cards of a page, one under the other.
class PageCards extends StatelessWidget {
  const PageCards(this.children, {super.key});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      for (final (i, child) in children.indexed) ...[
        if (i > 0) const SizedBox(height: 14),
        child,
      ],
    ],
  );
}
