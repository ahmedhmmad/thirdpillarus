import 'kit.dart' show BothLanguages;
import 'questions_data.dart';

export 'kit.dart' show BothLanguages;

/// The questions of a registration beyond the fixed ones (name, date of birth, religion, wealth): the phone's copy of
/// `packages/shared/src/forms/intake-questions.ts`. The list itself is generated (`questions_data.dart`), the rules are here.

/// Answers by question id: text (dates as `YYYY-MM-DD`), or several choices.
typedef Answers = Map<String, Object>;

/// What a question depends on: answers, and facts about the family or the person.
typedef Facts = Map<String, Object?>;

/// The document field for papers without a question or a type of their own.
const otherDocuments = 'other_documents';

/// The fact is [among] these, and [not] one of those (also when it is not known).
class IntakeCondition {
  const IntakeCondition(this.fact, {this.among, this.not});
  final String fact;
  final List<String>? among;
  final List<String>? not;

  bool holds(Facts facts) {
    final v = facts[fact];
    bool isIn(List<String> list) =>
        v is List ? v.any(list.contains) : list.contains(v);
    return (among == null || isIn(among!)) && (not == null || !isIn(not!));
  }
}

class IntakeQuestion {
  const IntakeQuestion({
    required this.id,
    required this.scope,
    required this.block,
    required this.type,
    required this.label,
    this.help,
    this.choices,
    this.field,
    this.neverHad = false,
    this.show = const [],
    this.need,
  });

  final String id;

  /// `family`, `person`, `medical` or `aid`: whose question it is.
  final String scope;

  /// The group it is asked in.
  final String block;

  /// `text`, `phone`, `count`, `amount`, `date`, `choice`, `multi` or `file`.
  final String type;
  final BothLanguages label;
  final BothLanguages? help;

  /// The name of its choices in [intakeChoices].
  final String? choices;

  /// Of a file: which document type it is (`fields` of the kit's types).
  final String? field;

  /// Of a file: "never had one" is a reason too.
  final bool neverHad;
  final List<IntakeCondition> show;

  /// Null: never required. Empty: required whenever it is shown.
  final List<IntakeCondition>? need;

  bool get isFile => type == 'file';

  bool isAsked(Facts facts) => show.every((c) => c.holds(facts));
  bool isNeeded(Facts facts) =>
      need != null && isAsked(facts) && need!.every((c) => c.holds(facts));
}

/// The questions of a scope (and block) that apply now, in order.
List<IntakeQuestion> askedNow(String scope, Facts facts, [String? block]) => [
  for (final q in intakeQuestions)
    if (q.scope == scope &&
        (block == null || q.block == block) &&
        q.isAsked(facts))
      q,
];

IntakeQuestion? questionOf(String id) =>
    intakeQuestions.where((q) => q.id == id).firstOrNull;
