import type { DocMissingReason } from '../schemas/families';

/**
 * The questions of a family registration beyond the fixed columns (name, date of birth, religion, wealth), as one list. The staff form,
 * the public application, the phone app and the server all read it, so a question is shown, required and checked by the same rule
 * everywhere. The phone's copy is generated from here (`pnpm field:arb`).
 *
 * `show` and `need` are lists of conditions that must all hold. A question that is not shown is never required, and its answer is not sent.
 */
export type IntakeScope = 'family' | 'person' | 'medical' | 'aid';
export type IntakeBlock =
  | 'home' | 'address' | 'housing' | 'children' | 'care' | 'father'
  | 'adult' | 'child' | 'orphan' | 'married' | 'documents' | 'medical' | 'aid';
export type AnswerType = 'text' | 'phone' | 'count' | 'amount' | 'date' | 'choice' | 'multi' | 'file';
/** `is`: the fact is one of these. `not`: it is none of them (also when it is not known). */
export interface IntakeCondition { fact: string; is?: readonly string[]; not?: readonly string[] }
export interface Bilingual { en: string; ar: string }
export interface IntakeQuestion {
  id: string;
  scope: IntakeScope;
  block: IntakeBlock;
  type: AnswerType;
  label: Bilingual;
  help?: Bilingual;
  /** Name of the list of choices, in INTAKE_CHOICES. */
  choices?: string;
  /** Files only: the field of `upload_field_defaults` that says which document type it is. */
  field?: string;
  /** Files only: "the child has never had one" is offered as a reason. */
  neverHad?: true;
  show?: readonly IntakeCondition[];
  /** Absent: optional. An empty list: required whenever it is shown. */
  need?: readonly IntakeCondition[];
}

const pick = (list: Record<string, [en: string, ar: string]>): Record<string, Bilingual> =>
  Object.fromEntries(Object.entries(list).map(([k, [en, ar]]) => [k, { en, ar }]));

const MAJORS: Array<[string, string, string]> = [
  ['medicine', 'Medicine', 'الطب البشري'], ['dentistry', 'Dentistry', 'طب الأسنان'], ['pharmacy', 'Pharmacy', 'الصيدلة'], ['nursing', 'Nursing', 'التمريض'],
  ['medical_lab', 'Medical laboratory sciences', 'العلوم المخبرية الطبية'], ['physiotherapy', 'Physiotherapy', 'العلاج الطبيعي'],
  ['civil_eng', 'Civil engineering', 'الهندسة المدنية'], ['electrical_eng', 'Electrical engineering', 'الهندسة الكهربائية'],
  ['mechanical_eng', 'Mechanical engineering', 'الهندسة الميكانيكية'], ['software_eng', 'Computer / software engineering', 'هندسة الحاسوب / البرمجيات'],
  ['architecture', 'Architecture', 'العمارة'], ['computer_science', 'Computer science / IT', 'علوم الحاسوب / تكنولوجيا المعلومات'],
  ['business', 'Business administration', 'إدارة الأعمال'], ['accounting', 'Accounting', 'المحاسبة'], ['economics', 'Economics / finance', 'الاقتصاد / المالية'],
  ['law', 'Law', 'القانون'], ['islamic_studies', 'Islamic studies / Sharia', 'الدراسات الإسلامية / الشريعة'],
  ['arabic', 'Arabic language and literature', 'اللغة العربية وآدابها'], ['english', 'English language / translation', 'اللغة الإنجليزية / الترجمة'],
  ['education', 'Education / teaching', 'التربية / التعليم'], ['psychology', 'Psychology', 'علم النفس'], ['social_work', 'Social work', 'الخدمة الاجتماعية'],
  ['media', 'Media / journalism', 'الإعلام / الصحافة'], ['political_science', 'Political science', 'العلوم السياسية'], ['agriculture', 'Agriculture', 'الزراعة'],
  ['arts', 'Fine arts / design', 'الفنون الجميلة / التصميم'], ['other', 'Other', 'أخرى'],
];
const AR_GRADES = ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس', 'السابع', 'الثامن', 'التاسع', 'العاشر', 'الحادي عشر', 'الثاني عشر'];

export const INTAKE_CHOICES: Record<string, Record<string, Bilingual>> = {
  yesNo: pick({ yes: ['Yes', 'نعم'], no: ['No', 'لا'] }),
  yesNoUnsure: pick({ yes: ['Yes', 'نعم'], no: ['No', 'لا'], unsure: ['Not sure', 'غير متأكد'] }),
  damage: pick({ minor: ['Minor – livable', 'طفيف – صالح للسكن'], major: ['Major – partly livable', 'كبير – صالح جزئياً'], severe: ['Severe – not livable', 'شديد – غير صالح للسكن'] }),
  shelter: pick({ tent: ['Tent', 'خيمة'], collective: ['School or collective centre', 'مدرسة أو مركز إيواء جماعي'], host_family: ['Host family', 'أسرة مضيفة'], other: ['Other', 'أخرى'] }),
  originalHome: pick({ destroyed: ['Destroyed', 'مدمّر'], damaged: ['Damaged', 'متضرر'], unreachable: ['Cannot be reached', 'لا يمكن الوصول إليه'] }),
  sharesWith: pick({ relatives: ['Relatives', 'أقارب'], other_families: ['Other families (not relatives)', 'أسر أخرى (ليسوا أقارب)'], both: ['Both', 'كلاهما'] }),
  stay: pick({ yes: ['Yes', 'نعم'], months: ['A few more months', 'بضعة أشهر أخرى'], asked_to_leave: ['Asked to leave', 'طُلب منهم المغادرة'] }),
  grade: pick({
    kg1: ['Kindergarten (KG1)', 'الروضة (KG1)'], kg2: ['Kindergarten (KG2)', 'الروضة (KG2)'],
    ...Object.fromEntries(AR_GRADES.map((g, i) => [`g${i + 1}`, [`Grade ${i + 1}`, `الصف ${g}`] as [string, string]])),
    vocational: ['Vocational training', 'تدريب مهني'],
  }),
  uniYear: pick({
    y1: ['1st year', 'السنة الأولى'], y2: ['2nd year', 'السنة الثانية'], y3: ['3rd year', 'السنة الثالثة'], y4: ['4th year', 'السنة الرابعة'],
    y5: ['5th year or later', 'السنة الخامسة أو ما بعدها'], postgraduate: ['Postgraduate (Master’s / PhD)', 'دراسات عليا (ماجستير / دكتوراه)'],
  }),
  major: pick(Object.fromEntries(MAJORS.map(([k, en, ar]) => [k, [en, ar] as [string, string]]))),
  caresFor: pick({ mother: ['Mother', 'الأم'], grandmother: ['Grandmother', 'الجدة'], uncle_aunt: ['Uncle or aunt', 'العم أو الخال أو العمة أو الخالة'], other_relative: ['Other relative', 'قريب آخر'] }),
  completion: pick({ now: ['Now, on this form', 'الآن، في هذا النموذج'], later: ['Later: staff follow up with them', 'لاحقاً: يتابع الموظفون معهم'] }),
  deathPlace: pick({ gaza: ['Gaza', 'غزة'], egypt: ['Egypt', 'مصر'], other: ['Other', 'أخرى'] }),
  deathCause: pick({ illness: ['Illness', 'مرض'], conflict: ['Conflict', 'الحرب / النزاع'], accident: ['Accident', 'حادث'], other: ['Other', 'أخرى'] }),
  arrangement: pick({ informal: ['Informal family agreement', 'اتفاق عائلي غير رسمي'], court: ['Formal (court guardianship)', 'رسمي (وصاية من المحكمة)'] }),
  condition: pick({
    cancer: ['Cancer', 'السرطان'], amputee: ['Amputee (below the knee)', 'مبتور الطرف (أسفل الركبة)'], chronic: ['Chronic illness', 'مرض مزمن'], disability: ['Disability', 'إعاقة'],
    injury: ['Injury (including war injury)', 'إصابة (بما فيها إصابات الحرب)'], pregnancy: ['Pregnancy', 'حمل'], mental_health: ['Mental health', 'الصحة النفسية'],
    malnutrition: ['Malnutrition', 'سوء تغذية'], other: ['Other', 'أخرى'],
  }),
  treatment: pick({ yes: ['Yes', 'نعم'], no: ['No', 'لا'], interrupted: ['Treatment interrupted', 'العلاج متوقف'] }),
  mobility: pick({
    none: ['No special needs', 'لا احتياجات خاصة'], wheelchair: ['Needs wheelchair or crutches', 'يحتاج كرسياً متحركاً أو عكازات'],
    equipment: ['Needs other medical equipment', 'يحتاج أجهزة طبية أخرى'], bedridden: ['Bedridden', 'طريح الفراش'],
  }),
  aidType: pick({
    cash: ['Cash', 'نقدية'], food: ['Food parcels or vouchers', 'طرود أو قسائم غذائية'], rent: ['Rent or housing', 'إيجار أو سكن'], medical: ['Medical', 'طبية'],
    education: ['Education', 'تعليمية'], orphan: ['Orphan sponsorship', 'كفالة يتيم'], family: ['Family sponsorship', 'كفالة أسرة'], other: ['Other', 'أخرى'],
  }),
  frequency: pick({ monthly: ['Monthly', 'شهرياً'], one_time: ['One time', 'مرة واحدة'], occasionally: ['Occasionally', 'أحياناً'] }),
};

const is = (fact: string, ...v: string[]): IntakeCondition => ({ fact, is: v });
const not = (fact: string, ...v: string[]): IntakeCondition => ({ fact, not: v });
const ALWAYS: readonly IntakeCondition[] = [];
type Rest = Omit<IntakeQuestion, 'id' | 'scope' | 'block' | 'type' | 'label'>;
const q = (scope: IntakeScope, block: IntakeBlock) => (id: string, type: AnswerType, en: string, ar: string, rest: Rest = {}): IntakeQuestion => ({ id, scope, block, type, label: { en, ar }, ...rest });

const home = q('family', 'home');
const address = q('family', 'address');
const housing = q('family', 'housing');
const children = q('family', 'children');
const care = q('family', 'care');
const adult = q('person', 'adult');
const child = q('person', 'child');
const orphan = q('person', 'orphan');
const married = q('person', 'married');
const docs = q('person', 'documents');
const medical = q('medical', 'medical');
const aid = q('aid', 'aid');

/** The country asks who came from Gaza (the setting askGazaArrival; Egypt unless it was changed). */
const GAZA_ARRIVAL = is('gazaArrival', 'yes');
/** A tent, the street or a hospital has no building to name (as in the mockup). */
const HAS_BUILDING = [not('housing', 'displaced', 'homeless', 'hospital')];
const IN_CARE = is('familyType', 'kin', 'nonkin');
const DECEASED = is('fatherStatus', 'deceased');
/** A son or daughter who starts a family unit of their own (the rule of splitFamilyUnits). */
const OWN_FAMILY = is('ownFamily', 'yes');

/** Asked about the father of the children (single mother), and about another child's own father. Same questions, two places. */
const father = (scope: 'family' | 'person', asked: IntakeCondition): IntakeQuestion[] => {
  const f = q(scope, 'father');
  const at = (...more: IntakeCondition[]) => ({ show: [asked, ...more], need: ALWAYS });
  const p = scope === 'family' ? 'father' : 'ownFather';
  return [
    f(`${p}Name`, 'text', 'Father’s full name', 'اسم الأب الكامل', at()),
    f(`${p}DeathDate`, 'date', 'Date of death', 'تاريخ الوفاة', at(DECEASED)),
    f(`${p}DeathPlace`, 'choice', 'Place of death', 'مكان الوفاة', { choices: 'deathPlace', ...at(DECEASED) }),
    f(`${p}DeathPlaceOther`, 'text', 'Specify place of death', 'حدّد مكان الوفاة', at(DECEASED, is(`${p}DeathPlace`, 'other'))),
    f(`${p}DeathCause`, 'choice', 'Cause of death', 'سبب الوفاة', { choices: 'deathCause', ...at(DECEASED) }),
    f(`${p}DetainedSince`, 'date', 'In detention since', 'معتقل منذ', at(is('fatherStatus', 'detention'))),
    f(`${p}MissingSince`, 'date', 'Missing since', 'مفقود منذ', at(is('fatherStatus', 'missing'))),
    f(`${p}SeparatedSince`, 'date', 'Separated since', 'منفصل منذ', at(is('fatherStatus', 'separated_here', 'separated_elsewhere'))),
    f(`${p}DeathCertificate`, 'file', 'Father’s death certificate', 'شهادة وفاة الأب', { field: 'death_certificate', ...at(DECEASED) }),
  ];
};

export const INTAKE_QUESTIONS: readonly IntakeQuestion[] = [
  // 1. the home
  home('adultsInHome', 'count', 'How many adults live in this home, including the main applicant?', 'كم عدد البالغين الذين يعيشون في هذا المنزل، بمن فيهم مقدّم الطلب؟', { need: ALWAYS }),
  home('otherFamilies', 'count', 'How many other families live in this home? (0 if none)', 'كم عدد الأسر الأخرى التي تعيش في هذا المنزل؟ (0 إن لم يوجد)', { need: ALWAYS }),

  // 3. address and housing
  address('buildingName', 'text', 'Building or street name', 'اسم المبنى أو الشارع', { need: HAS_BUILDING }),
  address('buildingNumber', 'text', 'Building number', 'رقم المبنى', { need: HAS_BUILDING }),
  address('floor', 'text', 'Floor', 'الطابق'),
  address('apartment', 'text', 'Apartment / unit number', 'رقم الشقة / الوحدة', { need: HAS_BUILDING }),

  housing('rent', 'amount', 'Monthly rent (local currency)', 'الإيجار الشهري (بالعملة المحلية)', { show: [is('housing', 'renting')], need: ALWAYS }),
  housing('rentingSince', 'date', 'Living there since', 'يقيمون هناك منذ', { show: [is('housing', 'renting')], need: ALWAYS }),
  housing('lease', 'file', 'Lease agreement', 'عقد الإيجار', { field: 'lease', show: [is('housing', 'renting')] }),
  housing('damageLevel', 'choice', 'Damage level', 'درجة الضرر', { choices: 'damage', show: [is('housing', 'damaged')] }),
  housing('repairCost', 'amount', 'Estimated repair cost (local currency)', 'التكلفة التقديرية للإصلاح (بالعملة المحلية)', { show: [is('housing', 'damaged')] }),
  housing('damagePhotos', 'file', 'Photos of the damage', 'صور الأضرار', { field: 'other_documents', show: [is('housing', 'damaged')] }),
  housing('shelterType', 'choice', 'Type of shelter', 'نوع مكان الإيواء', { choices: 'shelter', show: [is('housing', 'displaced')], need: ALWAYS }),
  housing('displacedSince', 'date', 'Displaced since', 'نازحون منذ', { show: [is('housing', 'displaced')], need: ALWAYS }),
  housing('shelterRoom', 'text', 'Tent or shelter room number', 'رقم الخيمة أو الغرفة في مركز الإيواء', { show: [is('housing', 'displaced')] }),
  housing('originalHome', 'choice', 'Original home', 'المنزل الأصلي', { choices: 'originalHome', show: [is('housing', 'displaced')] }),
  housing('wouldRent', 'choice', 'Would they move to rented housing if rent were paid?', 'هل ينتقلون إلى سكن مستأجر إذا دُفع الإيجار؟', { choices: 'yesNoUnsure', show: [is('housing', 'displaced')] }),
  housing('sharingWith', 'choice', 'Who do you share with?', 'مع مَن تتشاركون السكن؟', { choices: 'sharesWith', show: [is('housing', 'sharing')], need: ALWAYS }),
  housing('contribution', 'amount', 'Monthly contribution to the host (0 if none)', 'المساهمة الشهرية للمضيف (0 إن لم توجد)', { show: [is('housing', 'sharing')], need: ALWAYS }),
  housing('canStay', 'choice', 'Can they stay long-term?', 'هل يمكنهم البقاء لفترة طويلة؟', { choices: 'stay', show: [is('housing', 'sharing')], need: ALWAYS }),
  housing('stayingWhere', 'text', 'Where are you staying now?', 'أين تقيمون الآن؟', { show: [is('housing', 'homeless')], need: ALWAYS }),
  housing('homelessSince', 'date', 'Since when', 'منذ متى', { show: [is('housing', 'homeless')], need: ALWAYS }),
  housing('hospitalName', 'text', 'Hospital or medical facility', 'المستشفى أو المنشأة الطبية', { show: [is('housing', 'hospital')] }),
  housing('hospitalSince', 'date', 'Since when', 'منذ متى', { show: [is('housing', 'hospital')] }),
  housing('afterDischarge', 'text', 'Where will the family live after discharge?', 'أين ستعيش الأسرة بعد الخروج؟', { show: [is('housing', 'hospital')] }),
  housing('housingDescription', 'text', 'Describe the living situation', 'صف الوضع السكني', { show: [is('housing', 'other')], need: ALWAYS }),

  // 4. children
  children('ownChildren', 'count', 'Your own children (0 if none)', 'أطفالك (0 إن لم يوجد)', { show: [is('hasChildren', 'yes')], need: ALWAYS }),
  children('otherChildren', 'count', 'Other children living with you (0 if none)', 'أطفال آخرون يعيشون معك (0 إن لم يوجد)', {
    show: [is('hasChildren', 'yes')], need: ALWAYS,
    help: { en: 'Stepchildren, grandchildren, nieces and nephews, or other relatives’ children', ar: 'أبناء الزوج/الزوجة أو الأحفاد أو أبناء الإخوة والأخوات أو أطفال أقارب آخرين' },
  }),
  ...father('family', is('familyType', 'single_mother')),
  care('careArrangement', 'choice', 'Care arrangement', 'نوع ترتيب الرعاية', { choices: 'arrangement', show: [is('familyType', 'kin')] }),
  care('contactRelative', 'text', 'Relative we can contact – name', 'قريب يمكننا التواصل معه – الاسم', { show: [is('familyType', 'nonkin')] }),
  care('contactRelativePhone', 'phone', 'Relative we can contact – phone', 'قريب يمكننا التواصل معه – الهاتف', { show: [is('familyType', 'nonkin')] }),
  care('guardianship', 'file', 'Guardianship document or written agreement', 'وثيقة الولاية أو اتفاق مكتوب', { field: 'guardianship', show: [IN_CARE], need: ALWAYS }),

  // 2. each person
  adult('cameFromGaza', 'choice', 'Did this person come from Gaza?', 'هل قدِم هذا الشخص من غزة؟', { choices: 'yesNo', show: [GAZA_ARRIVAL], need: ALWAYS }),
  adult('arrivalDate', 'date', 'Date of arrival in Egypt from Gaza', 'تاريخ الوصول إلى مصر من غزة', { show: [GAZA_ARRIVAL, is('role', 'applicant', 'adult'), is('cameFromGaza', 'yes')], need: ALWAYS }),
  adult('working', 'choice', 'Are you working?', 'هل تعمل؟', { choices: 'yesNo', show: [is('role', 'applicant', 'adult')] }),

  child('grade', 'choice', 'Grade / year', 'الصف / السنة الدراسية', { choices: 'grade', show: [is('role', 'child'), is('schooling', 'in_school')], need: ALWAYS }),
  child('uniYear', 'choice', 'University year', 'السنة الجامعية', { choices: 'uniYear', show: [is('role', 'child'), is('schooling', 'university')], need: ALWAYS }),
  child('major', 'choice', 'Major / field of study', 'التخصص / مجال الدراسة', { choices: 'major', show: [is('role', 'child'), is('schooling', 'university')], need: ALWAYS }),
  child('majorOther', 'text', 'Other major (please specify)', 'تخصص آخر (يرجى التحديد)', { show: [is('role', 'child'), is('schooling', 'university'), is('major', 'other')], need: ALWAYS }),
  ...father('person', is('ownFather', 'ask')),
  orphan('caresForChild', 'choice', 'Who cares for the child day to day?', 'مَن يرعى الطفل يومياً؟', { choices: 'caresFor', show: [is('orphan', 'yes')] }),
  orphan('sponsorMessage', 'text', 'Anything the child would like sponsors to know (optional)', 'ما يحب الطفل أن يعرفه الكفلاء (اختياري)', { show: [is('orphan', 'yes')] }),

  married('childrenHere', 'choice', 'Do they have children living with them?', 'هل يعيش معهم أطفالهم؟', { choices: 'yesNo', show: [is('everMarried', 'yes')], need: ALWAYS }),
  married('livesHere', 'choice', 'Do they live in this home?', 'هل يعيشون في هذا المنزل؟', { choices: 'yesNo', show: [OWN_FAMILY], need: ALWAYS }),
  married('spouseHere', 'choice', 'Does the husband or wife live here?', 'هل يعيش الزوج أو الزوجة هنا؟', { choices: 'yesNo', show: [OWN_FAMILY, is('maritalStatus', 'married'), is('livesHere', 'yes')], need: ALWAYS }),
  married('completion', 'choice', 'How should their family form be completed?', 'كيف سيُستكمل نموذج أسرتهم؟', { choices: 'completion', show: [OWN_FAMILY], need: ALWAYS }),
  married('followUpNote', 'text', 'Note for staff (optional)', 'ملاحظة للموظفين (اختياري)', { show: [OWN_FAMILY] }),

  // documents of each person
  docs('photo', 'file', 'Portrait photo for the digital ID and printed card', 'صورة شخصية للهوية الرقمية والبطاقة المطبوعة', { field: 'portrait_photo', need: ALWAYS }),
  docs('birthCertificate', 'file', 'Birth certificate (scan or photo)', 'شهادة الميلاد (مسح أو صورة)', { field: 'birth_certificate', show: [is('role', 'child')], need: ALWAYS }),
  docs('idDocument', 'file', 'National ID or passport (scan or photo)', 'الهوية الوطنية أو جواز السفر (مسح أو صورة)', { field: 'id_document', neverHad: true, show: [not('noIdNumber', 'yes')], need: ALWAYS }),
  docs('visaDocument', 'file', 'Visa or entry document to Egypt (scan or photo)', 'التأشيرة أو وثيقة الدخول إلى مصر (مسح أو صورة)', { field: 'visa', show: [GAZA_ARRIVAL, is('cameFromGaza', 'yes')], need: ALWAYS }),
  docs('otherDocuments', 'file', 'Other document (referral letter, UNRWA card)', 'وثيقة أخرى (رسالة إحالة، بطاقة الأونروا)', { field: 'other_documents', show: [is('role', 'applicant', 'adult')] }),

  // 5. medical. `conditions` to `medicalRecords` are asked for each person who needs support, and kept with the medical records only.
  q('family', 'medical')('medicalNeed', 'choice', 'Does anyone in the family have a medical condition or need medical support?', 'هل يعاني أحد أفراد الأسرة من حالة طبية أو يحتاج إلى دعم طبي؟', { choices: 'yesNo', need: ALWAYS }),
  medical('conditions', 'multi', 'Type of condition (choose all that apply)', 'نوع الحالة (اختر كل ما ينطبق)', { choices: 'condition', need: ALWAYS }),
  medical('treatment', 'choice', 'Currently receiving treatment?', 'هل يتلقى العلاج حالياً؟', { choices: 'treatment', need: ALWAYS }),
  medical('doctor', 'text', 'Doctor, clinic or hospital', 'الطبيب أو العيادة أو المستشفى'),
  medical('medication', 'text', 'Medication or treatment needed', 'الدواء أو العلاج المطلوب'),
  medical('monthlyCost', 'amount', 'Estimated monthly cost (local currency)', 'التكلفة الشهرية التقديرية (بالعملة المحلية)'),
  medical('mobility', 'choice', 'Mobility / equipment', 'الحركة / الأجهزة المساعدة', { choices: 'mobility' }),

  // 6. aid from other charities
  q('family', 'aid')('aidReceived', 'choice', 'Have you received aid from other charities or organizations (besides Third Pillar Charity) in the last 12 months?', 'هل تلقّيتم مساعدات من جمعيات أو جهات خيرية أخرى (غير مؤسسة ثيرد بيلر) خلال الأشهر الـ12 الماضية؟', { choices: 'yesNo', need: ALWAYS }),
  aid('organisation', 'text', 'Charity or organization name', 'اسم الجمعية أو الجهة', { need: ALWAYS }),
  aid('aidType', 'choice', 'Type of aid', 'نوع المساعدة', { choices: 'aidType', need: ALWAYS }),
  aid('frequency', 'choice', 'How often', 'كم مرة', { choices: 'frequency', need: ALWAYS }),
  aid('amount', 'amount', 'Amount or value each time, or the total received', 'المبلغ أو القيمة في كل مرة، أو إجمالي المبلغ المستلَم', { need: ALWAYS }),
  aid('receivedOn', 'date', 'Last received', 'آخر مرة استُلمت', { need: ALWAYS }),
  aid('stillReceiving', 'choice', 'Still receiving it?', 'هل ما زلتم تتلقّونها؟', { choices: 'yesNo', show: [not('frequency', 'one_time')] }),
];

export const INTAKE_QUESTION: ReadonlyMap<string, IntakeQuestion> = new Map(INTAKE_QUESTIONS.map((x) => [x.id, x]));

/** An answer as sent and stored: text (dates as YYYY-MM-DD, amounts as plain decimals), or several choices. */
export type IntakeAnswer = string | string[];
export type IntakeAnswers = Record<string, IntakeAnswer>;
export type IntakeFacts = Record<string, IntakeAnswer | undefined>;
/** Whether a required document is with the family now, or why not. */
export interface DocumentAnswer { personKey: string; question: string; state: 'file' | 'missing'; reason?: DocMissingReason | undefined }

export const holds = (conditions: readonly IntakeCondition[], facts: IntakeFacts): boolean =>
  conditions.every((c) => {
    const v = facts[c.fact];
    const among = (list: readonly string[]) => (Array.isArray(v) ? v.some((x) => list.includes(x)) : v !== undefined && list.includes(v));
    return (!c.is || among(c.is)) && (!c.not || !among(c.not));
  });
export const isAsked = (x: IntakeQuestion, facts: IntakeFacts): boolean => holds(x.show ?? [], facts);
export const isNeeded = (x: IntakeQuestion, facts: IntakeFacts): boolean => x.need !== undefined && isAsked(x, facts) && holds(x.need, facts);

/** The questions of a scope (and block) that apply now, in order. */
export const askedNow = (scope: IntakeScope, facts: IntakeFacts, block?: IntakeBlock): IntakeQuestion[] =>
  INTAKE_QUESTIONS.filter((x) => x.scope === scope && (block === undefined || x.block === block) && isAsked(x, facts));

export const choiceLabel = (questionId: string, value: string, lang: 'en' | 'ar'): string => {
  const list = INTAKE_CHOICES[INTAKE_QUESTION.get(questionId)?.choices ?? ''];
  return list && Object.prototype.hasOwnProperty.call(list, value) ? list[value]![lang] : value;
};
