import '../../api/errors.dart';
import '../../intake/flow.dart';
import '../../intake/form.dart';
import '../../intake/questions.dart';
import '../../intake/questions_data.dart';
import '../../l10n/app_localizations.dart';
import '../../sync/queue_entry.dart';
import '../../widgets/latin_digits.dart';

/// The words of the answers and problems of a registration. What is stored is on the left, as the shared schema has it.
typedef Choices = List<(String, String)>;

Choices familyTypes(AppLocalizations t) => [
  ('two_parents', t.intake_familyType_two_parents),
  ('single_mother', t.intake_familyType_single_mother),
  ('single_father', t.intake_familyType_single_father),
  ('kin', t.intake_familyType_kin),
  ('nonkin', t.intake_familyType_nonkin),
  ('no_children', t.intake_familyType_no_children),
  ('elderly', t.intake_familyType_elderly),
];

String relationWord(AppLocalizations t, String relation) => switch (relation) {
  'wife' => t.intake_relation_wife,
  'co_wife' => t.intake_relation_co_wife,
  'father' => t.intake_relation_father,
  'mother' => t.intake_relation_mother,
  'brother' => t.intake_relation_brother,
  'sister' => t.intake_relation_sister,
  'father_in_law' => t.intake_relation_father_in_law,
  'mother_in_law' => t.intake_relation_mother_in_law,
  'other_male_relative' => t.intake_relation_other_male_relative,
  'other_female_relative' => t.intake_relation_other_female_relative,
  'son_in_law' => t.intake_relation_son_in_law,
  'daughter_in_law' => t.intake_relation_daughter_in_law,
  'son' => t.intake_relation_son,
  'daughter' => t.intake_relation_daughter,
  'stepchild' => t.intake_relation_stepchild,
  'grandchild' => t.intake_relation_grandchild,
  'niece_nephew' => t.intake_relation_niece_nephew,
  'sibling' => t.intake_relation_sibling,
  'cousin' => t.intake_relation_cousin,
  'other_child_relative' => t.intake_relation_other_child_relative,
  'not_related' => t.intake_relation_not_related,
  _ => '',
};

Choices genders(AppLocalizations t) => [
  ('female', t.intake_gender_female),
  ('male', t.intake_gender_male),
];

Choices maritalStatuses(AppLocalizations t) => [
  ('single', t.intake_marital_single),
  ('married', t.intake_marital_married),
  ('divorced', t.intake_marital_divorced),
  ('widowed', t.intake_marital_widowed),
];

Choices yesNo(AppLocalizations t) => [
  ('yes', t.intake_tri_yes),
  ('no', t.intake_tri_no),
];

Choices yesNoUnsure(AppLocalizations t) => [
  ...yesNo(t),
  ('unsure', t.intake_tri_unsure),
];

/// The choices of a question of the list.
Choices choicesOf(IntakeQuestion q, String languageCode) => [
  for (final MapEntry(:key, :value)
      in (intakeChoices[q.choices] ?? const {}).entries)
    (key, value.of(languageCode)),
];

Choices schoolings(AppLocalizations t) => [
  ('in_school', t.intake_schooling_in_school),
  ('not_in_school', t.intake_schooling_not_in_school),
  ('too_young', t.intake_schooling_too_young),
  ('university', t.intake_schooling_university),
];

Choices housings(AppLocalizations t) => [
  ('renting', t.intake_housing_renting),
  ('sharing', t.intake_housing_sharing),
  ('homeless', t.intake_housing_homeless),
  ('hospital', t.intake_housing_hospital),
  ('owned', t.intake_housing_owned),
  ('damaged', t.intake_housing_damaged),
  ('displaced', t.intake_housing_displaced),
  ('other', t.intake_housing_other),
];

Choices parentStatuses(AppLocalizations t) => [
  ('deceased', t.intake_parentStatus_deceased),
  ('missing', t.intake_parentStatus_missing),
  ('detention', t.intake_parentStatus_detention),
  ('separated_here', t.intake_parentStatus_separated_here),
  ('separated_elsewhere', t.intake_parentStatus_separated_elsewhere),
  ('divorced', t.intake_parentStatus_divorced),
  ('unable', t.intake_parentStatus_unable),
  ('remarried', t.intake_parentStatus_remarried),
  ('abandoned', t.intake_parentStatus_abandoned),
  ('unknown', t.intake_parentStatus_unknown),
  ('other', t.intake_parentStatus_other),
];

Choices careLengths(AppLocalizations t) => [
  ('temporary', t.intake_caretaker_temporary),
  ('long_term', t.intake_caretaker_longTerm),
];

Choices urgencies(AppLocalizations t) => [
  ('routine', t.intake_medical_urgencies_routine),
  ('urgent', t.intake_medical_urgencies_urgent),
  ('critical', t.intake_medical_urgencies_critical),
];

Choices missingReasons(AppLocalizations t) => [
  ('lost', t.intake_docs_reasons_lost),
  ('elsewhere', t.intake_docs_reasons_elsewhere),
  ('being_issued', t.intake_docs_reasons_being_issued),
  ('never_had', t.intake_docs_reasons_never_had),
  ('other', t.intake_docs_reasons_other),
];

Choices wakalahScopes(AppLocalizations t) => [
  ('orphan', t.intake_wakalah_scope_orphan),
  ('rent', t.intake_wakalah_scope_rent),
  ('school', t.intake_wakalah_scope_school),
  ('other', t.intake_wakalah_scope_other),
];

Choices consentMethods(AppLocalizations t) => [
  ('signature', t.intake_wakalah_methods_signature),
  ('thumbprint', t.intake_wakalah_methods_thumbprint),
  ('verbal_witness', t.intake_wakalah_methods_verbal_witness),
];

String wealthWord(AppLocalizations t, String field) => switch (field) {
  'monthlyIncome' => t.intake_wealth_monthlyIncome,
  'cash' => t.intake_wealth_cash,
  'gold' => t.intake_wealth_gold,
  'silver' => t.intake_wealth_silver,
  'otherAssets' => t.intake_wealth_otherAssets,
  'owedToThem' => t.intake_wealth_owedToThem,
  _ => t.intake_wealth_debts,
};

/// The word for [id] among [choices], or empty.
String wordOf(Choices choices, String id) =>
    choices.where((c) => c.$1 == id).firstOrNull?.$2 ?? '';

String namePartWord(AppLocalizations t, String part) => switch (part) {
  'first' => t.intake_person_part_first,
  'father' => t.intake_person_part_father,
  _ => t.intake_person_part_family,
};

/// The text of a problem (`intake.err.<code>`).
String problemText(AppLocalizations t, String key) =>
    switch (key.split('.').last) {
      'adultsCount' => t.intake_err_adultsCount,
      'aidList' => t.intake_err_aidList,
      'amount' => t.intake_err_amount,
      'childNotYounger' => t.intake_err_childNotYounger,
      'childRequired' => t.intake_err_childRequired,
      'childrenCount' => t.intake_err_childrenCount,
      'count' => t.intake_err_count,
      'date' => t.intake_err_date,
      'dateFuture' => t.intake_err_dateFuture,
      'elderlyAlone' => t.intake_err_elderlyAlone,
      'evacuatedOnFuture' => t.intake_err_evacuatedOnFuture,
      'cashRequired' => t.intake_err_cashRequired,
      'evacuatedOnRequired' => t.intake_err_evacuatedOnRequired,
      'evacuatedRequired' => t.intake_err_evacuatedRequired,
      'explain' => t.intake_err_explain,
      'fatherHead' => t.intake_err_fatherHead,
      'idRange' => t.intake_err_idRange,
      'incomeRequired' => t.intake_err_incomeRequired,
      'medicalWho' => t.intake_err_medicalWho,
      'motherHead' => t.intake_err_motherHead,
      'idRequired' => t.intake_err_idRequired,
      'nameAr' => t.intake_err_nameAr,
      'nameEn' => t.intake_err_nameEn,
      'needWife' => t.intake_err_needWife,
      'noChildren' => t.intake_err_noChildren,
      'oneHead' => t.intake_err_oneHead,
      'otherProject' => t.intake_err_otherProject,
      'parentStatus' => t.intake_err_parentStatus,
      'phone' => t.intake_err_phone,
      'privacyAck' => t.intake_err_privacyAck,
      'required' => t.intake_err_required,
      'scopes' => t.intake_err_scopes,
      'twoParentHead' => t.intake_err_twoParentHead,
      'validUntilPast' => t.intake_err_validUntilPast,
      'wakalahAck' => t.intake_err_wakalahAck,
      'witnesses' => t.intake_err_witnesses,
      _ => t.intake_err_invalid,
    };

/// The words beside the answer at [path] of the payload, or null when a problem there is about the family as a whole. [flow] has the
/// country's own words for the fixed questions.
String? fieldName(AppLocalizations t, IntakeFlow flow, List<Object> path) {
  final lang = t.localeName.startsWith('ar') ? 'ar' : 'en';
  String own(String question, String usual) =>
      flow.wordsOf(question, lang) ?? usual;
  String? listed(Object id) => questionOf('$id')?.label.of(lang);
  return switch (path) {
    ['familyType'] => own('familyType', t.intake_s_familyType),
    ['housing'] => own('housing', t.intake_address_housing),
    ['address', 'governorate'] => own(
      'governorate',
      t.intake_address_governorate,
    ),
    ['address', 'area'] => own('area', t.intake_address_area),
    ['caseWorkerNotes'] => t.intake_notes_label,
    ['answers', 'family', final id] ||
    ['answers', 'people', _, final id] ||
    ['answers', 'aid', _, final id] ||
    ['medical', 'persons', _, 'answers', final id] ||
    ['documents', _, final id] => listed(id),
    ['answers', 'aid'] => listed('aidReceived'),
    ['medical', 'persons'] => listed('medicalNeed'),
    ['medical', 'persons', _, final field] => switch (field) {
      'condition' => own('medical.condition', t.intake_medical_condition),
      'urgency' => own('medical.urgency', t.intake_medical_urgency),
      'evacuated' => own('medical.evacuated', t.intake_medical_evacuated),
      'evacuatedOn' => own('medical.evacuatedOn', t.intake_medical_evacuatedOn),
      _ => null,
    },
    ['fatherSayyid'] => t.intake_father_sayyid,
    ['fatherDetails', ..., 'explanation'] ||
    ['caretaker', ..., 'explanation'] ||
    ['children', ..., 'explanation'] => t.intake_parentStatus_explain,
    ['fatherDetails', ...] => t.intake_father_status,
    ['caretaker', final field, ...] => switch (field) {
      'relationship' => t.intake_caretaker_relationship,
      'careSince' => t.intake_caretaker_careSince,
      'expectedLength' => t.intake_caretaker_expectedLength,
      'description' => t.intake_caretaker_description,
      'fatherStatus' => t.intake_caretaker_fatherStatus,
      'motherStatus' => t.intake_caretaker_motherStatus,
      _ => null,
    },
    ['children', _, 'parentKey'] => t.field_intake_parentOf,
    ['children', _, 'father', 'sayyid'] => t.field_intake_ownFatherSayyid,
    ['children', _, 'father', ...] => t.field_intake_ownFatherStatus,
    ['units', _, 'members', _, 'schooling'] || ['children', _, 'schooling'] =>
      own('member.schooling', t.intake_child_schooling),
    ['units', _, 'members', _, final field, ...final rest] => switch (field) {
      'nameArParts' || 'nameEnParts' => [
        field == 'nameArParts'
            ? t.intake_person_nameAr
            : t.intake_person_nameEn,
        if (rest.isNotEmpty) namePartWord(t, '${rest.first}'),
      ].join(' · '),
      'relationToHead' => own('member.role', t.intake_person_relation),
      'dob' => own('member.dob', t.intake_person_dob),
      'gender' => own('member.gender', t.intake_person_gender),
      'idNumber' => own('member.idNumber', t.intake_person_idNumber),
      'phone' => own('phone', t.intake_person_phone),
      'maritalStatus' => own('member.maritalStatus', t.intake_person_marital),
      'muslim' => own('member.muslim', t.intake_person_muslim),
      'sayyid' => own('member.sayyid', t.intake_person_sayyid),
      'hasWealth' => own('member.hasWealth', t.intake_wealth_ask),
      'wealth' => own('wealth.${rest.first}', wealthWord(t, '${rest.first}')),
      _ => null,
    },
    _ => null,
  };
}

/// The heading of a group of questions.
String stepTitle(
  AppLocalizations t,
  IntakeStep step, [
  String familyType = '',
]) => switch (step) {
  IntakeStep.familyType => t.intake_s_familyType,
  IntakeStep.adults => t.intake_s_adults,
  IntakeStep.address => t.intake_s_address,
  IntakeStep.children =>
    familyType == 'kin' || familyType == 'nonkin'
        ? t.intake_s_childrenCare
        : t.intake_s_children,
  IntakeStep.medical => t.intake_s_medical,
  IntakeStep.aid => t.field_intake_aidTitle,
  IntakeStep.documents => t.field_intake_documents,
  IntakeStep.notes => t.intake_s_notes,
  IntakeStep.consent => t.intake_s_consent,
  IntakeStep.finish => t.field_intake_check,
};

/// What a person on the form is called: the name in the language of the app if there is one, or their place on the form.
String personName(AppLocalizations t, IntakeForm form, IntakePerson p) {
  final (ar, en) = (p.nameAr.trim(), p.nameEn.trim());
  final name = t.localeName.startsWith('ar')
      ? (ar.isEmpty ? en : ar)
      : (en.isEmpty ? ar : en);
  return name.isEmpty ? personPlace(t, form, p) : name;
}

/// [personName] for the middle of a sentence.
String nameInText(AppLocalizations t, IntakeForm form, IntakePerson p) =>
    isolatedName(personName(t, form, p));

String personPlace(AppLocalizations t, IntakeForm form, IntakePerson p) {
  final child = form.children.indexWhere((c) => c.key == p.key);
  if (child >= 0) return t.intake_child_n(child + 1);
  final adult = form.adults.indexWhere((a) => a.key == p.key);
  return adult == 0 ? t.field_intake_applicant : t.intake_adult_n(adult + 1);
}

/// Why the server refused a registration, in the language of the app. The code itself is shown only when this app does not
/// know it: a manager needs it then.
String intakeRefusalText(AppLocalizations t, QueueEntry entry) {
  final code = entry.error ?? 'rejected';
  return switch (code) {
    // Its general text names the place in the data, which says nothing to the person.
    'sync_item_invalid' => t.field_intake_unreadable,
    'item_unreadable' => t.field_queue_itemUnreadable,
    _ =>
      knownErrorText(
            t,
            ApiError(code: code, status: 0, params: entry.params),
          ) ??
          t.field_queue_reasonUnknown(code),
  };
}
