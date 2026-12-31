import 'package:flutter/material.dart';

import '../../intake/flow.dart';
import '../../intake/form.dart';
import '../../intake/questions.dart';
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

  /// The questions of the list that apply now, except the documents: those have their own page. [at] is where [answers] are in the
  /// payload.
  List<Widget> questions(
    String scope,
    Facts facts,
    Answers answers,
    String at, [
    String? block,
  ]) => [
    for (final q in askedNow(scope, facts, block))
      if (!q.isFile) ...[
        _question(q, facts, answers, '$at.${q.id}'),
        if (q.help case final help?) IntakeHint(help.of(_lang)),
      ],
  ];

  String get _lang => isArabic(context) ? 'ar' : 'en';

  Widget _question(
    IntakeQuestion q,
    Facts facts,
    Answers answers,
    String path,
  ) {
    final label = q.label.of(_lang);
    final required = q.isNeeded(facts);
    final value = switch (answers[q.id]) {
      final String s => s,
      _ => '',
    };
    void set(Object v) => flow.edit((f) {
      answers[q.id] = v;
      // The first one is opened at once.
      if (q.id == 'aidReceived' && v == 'yes' && f.aid.isEmpty) f.aid.add({});
    });
    final choices = choicesOf(q, _lang);
    return switch (q.type) {
      'date' => date(path, label, value, set, required: required),
      'choice' when choices.length <= 3 => pills(
        path,
        label,
        value,
        choices,
        set,
        required: required,
      ),
      'choice' => select(path, label, value, choices, set, required: required),
      'multi' => group(path, label, [
        for (final (id, text) in choices)
          IntakeCheck(
            key: Key('$path-$id'),
            value: _chosen(answers[q.id]).contains(id),
            label: text,
            onChanged: (on) => set([
              for (final (other, _) in choices)
                if (other == id ? on : _chosen(answers[q.id]).contains(other))
                  other,
            ]),
          ),
      ], required: required),
      _ => text(
        path,
        label,
        value,
        set,
        kind: switch (q.type) {
          'phone' => IntakeInput.phone,
          'count' => IntakeInput.count,
          'amount' => IntakeInput.amount,
          _ => IntakeInput.words,
        },
        required: required,
      ),
    };
  }

  static List<Object?> _chosen(Object? answer) =>
      answer is List ? answer : const [];

  /// Where a parent is, with an explanation for `other`.
  List<Widget> parentStatus(String path, String label, IntakeStatus status) => [
    select(
      // An unanswered one is named by itself, a wrong one by its part.
      flow.errors.containsKey('$path.status') ? '$path.status' : path,
      label,
      status.status,
      parentStatuses(t),
      (v) => flow.edit((_) => status.status = v),
      required: true,
    ),
    if (status.status == 'other')
      text(
        '$path.explanation',
        t.intake_parentStatus_explain,
        status.explanation,
        (v) => flow.edit((_) => status.explanation = v),
        required: true,
      ),
  ];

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
