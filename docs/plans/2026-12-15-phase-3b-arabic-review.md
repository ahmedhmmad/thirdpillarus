# Phase 3b: Arabic strings for native review

Generated 2026-12-15 from the diff of `packages/shared/src/i18n/ar.json` between the Phase 3a merge base (6bc8c4b) and the Phase 3b branch. 795 strings added or changed. English is the source text. Drafted by the implementation team, not reviewed by a native speaker: please correct wording in `ar.json` and keep the `{params}` as they are. Beneficiary wording is meant to be neutral (names, "the family", "the person").

## assistance.dist

| Key | English | Arabic |
|---|---|---|
| `assistance.dist.help` | Aid handed over at a distribution is recorded on that distribution. Choose the distribution this family is waiting on; its program, type, amount and date are set by the distribution. | تُسجَّل المساعدة المسلَّمة في توزيع على ذلك التوزيع. اختر التوزيع الذي تنتظره الأسرة؛ فبرنامجه ونوعه ومبلغه وتاريخه يحددها التوزيع. |
| `assistance.dist.identity` | I checked that the person collecting matches the record (photo and ID). | تحققتُ من أن الشخص المستلم يطابق السجل (الصورة والهوية). |
| `assistance.dist.identityRequired` | Confirm that you checked who is collecting before saving. | أكّد أنك تحققت من هوية المستلم قبل الحفظ. |
| `assistance.dist.legend` | Distribution (the family is on its list) | التوزيع (الأسرة على قائمته) |
| `assistance.dist.locked` | Set by the distribution | يحددها التوزيع |
| `assistance.dist.none` | No distribution is waiting on this family today. A distribution takes collections from its date until its late-collection date. Add the family on the distribution page first, or ask a Country Manager if it should be there. | لا يوجد توزيع تنتظره هذه الأسرة اليوم. يقبل التوزيع الاستلام من تاريخه حتى تاريخ الاستلام المتأخر. أضف الأسرة أولاً من صفحة التوزيع، أو اسأل مدير الدولة إن كان ينبغي أن تكون فيه. |
| `assistance.dist.personNote` | A per-person distribution is offered only for the person the aid is for, chosen above. | يظهر التوزيع الخاص بكل شخص فقط للشخص الذي تُصرف له المساعدة، المختار أعلاه. |
| `assistance.dist.program` | Program | البرنامج |
| `assistance.dist.title` | From a distribution | من توزيع |
| `assistance.dist.waiting` | on the list, not yet collected | على القائمة ولم تستلم بعد |

## assistance.mode

| Key | English | Arabic |
|---|---|---|
| `assistance.mode.distribution` | From a distribution | من توزيع |

## beneficiaries.collectedTwice

| Key | English | Arabic |
|---|---|---|
| `beneficiaries.collectedTwice` | Collected twice | استلمت مرتين |

## common.forbiddenAction

| Key | English | Arabic |
|---|---|---|
| `common.forbiddenAction` | You do not have permission to do this. Ask a Country Manager or System Admin for access. | ليست لديك صلاحية لهذا الإجراء. اطلب الصلاحية من مدير الدولة أو مدير النظام. |

## common.invalidRequest

| Key | English | Arabic |
|---|---|---|
| `common.invalidRequest` | The server did not accept these details, so nothing was changed. Check the fields and try again. | لم يقبل الخادم هذه البيانات فلم يتغير شيء. راجع الحقول وحاول مرة أخرى. |

## common.networkError

| Key | English | Arabic |
|---|---|---|
| `common.networkError` | Could not reach the server. Check the connection and try again; nothing was changed. | تعذر الوصول إلى الخادم. تحقق من الاتصال وحاول مرة أخرى؛ لم يتغير شيء. |

## common.serverProblem

| Key | English | Arabic |
|---|---|---|
| `common.serverProblem` | The change could not be saved because of a problem on our side. Try again; if it keeps happening, tell your administrator. | تعذر حفظ التغيير بسبب مشكلة من جانبنا. حاول مرة أخرى، وإن استمرت المشكلة فأبلغ المسؤول. |

## common.signedOut

| Key | English | Arabic |
|---|---|---|
| `common.signedOut` | You were signed out, so nothing was changed. Sign in again, then repeat the step. | انتهت جلسة دخولك فلم يتغير شيء. سجل الدخول من جديد ثم أعد الخطوة. |

## distributions.denyReasons

| Key | English | Arabic |
|---|---|---|
| `distributions.denyReasons.not_enrolled` | Not enrolled in this program | غير مسجّل في هذا البرنامج |
| `distributions.denyReasons.not_zakat_eligible` | Not zakat-eligible (zakat-funded) | غير مستحق للزكاة (تمويل زكاة) |
| `distributions.denyReasons.other` | Other (see note) | أخرى (انظر الملاحظة) |
| `distributions.denyReasons.outside_area` | Lives outside the distribution area | يسكن خارج منطقة التوزيع |
| `distributions.denyReasons.photo_mismatch` | ID photo does not match the person | صورة الهوية لا تطابق الشخص |
| `distributions.denyReasons.similar_aid_this_month` | Already received similar aid this month | استلم مساعدة مماثلة هذا الشهر |

## distributions.detail

| Key | English | Arabic |
|---|---|---|
| `distributions.detail.add.added` | {count, plural, one {{count} added} other {{count} added}} | {count, plural, zero {لم تتم إضافة أحد} one {تمت إضافة واحد} two {تمت إضافة اثنين} few {تمت إضافة {count}} many {تمت إضافة {count}} other {تمت إضافة {count}}} |
| `distributions.detail.add.back` | Back to results | العودة إلى النتائج |
| `distributions.detail.add.choose` | Choose | اختيار |
| `distributions.detail.add.done` | Done | تم |
| `distributions.detail.add.help` | Search a family by name or reference, then Add. Each family is checked on its own and any that cannot be added are listed with the reason. | ابحث عن أسرة بالاسم أو الرقم ثم اضغط إضافة. تُفحص كل أسرة على حدة وتُعرض أسباب من لم تُضَف. |
| `distributions.detail.add.helpPerson` | This distribution gives aid per person. Search the family, choose it, then add the person. | هذا التوزيع بمساعدة لكل شخص. ابحث عن الأسرة واخترها ثم أضف الشخص. |
| `distributions.detail.add.members` | People in the family of {name} | أفراد أسرة {name} |
| `distributions.detail.add.title` | Add beneficiaries | إضافة مستفيدين |
| `distributions.detail.back` | ← All distributions | ← كل التوزيعات |
| `distributions.detail.cards` | Issue and print family cards | إصدار بطاقات العائلات وطباعتها |
| `distributions.detail.close.alert` | Alert: this distribution was closed without a signed distribution list. Attach the signed sheet as soon as possible. It stays flagged until it is attached. | تنبيه: أُغلق هذا التوزيع دون قائمة توزيع موقّعة. أرفق الكشف الموقّع في أقرب وقت. يبقى مُعلَّماً حتى يُرفق. |
| `distributions.detail.close.blockedRate` | {count, plural, one {1 collection is} other {{count} collections are}} waiting for an exchange rate, so the distribution cannot close. Ask Finance to enter the rate, then close again. | {count, plural, zero {لا توجد عمليات استلام} one {عملية استلام واحدة تنتظر} two {عمليتا استلام تنتظران} few {{count} عمليات استلام تنتظر} many {{count} عملية استلام تنتظر} other {{count} عملية استلام تنتظر}} سعر صرف، لذلك لا يمكن إغلاق التوزيع. اطلب من المالية إدخال السعر ثم أغلق مرة أخرى. |
| `distributions.detail.close.close` | Close distribution | إغلاق التوزيع |
| `distributions.detail.close.closed` | Closed | مغلق |
| `distributions.detail.close.closedNoSheet` | Distribution closed · Signed sheet still missing | أُغلق التوزيع · الكشف الموقّع ما زال مفقوداً |
| `distributions.detail.close.closedWithSheet` | Distribution closed · Signed sheet attached | أُغلق التوزيع · أُرفق الكشف الموقّع |
| `distributions.detail.close.confirmNo` | Keep open | إبقاؤه مفتوحاً |
| `distributions.detail.close.confirmText` | No signed sheet is attached. Close the distribution anyway? It stays flagged until a signed sheet is attached. | لم يُرفق كشف موقّع. هل تغلق التوزيع رغم ذلك؟ يبقى مُعلَّماً بتنبيه حتى يُرفق الكشف. |
| `distributions.detail.close.confirmTitle` | Close without a signed sheet | الإغلاق دون كشف موقّع |
| `distributions.detail.close.confirmYes` | Close without a sheet | إغلاق دون كشف |
| `distributions.detail.close.noSheet` | Signed sheet not attached yet. You can still close the distribution. | لم يُرفق الكشف الموقّع بعد. يمكنك مع ذلك إغلاق التوزيع. |
| `distributions.detail.close.notScheduled` | This distribution is not scheduled yet, so it cannot be closed. Edit it and set the status to Scheduled first. | هذا التوزيع غير مجدول بعد فلا يمكن إغلاقه. عدّله واجعل حالته «مجدول» أولاً. |
| `distributions.detail.close.reopen` | Reopen | إعادة فتح |
| `distributions.detail.close.reopenConfirm` | Reopen distribution | إعادة فتح التوزيع |
| `distributions.detail.close.reopenDate` | New last collection date (if needed) | تاريخ جديد لآخر استلام (عند الحاجة) |
| `distributions.detail.close.reopenHelp` | Reopening lets staff record collections again and recomputes the partner allocation at the next close. A reason is required. If the last collection date has passed, choose a new one. | تتيح إعادة الفتح للموظفين تسجيل الاستلام من جديد، ويُعاد حساب توزيع الشركاء عند الإغلاق التالي. السبب مطلوب. إذا انقضى تاريخ آخر استلام فاختر تاريخاً جديداً. |
| `distributions.detail.close.reopenReason` | Reason for reopening (at least 10 characters) | سبب إعادة الفتح (10 أحرف على الأقل) |
| `distributions.detail.close.sheetAttached` | Signed sheet attached. | تم إرفاق الكشف الموقّع. |
| `distributions.detail.edit` | Edit details | تعديل التفاصيل |
| `distributions.detail.eyebrow.cancelled` | Cancelled | ملغى |
| `distributions.detail.eyebrow.closed` | Closed | مغلق |
| `distributions.detail.eyebrow.live` | Live now | جارٍ الآن |
| `distributions.detail.eyebrow.pending` | Pending | قيد الإعداد |
| `distributions.detail.eyebrow.scheduled` | Scheduled | مجدول |
| `distributions.detail.funding.add` | ＋ Add a partner from this program… | ＋ إضافة شريك من هذا البرنامج… |
| `distributions.detail.funding.addLabel` | Add partner | إضافة شريك |
| `distributions.detail.funding.budget` | Budget ({currency}) | الميزانية ({currency}) |
| `distributions.detail.funding.budgetFor` | Budget for {name} | ميزانية {name} |
| `distributions.detail.funding.coveredClosed` | Covered | المغطّى |
| `distributions.detail.funding.coveredSoFar` | Covered so far | المغطّى حتى الآن |
| `distributions.detail.funding.families` | {count, plural, one {{n} family} other {{n} families}} | {count, plural, zero {{n} أسرة} one {أسرة واحدة} two {أسرتان} few {{n} أسر} many {{n} أسرة} other {{n} أسرة}} |
| `distributions.detail.funding.fund` | Fund | الصندوق |
| `distributions.detail.funding.fundFor` | Fund for {name} | صندوق {name} |
| `distributions.detail.funding.funder` | Funder | الممول |
| `distributions.detail.funding.intro` | Each partner’s budget pays for whole families, in the order families collect. Zakat budgets only cover zakat-eligible families. Third Pillar covers whatever is left. | تغطي ميزانية كل شريك أسراً كاملة بحسب ترتيب استلامها. ميزانيات الزكاة تغطي الأسر المستحقة للزكاة فقط. وتغطي الركيزة الثالثة ما تبقى. |
| `distributions.detail.funding.note` | Partners come from this program’s “Funded by” list. The allocation is fixed when the distribution is closed. | يأتي الشركاء من قائمة «الممولون» في البرنامج. يُثبَّت التوزيع على الشركاء عند إغلاق التوزيع. |
| `distributions.detail.funding.over` | Partner budgets add up to more than this distribution. Lower a budget, or the extra will show as unspent. | مجموع ميزانيات الشركاء أكبر من كلفة هذا التوزيع. خفّض إحدى الميزانيات وإلا ظهر الفائض كمبلغ غير مصروف. |
| `distributions.detail.funding.people` | {count, plural, one {{n} person} other {{n} people}} | {count, plural, zero {{n} شخص} one {شخص واحد} two {شخصان} few {{n} أشخاص} many {{n} شخصاً} other {{n} شخص}} |
| `distributions.detail.funding.planned` | Planned: {unit} × {each} = {total} | المخطط: {unit} × {each} = {total} |
| `distributions.detail.funding.remove` | Remove | إزالة |
| `distributions.detail.funding.sadaqah` | Sadaqah | صدقة |
| `distributions.detail.funding.save` | Save funding | حفظ التمويل |
| `distributions.detail.funding.saving` | Saving... | جارٍ الحفظ... |
| `distributions.detail.funding.soFar` | So far: {unit} × {each} = {total} | حتى الآن: {unit} × {each} = {total} |
| `distributions.detail.funding.title` | Partner funding | تمويل الشركاء |
| `distributions.detail.funding.tp` | Third Pillar Charity | جمعية الركيزة الثالثة |
| `distributions.detail.funding.tpRest` | Covers the rest (default) | تغطي الباقي (افتراضي) |
| `distributions.detail.funding.unitFamilies` | families | أسرة |
| `distributions.detail.funding.unitPeople` | people | شخصاً |
| `distributions.detail.funding.unspent` | Unspent | غير المصروف |
| `distributions.detail.funding.willCover` | Will cover (if all families collect) | سيغطي (إذا استلمت كل الأسر) |
| `distributions.detail.funding.zakat` | Zakat | زكاة |
| `distributions.detail.kpi.collected` | Collected | المستلمون |
| `distributions.detail.kpi.exceptions` | Exceptions | الاستثناءات |
| `distributions.detail.kpi.part.denied` | {n} denied | {n} مرفوض |
| `distributions.detail.kpi.part.duplicate` | {n} duplicate | {n} مكرر |
| `distributions.detail.kpi.part.notEligible` | {n} not eligible | {n} غير مستحق |
| `distributions.detail.kpi.part.notOnList` | {n} not on list | {n} خارج القائمة |
| `distributions.detail.kpi.perHousehold` | Per household | لكل أسرة |
| `distributions.detail.kpi.perPerson` | Per person | لكل شخص |
| `distributions.detail.kpi.value` | Value given | القيمة المسلّمة |
| `distributions.detail.kpi.valued` | valued {value} | بقيمة {value} |
| `distributions.detail.lock.cancelled` | Cancelled distributions cannot be edited | لا يمكن تعديل التوزيعات الملغاة |
| `distributions.detail.lock.closed` | Closed distributions cannot be edited | لا يمكن تعديل التوزيعات المغلقة |
| `distributions.detail.lock.editable` | Editable while {status} | قابل للتعديل أثناء حالة: {status} |
| `distributions.detail.lock.live` | Locked while the distribution is live | مقفل أثناء جريان التوزيع |
| `distributions.detail.recipients.add` | + Add beneficiaries | + إضافة مستفيدين |
| `distributions.detail.recipients.held` | This distribution pays from each family’s held zakat. Only assigned staff or a Country Manager can record collections. | يُدفع هذا التوزيع من الزكاة المحفوظة لكل أسرة. يسجّل الاستلام الموظفون المكلّفون أو مدير الدولة فقط. |
| `distributions.detail.recipients.intro` | No scanning needed. Tap what happened for each family; it is logged with your name and the time. | لا حاجة للمسح. اضغط ما حدث لكل أسرة؛ يُسجَّل باسمك وبالوقت. |
| `distributions.detail.recipients.noMatch` | No recipient matches. Clear the search or choose another tab. | لا يوجد مستفيد مطابق. امسح البحث أو اختر تبويباً آخر. |
| `distributions.detail.recipients.none` | Nobody is on this distribution yet. Use Add beneficiaries. | لا أحد في هذا التوزيع بعد. استخدم «إضافة مستفيدين». |
| `distributions.detail.recipients.search` | Search recipients | بحث في المستفيدين |
| `distributions.detail.recipients.searchPlaceholder` | Search name or ID | ابحث بالاسم أو الرقم |
| `distributions.detail.recipients.tab.all` | All | الكل |
| `distributions.detail.recipients.tab.collected` | Received | استلموا |
| `distributions.detail.recipients.tab.denied` | Aid denied | رُفضت المساعدة |
| `distributions.detail.recipients.tab.late` | Collected late | استلموا متأخرين |
| `distributions.detail.recipients.tab.waiting` | Still to collect | لم يستلموا بعد |
| `distributions.detail.recipients.tabs` | Show recipients | عرض المستفيدين |
| `distributions.detail.recipients.title` | Recipients · mark each family | المستفيدون · سجّل حالة كل أسرة |
| `distributions.detail.recipients.window` | Main day {date} · late collection open until {until} | يوم التوزيع {date} · الاستلام المتأخر مفتوح حتى {until} |
| `distributions.detail.recipients.windowDay` | Main day {date} | يوم التوزيع {date} |
| `distributions.detail.reversal.items` | {done} of {total} items requested | تم طلب {done} من {total} بنود |
| `distributions.detail.role.head` | head of household | رب الأسرة |
| `distributions.detail.role.other_adult` | other adult | بالغ آخر |
| `distributions.detail.role.parent` | parent | أحد الوالدين |
| `distributions.detail.role.sibling` | sibling | أخ أو أخت |
| `distributions.detail.role.spouse` | spouse | الزوج أو الزوجة |
| `distributions.detail.row.absent` | Not Present to Pick Up Aid | لم يحضر لاستلام المساعدة |
| `distributions.detail.row.absentLate` | Missed the main day. They can still collect until {until}. | فاته يوم التوزيع. ما زال بإمكانه الاستلام حتى {until}. |
| `distributions.detail.row.absentToday` | Not present so far. They can still collect until {until}. | لم يحضر حتى الآن. ما زال بإمكانه الاستلام حتى {until}. |
| `distributions.detail.row.cancel` | Cancel | إلغاء |
| `distributions.detail.row.checkPhoto` | Check the photo before marking. | تحقق من الصورة قبل التسجيل. |
| `distributions.detail.row.closedNote` | This distribution is closed. Ask a Country Manager to reopen it to change a mark. | هذا التوزيع مغلق. اطلب من مدير الدولة إعادة فتحه لتغيير أي علامة. |
| `distributions.detail.row.collectedBy` | collected by {name} | استلم: {name} |
| `distributions.detail.row.collectedByLabel` | Collected by | المستلِم |
| `distributions.detail.row.collectedLate` | Collected late | استلم متأخراً |
| `distributions.detail.row.confirmDeny` | Confirm denial | تأكيد الرفض |
| `distributions.detail.row.denied` | Reason: {reason} | السبب: {reason} |
| `distributions.detail.row.deny` | Aid Denied | رفض المساعدة |
| `distributions.detail.row.denyChoose` | Choose a reason | اختر سبباً |
| `distributions.detail.row.denyNote` | Note | ملاحظة |
| `distributions.detail.row.denyOtherNeedsNote` | Write a note that says what the reason is. | اكتب ملاحظة توضح السبب. |
| `distributions.detail.row.denyPlaceholder` | e.g. Not on this program, ID photo does not match | مثلاً: ليس ضمن هذا البرنامج، صورة الهوية لا تطابق |
| `distributions.detail.row.denyReason` | Reason for denial (required) | سبب الرفض (مطلوب) |
| `distributions.detail.row.guardianNote` | The guardian collects and signs for each person as their agent. The fund follows each person’s own zakat status, not the guardian’s. | يستلم الوصي ويوقّع عن كل شخص بصفته وكيلاً عنه. يتبع الصندوق حالة الزكاة لكل شخص بنفسه لا حالة الوصي. |
| `distributions.detail.row.late` | Collected late | استلم متأخراً |
| `distributions.detail.row.loggedAt` | Logged at {when} | سُجّل في {when} |
| `distributions.detail.row.markGroup` | Mark {name} | تسجيل حالة {name} |
| `distributions.detail.row.noCollector` | No adult is on this family’s record, so nobody can be marked as collecting. Ask a case worker to add who is in the family first. | لا يوجد بالغ في سجل هذه الأسرة فلا يمكن تسجيل مستلم. اطلب من موظف الحالات إضافة أفراد الأسرة أولاً. |
| `distributions.detail.row.notEligible` | Not eligible for this fund | غير مستحق لهذا الصندوق |
| `distributions.detail.row.onBehalf` | Collecting on behalf of {name} as their agent. Check this person’s photo. | يستلم نيابةً عن {name} بصفته وكيلاً عنه. تحقق من صورة هذا الشخص. |
| `distributions.detail.row.override` | added at the table | أُضيف عند الطاولة |
| `distributions.detail.row.received` | Received: {items} | استلم: {items} |
| `distributions.detail.row.receivedAll` | Received: {items} | استلم: {items} |
| `distributions.detail.row.requestReversal` | Request reversal | طلب عكس |
| `distributions.detail.row.reversalHelp` | Undoing a received mark is a reversal request with a reason. Nothing changes until the approvers decide it. | التراجع عن علامة الاستلام يتم بطلب عكس مع ذكر السبب. لا يتغير شيء حتى يقرر المعتمدون. |
| `distributions.detail.row.reversalNeedsRole` | To undo a received mark, someone who logs assistance, a Country Manager or Finance must request a reversal. | للتراجع عن علامة الاستلام، على من يسجّل المساعدات أو مدير الدولة أو المالية تقديم طلب عكس. |
| `distributions.detail.row.sadaqah` | Sadaqah | صدقة |
| `distributions.detail.row.size` | {count, plural, one {{n} person} other {{n} people}} | {count, plural, zero {{n} شخص} one {شخص واحد} two {شخصان} few {{n} أشخاص} many {{n} شخصاً} other {{n} شخص}} |
| `distributions.detail.row.station` | Station | المحطة |
| `distributions.detail.row.status.absent` | Not present | غير حاضر |
| `distributions.detail.row.status.collected` | Received | استلم |
| `distributions.detail.row.status.denied` | Aid denied | رُفضت المساعدة |
| `distributions.detail.row.status.waiting` | Waiting | بالانتظار |
| `distributions.detail.row.thePerson` | {name} (the aid is for this person) | {name} (المساعدة لهذا الشخص) |
| `distributions.detail.row.undo` | Undo | تراجع |
| `distributions.detail.scan` | Open scan screen | فتح شاشة المسح |
| `distributions.detail.sheets.attach` | Attach signed sheet(s) | إرفاق الكشف الموقّع |
| `distributions.detail.sheets.intro` | Print the sign sheet, have each family sign or thumbprint it on paper, then scan or photograph it and attach it here. Staff are alerted if it is missing when closing the distribution. | اطبع كشف التوقيع، ودع كل أسرة توقّع أو تبصم عليه ورقياً، ثم امسحه أو صوّره وأرفقه هنا. يُنبَّه الموظفون إذا كان مفقوداً عند إغلاق التوزيع. |
| `distributions.detail.sheets.meta` | Attached by {name} | أرفقه {name} |
| `distributions.detail.sheets.name` | Signed sheet {n} | الكشف الموقّع {n} |
| `distributions.detail.sheets.none` | No signed sheet attached yet | لم يُرفق كشف موقّع بعد |
| `distributions.detail.sheets.print` | Print distribution list | طباعة قائمة التوزيع |
| `distributions.detail.sheets.remove` | Remove | إزالة |
| `distributions.detail.sheets.title` | Signed distribution list | قائمة التوزيع الموقّعة |
| `distributions.detail.sheets.view` | View | عرض |
| `distributions.detail.stations.add` | Add station | إضافة محطة |
| `distributions.detail.stations.count` | {count, plural, one {{n} family} other {{n} families}} | {count, plural, zero {{n} أسرة} one {أسرة واحدة} two {أسرتان} few {{n} أسر} many {{n} أسرة} other {{n} أسرة}} |
| `distributions.detail.stations.intro` | Every distribution has a default station. Add more tables or rooms, then move a waiting family to one from its row. | لكل توزيع محطة افتراضية. أضف طاولات أو قاعات أخرى، ثم انقل أسرة منتظرة إلى إحداها من سطرها. |
| `distributions.detail.stations.nameLabel` | New station name | اسم المحطة الجديدة |
| `distributions.detail.stations.namePlaceholder` | For example, Table 2 | مثلاً: الطاولة 2 |
| `distributions.detail.stations.title` | Stations | المحطات |
| `distributions.detail.title` | Distribution | التوزيع |

## distributions.form

| Key | English | Arabic |
|---|---|---|
| `distributions.form.add` | Add | إضافة |
| `distributions.form.addElsewhere` | This distribution lists people, not households. Add them from the distribution page. | يضم هذا التوزيع أشخاصًا لا أسرًا. أضفهم من صفحة التوزيع. |
| `distributions.form.addFamilies` | Add families | إضافة أسر |
| `distributions.form.addHelp` | Search by name, ID or phone to find a family and add them. | ابحث بالاسم أو الرقم التعريفي أو الهاتف لتجد أسرة وتضيفها. |
| `distributions.form.addLocation` | ＋ Add a new location | ＋ إضافة موقع جديد |
| `distributions.form.afterBody` | Families served is counted from the listed families. Aid logged at the distribution (scan or manual) takes the program, type, amount and date from here. | يُحسب عدد الأسر المخدومة من الأسر المدرجة. المساعدة المسجّلة في التوزيع (بالمسح أو يدويًا) تأخذ البرنامج والنوع والمبلغ والتاريخ من هنا. |
| `distributions.form.afterTitle` | After it is created | بعد الإنشاء |
| `distributions.form.amount` | Amount | المبلغ |
| `distributions.form.amountFor` | Amount: {kind} | المبلغ: {kind} |
| `distributions.form.amountNote` | Enter the cash amount, or the value of the items, in {currency}. | أدخل المبلغ النقدي أو قيمة المواد بعملة {currency}. |
| `distributions.form.amountPerFamily` | Amount given per family (cash or value) | المبلغ المقدَّم لكل أسرة (نقدًا أو قيمة) |
| `distributions.form.amountPerPerson` | Amount given per person (cash or value) | المبلغ المقدَّم لكل شخص (نقدًا أو قيمة) |
| `distributions.form.arabic` | Arabic | العربية |
| `distributions.form.back` | Distributions | التوزيعات |
| `distributions.form.backToDistribution` | Back to distribution | العودة إلى التوزيع |
| `distributions.form.block.ineligibleFamilies` | Remove the families marked as not eligible, or change the fund source. {count, plural, one {# family is} other {# families are}} not allowed under this fund source. | أزل الأسر المعلَّمة بأنها غير مستحقة أو غيّر مصدر التمويل. {count, plural, zero {# أسرة غير مسموح بها} one {أسرة واحدة غير مسموح بها} two {أسرتان غير مسموح بهما} few {# أسر غير مسموح بها} many {# أسرة غير مسموح بها} other {# أسرة غير مسموح بها}} ضمن مصدر التمويل هذا. |
| `distributions.form.block.lateBeforeDate` | The late collection date cannot be before the distribution date. Choose a later date or clear it. | لا يمكن أن يسبق تاريخ الاستلام المتأخر تاريخ التوزيع. اختر تاريخًا لاحقًا أو امسحه. |
| `distributions.form.block.noAmount` | Enter the amount for {kind}: a number greater than zero. | أدخل مبلغ {kind}: رقمًا أكبر من صفر. |
| `distributions.form.block.noDate` | Choose a date. | اختر تاريخًا. |
| `distributions.form.block.noDisclaimer` | Fill in both the English and the Arabic disclaimer. | املأ نص إخلاء المسؤولية بالإنجليزية والعربية معًا. |
| `distributions.form.block.noFamilies` | Add at least one family before setting it to {status}, or keep it Pending and add families later. | أضف أسرة واحدة على الأقل قبل تحويله إلى «{status}»، أو أبقِه «قيد الإعداد» وأضف الأسر لاحقًا. |
| `distributions.form.block.noLocation` | Choose a location, or add a new one. | اختر موقعًا أو أضف موقعًا جديدًا. |
| `distributions.form.block.noOtherAid` | Say what is given under Other Aid. | اذكر ما يُقدَّم ضمن «مساعدة أخرى». |
| `distributions.form.block.noProgram` | Choose a program first. Every distribution must be linked to a program. | اختر برنامجًا أولًا. يجب ربط كل توزيع ببرنامج. |
| `distributions.form.block.noStaff` | Choose at least one assigned staff member: collections from held zakat can only be recorded by assigned staff or a Country Manager. | اختر موظفًا معيّنًا واحدًا على الأقل: لا يسجّل الاستلام من الزكاة المحفوظة إلا الموظفون المعيّنون أو مدير الدولة. |
| `distributions.form.block.noTitle` | Enter a distribution title. | أدخل عنوان التوزيع. |
| `distributions.form.change` | Change | تغيير |
| `distributions.form.chooseProgram` | Choose a program... | اختر برنامجًا... |
| `distributions.form.clear` | Clear | مسح |
| `distributions.form.clearNote` | Times and the late collection date can be changed but not cleared once saved. | يمكن تغيير الأوقات وتاريخ الاستلام المتأخر لكن لا يمكن مسحها بعد الحفظ. |
| `distributions.form.create` | Create distribution | إنشاء التوزيع |
| `distributions.form.createdButFamilies` | The distribution was created, but its families were not added. Press Create again to add them (nothing is duplicated), or open the distribution to add them later. | أُنشئ التوزيع لكن لم تُضَف أسره. اضغط «إنشاء» مجددًا لإضافتها (دون تكرار)، أو افتح التوزيع لإضافتها لاحقًا. |
| `distributions.form.currency` | Currency | العملة |
| `distributions.form.currencyLocal` | {code} (local) | {code} (محلية) |
| `distributions.form.date` | Date of distribution | تاريخ التوزيع |
| `distributions.form.defaultDisclaimerAr` | يرجى إحضار بطاقة الهوية الخاصة بك. المساعدة مخصّصة للأسرة المسجّلة فقط ولا يجوز نقلها لغيرها. | يرجى إحضار بطاقة الهوية الخاصة بك. المساعدة مخصّصة للأسرة المسجّلة فقط ولا يجوز نقلها لغيرها. |
| `distributions.form.defaultDisclaimerEn` | Please bring your Third Pillar ID card. Assistance is for the registered family only and cannot be transferred. | Please bring your Third Pillar ID card. Assistance is for the registered family only and cannot be transferred. |
| `distributions.form.editIntro` | This distribution is {status}. Change the details below, then save. | حالة هذا التوزيع: {status}. عدّل التفاصيل أدناه ثم احفظ. |
| `distributions.form.editTitle` | Edit distribution | تعديل التوزيع |
| `distributions.form.endTime` | End time | وقت الانتهاء |
| `distributions.form.english` | English | الإنجليزية |
| `distributions.form.eyebrow` | {country} · distribution entry | {country} · إدخال توزيع |
| `distributions.form.fixedNote` | The program, fund source and currency cannot change after the distribution is created. To use different ones, create a new distribution. | لا يمكن تغيير البرنامج ومصدر التمويل والعملة بعد إنشاء التوزيع. لاستخدام غيرها أنشئ توزيعًا جديدًا. |
| `distributions.form.fund` | Fund source | مصدر التمويل |
| `distributions.form.fundBadge.blocked` | Not zakat-eligible · choose “Zakat & Sadaqah” or “Sadaqah only” to add | غير مستحقة للزكاة · اختر «الزكاة والصدقة» أو «الصدقة فقط» لإضافتها |
| `distributions.form.fundBadge.sadaqah` | Not zakat-eligible · paid from Sadaqah | غير مستحقة للزكاة · يُصرف لها من الصدقة |
| `distributions.form.fundBadge.unconfirmed` | Zakat status not confirmed as eligible · choose “Zakat & Sadaqah” or “Sadaqah only” to add, or ask a reviewer to confirm it | لم يُؤكَّد استحقاق الزكاة · اختر «الزكاة والصدقة» أو «الصدقة فقط» لإضافتها، أو اطلب من المراجع تأكيده |
| `distributions.form.fundOption.sadaqah_only` | Sadaqah only (everyone) | الصدقة فقط (الجميع) |
| `distributions.form.fundOption.zakat_and_sadaqah` | Zakat & Sadaqah (everyone) | الزكاة والصدقة (الجميع) |
| `distributions.form.fundOption.zakat_only` | Zakat only (zakat-eligible families) | الزكاة فقط (الأسر المستحقة للزكاة) |
| `distributions.form.heldTrust` | Pay from each family's held zakat | الصرف من الزكاة المحفوظة لكل أسرة |
| `distributions.form.heldTrustHelp` | Each family needs a wakalah in force and enough held zakat; assigned staff record the collections. | تحتاج كل أسرة إلى وكالة سارية ورصيد زكاة محفوظ كافٍ، ويسجّل الاستلام الموظفون المعيّنون. |
| `distributions.form.inList` | In this distribution · {count} | في هذا التوزيع · {count} |
| `distributions.form.itemsFixed` | The kind of aid and the amounts are fixed once the distribution is scheduled or has families. To change them, create a new distribution. | نوع المساعدة والمبالغ ثابتة بعد جدولة التوزيع أو إضافة أسر إليه. لتغييرها أنشئ توزيعًا جديدًا. |
| `distributions.form.lateUntil` | Late collection allowed until (optional) | يُسمح بالاستلام المتأخر حتى (اختياري) |
| `distributions.form.location` | Location | الموقع |
| `distributions.form.locationHelp` | · shown to staff on the distribution page and the printed sheet | · يظهر للموظفين في صفحة التوزيع وفي الكشف المطبوع |
| `distributions.form.manageLocations` | Manage locations | إدارة المواقع |
| `distributions.form.messagePreview` | Message preview | معاينة الرسالة |
| `distributions.form.msgPreview` | {name} · {address}{directions} · Map: {map} | {name} · {address}{directions} · الخريطة: {map} |
| `distributions.form.msgPreviewNone` | Choose a location to see the message. | اختر موقعًا لترى الرسالة. |
| `distributions.form.newIntro` | Every distribution is linked to a program. Choose the program, the kind of aid, the amount and who is included. | كل توزيع مرتبط ببرنامج. اختر البرنامج ونوع المساعدة والمبلغ ومن يشمله التوزيع. |
| `distributions.form.newTitle` | New distribution | توزيع جديد |
| `distributions.form.noLocations` | No saved location matches. Search again, or add a new location. | لا يوجد موقع محفوظ مطابق. ابحث مجددًا أو أضف موقعًا جديدًا. |
| `distributions.form.noMatch` | No other families match. | لا توجد أسر أخرى مطابقة. |
| `distributions.form.noneIn` | No families added yet. | لم تُضَف أسر بعد. |
| `distributions.form.notAllowed` | Not allowed | غير مسموح |
| `distributions.form.notChosen` | Not chosen | لم يُختر |
| `distributions.form.openMap` | Open in Google Maps | فتح في خرائط جوجل |
| `distributions.form.otherAid` | What is given (Other Aid) | ما الذي يُقدَّم (مساعدة أخرى) |
| `distributions.form.program` | Program | البرنامج |
| `distributions.form.programRequired` | Program (required) | البرنامج (مطلوب) |
| `distributions.form.recipientStatus.absent` | Not present | غير حاضر |
| `distributions.form.recipientStatus.collected` | Collected | استلم |
| `distributions.form.recipientStatus.denied` | Denied | رُفض |
| `distributions.form.recipientStatus.removed` | Removed | أُزيل |
| `distributions.form.recipientStatus.waiting` | Waiting | بالانتظار |
| `distributions.form.refusedTitle` | These families were not added | لم تُضَف هذه الأسر |
| `distributions.form.remove` | Remove | إزالة |
| `distributions.form.results` | Search results | نتائج البحث |
| `distributions.form.s1` | 1. Program | 1. البرنامج |
| `distributions.form.s2` | 2. Details | 2. التفاصيل |
| `distributions.form.s3` | 3. Beneficiaries | 3. المستفيدون |
| `distributions.form.s4` | 4. Disclaimer text | 4. نص إخلاء المسؤولية |
| `distributions.form.s4Help` | Shown on the distribution page and the printed sheet. | يظهر في صفحة التوزيع وفي الكشف المطبوع. |
| `distributions.form.saveChanges` | Save changes | حفظ التغييرات |
| `distributions.form.saveLocation` | Save and use this location | حفظ واستخدام هذا الموقع |
| `distributions.form.searchFamilies` | Search households to add | بحث في الأسر للإضافة |
| `distributions.form.searchLocations` | Search saved locations | بحث في المواقع المحفوظة |
| `distributions.form.searchLocationsPlaceholder` | Search saved locations (name or area) | ابحث في المواقع المحفوظة (الاسم أو المنطقة) |
| `distributions.form.searchPlaceholder` | Search name, ID or phone | ابحث بالاسم أو الرقم أو الهاتف |
| `distributions.form.servedSplit` | ({zakat} Zakat · {sadaqah} Sadaqah) | ({zakat} زكاة · {sadaqah} صدقة) |
| `distributions.form.staff` | Assigned staff | الموظفون المعيّنون |
| `distributions.form.staffHelp` | Only the staff chosen here (and Country Managers) can record collections for a distribution paid from held zakat. Choose at least one. | الموظفون المختارون هنا ومديرو الدولة فقط يستطيعون تسجيل الاستلام في توزيع يُصرف من الزكاة المحفوظة. اختر موظفًا واحدًا على الأقل. |
| `distributions.form.startTime` | Start time | وقت البدء |
| `distributions.form.status` | Status | الحالة |
| `distributions.form.statusHelp` | New distributions start as Pending. Change to Scheduled when you are ready to record collections: collections are only accepted for Scheduled distributions. | تبدأ التوزيعات الجديدة «قيد الإعداد». غيّرها إلى «مجدول» عندما تكون جاهزًا لتسجيل الاستلام: لا يُقبل الاستلام إلا في التوزيعات المجدولة. |
| `distributions.form.sum.amount` | Amount per family | المبلغ لكل أسرة |
| `distributions.form.sum.fund` | Fund source | مصدر التمويل |
| `distributions.form.sum.late` | Late collection until | الاستلام المتأخر حتى |
| `distributions.form.sum.location` | Location | الموقع |
| `distributions.form.sum.program` | Program | البرنامج |
| `distributions.form.sum.servedFamilies` | Families served | الأسر المخدومة |
| `distributions.form.sum.servedPeople` | People served | الأشخاص المخدومون |
| `distributions.form.sum.status` | Status | الحالة |
| `distributions.form.sum.title` | Title | العنوان |
| `distributions.form.sum.total` | Total | الإجمالي |
| `distributions.form.sum.type` | Type | النوع |
| `distributions.form.summary` | Summary | الملخص |
| `distributions.form.titleHelp` | Shown to staff in lists. Suggested from the program and month; change it if you like. | يظهر للموظفين في القوائم. يُقترح من البرنامج والشهر؛ غيّره إن شئت. |
| `distributions.form.titleLabel` | Distribution title | عنوان التوزيع |
| `distributions.form.titlePlaceholder` | e.g. Winter food parcels – Nasr City, November 2026 | مثال: طرود غذائية شتوية – مدينة نصر، نوفمبر 2026 |
| `distributions.form.typeHelp` | · choose more than one only when giving two kinds of aid together (e.g. cash and blankets in winter) | · اختر أكثر من نوع فقط عند تقديم نوعين من المساعدة معًا (مثل النقد والبطانيات في الشتاء) |
| `distributions.form.typeLabel` | Type of distribution | نوع التوزيع |
| `distributions.form.typeNote` | On the day, staff will see: {kinds} · Aid Denied · Not Present | في يوم التوزيع سيرى الموظفون: {kinds} · رُفضت المساعدة · غير حاضر |
| `distributions.form.undoRemove` | Keep | إبقاء |
| `distributions.form.unit` | Aid is given per | تُقدَّم المساعدة لكل |
| `distributions.form.unitHelp` | Household: one payment per family, to the head of household. Person: one payment per person, such as an orphan stipend per child; people are added from the distribution page after it is created. This cannot be changed later. | أسرة: دفعة واحدة لكل أسرة، لربّ الأسرة. شخص: دفعة واحدة لكل شخص، مثل كفالة اليتيم لكل طفل؛ يُضاف الأشخاص من صفحة التوزيع بعد إنشائه. لا يمكن تغيير هذا لاحقًا. |
| `distributions.form.unitOption.household` | Household | أسرة |
| `distributions.form.unitOption.person` | Person (for example each child) | شخص (مثل كل طفل) |

## distributions.fundNote

| Key | English | Arabic |
|---|---|---|
| `distributions.fundNote.sadaqah_only.household` | Everyone can be added, all paid from Sadaqah. | يمكن إضافة الجميع، وكل الصرف من الصدقة. |
| `distributions.fundNote.sadaqah_only.person` | Everyone can be added, all paid from Sadaqah. | يمكن إضافة الجميع، وكل الصرف من الصدقة. |
| `distributions.fundNote.zakat_and_sadaqah.household` | Everyone can be added. Zakat-eligible families are paid from Zakat, others from Sadaqah. | يمكن إضافة الجميع. الأسر المستحقة للزكاة تُصرف لها من الزكاة وغيرها من الصدقة. |
| `distributions.fundNote.zakat_and_sadaqah.person` | Everyone can be added. Zakat-eligible people are paid from Zakat, others from Sadaqah. | يمكن إضافة الجميع. المستحقون للزكاة يُصرف لهم من الزكاة وغيرهم من الصدقة. |
| `distributions.fundNote.zakat_only.household` | Only zakat-eligible families can be added. | يمكن إضافة الأسر المستحقة للزكاة فقط. |
| `distributions.fundNote.zakat_only.person` | Only zakat-eligible people can be added. | يمكن إضافة المستحقين للزكاة فقط. |

## distributions.kinds

| Key | English | Arabic |
|---|---|---|
| `distributions.kinds.blankets` | Blankets | بطانيات |
| `distributions.kinds.cash` | Cash | نقد |
| `distributions.kinds.clothing_voucher` | Clothing Vouchers | قسائم ملابس |
| `distributions.kinds.food_parcel` | Food Parcels | طرود غذائية |
| `distributions.kinds.hygiene_kit` | Hygiene Kits | حقائب نظافة |
| `distributions.kinds.other_aid` | Other Aid | مساعدة أخرى |

## distributions.list

| Key | English | Arabic |
|---|---|---|
| `distributions.list.attach` | Attach signed sheet | إرفاق الكشف الموقّع |
| `distributions.list.attachedNow` | Attached by you · today | أرفقته أنت · اليوم |
| `distributions.list.attaching` | Attaching... | جارٍ الإرفاق... |
| `distributions.list.col.date` | Date | التاريخ |
| `distributions.list.col.distribution` | Distribution | التوزيع |
| `distributions.list.col.location` | Location | الموقع |
| `distributions.list.col.open` | Open | فتح |
| `distributions.list.col.progress` | Progress | التقدم |
| `distributions.list.col.signed` | Signed sheet | الكشف الموقّع |
| `distributions.list.col.status` | Status | الحالة |
| `distributions.list.complete` | Complete | مكتمل |
| `distributions.list.err.fileSize` | This file is larger than 10 MB, so the sheet was not attached. Scan it at a lower resolution and try again. | حجم الملف أكبر من 10 ميغابايت فلم يُرفق الكشف. امسحه بدقة أقل ثم أعد المحاولة. |
| `distributions.list.err.fileType` | This file type is not accepted, so the sheet was not attached. Use a PDF, JPEG, PNG or WebP file. | نوع الملف غير مقبول فلم يُرفق الكشف. استخدم ملف PDF أو JPEG أو PNG أو WebP. |
| `distributions.list.err.uploadFailed` | The file could not be uploaded, so the sheet was not attached. Check the connection and try again. | تعذّر رفع الملف فلم يُرفق الكشف. تحقق من الاتصال ثم أعد المحاولة. |
| `distributions.list.eyebrow` | {country} | {country} |
| `distributions.list.filter.all` | All | الكل |
| `distributions.list.filter.cancelled` | Cancelled | ملغى |
| `distributions.list.filter.closed` | Closed | مغلق |
| `distributions.list.filter.live` | Live | جارٍ الآن |
| `distributions.list.filter.pending` | Pending | قيد الإعداد |
| `distributions.list.filter.scheduled` | Scheduled | مجدول |
| `distributions.list.intro` | Click a distribution to open its details, mark families and print the list. | اضغط على توزيع لفتح تفاصيله وتسجيل الأسر وطباعة الكشف. |
| `distributions.list.locations` | Edit / Create Locations | تعديل / إنشاء المواقع |
| `distributions.list.missing` | Missing · distribution closed without a signed sheet | مفقود · أُغلق التوزيع دون كشف موقّع |
| `distributions.list.new` | New distribution | توزيع جديد |
| `distributions.list.noMatch` | No distribution matches. Clear the search or choose another status. | لا يوجد توزيع مطابق. امسح البحث أو اختر حالة أخرى. |
| `distributions.list.none` | There are no distributions yet. Use New distribution to create the first one. | لا توجد توزيعات بعد. استخدم «توزيع جديد» لإنشاء أول توزيع. |
| `distributions.list.noteLive` | Attach after families have signed | أرفقه بعد أن توقّع الأسر |
| `distributions.list.notePrint` | Print before the distribution day | اطبعه قبل يوم التوزيع |
| `distributions.list.open` | Open | فتح |
| `distributions.list.print` | Print sheet | طباعة الكشف |
| `distributions.list.progressHouseholds` | {collected} of {total, plural, one {# household} other {# households}} | {collected} من {total, plural, zero {# أسرة} one {أسرة واحدة} two {أسرتين} few {# أسر} many {# أسرة} other {# أسرة}} |
| `distributions.list.progressPeople` | {collected} of {total, plural, one {# person} other {# people}} | {collected} من {total, plural, zero {# شخص} one {شخص واحد} two {شخصين} few {# أشخاص} many {# شخصًا} other {# شخص}} |
| `distributions.list.searchLabel` | Search distributions | بحث في التوزيعات |
| `distributions.list.searchPlaceholder` | Search title, program or location | ابحث بالعنوان أو البرنامج أو الموقع |
| `distributions.list.sheetOnFile` | Signed sheet on file | الكشف الموقّع محفوظ |
| `distributions.list.status.cancelled` | Cancelled | ملغى |
| `distributions.list.status.closed` | Closed | مغلق |
| `distributions.list.status.live` | Live | جارٍ الآن |
| `distributions.list.status.pending` | Pending | قيد الإعداد |
| `distributions.list.status.scheduled` | Scheduled | مجدول |
| `distributions.list.statusLabel` | Status | الحالة |
| `distributions.list.title` | Distributions | التوزيعات |

## distributions.overrideReasons

| Key | English | Arabic |
|---|---|---|
| `distributions.overrideReasons.emergency_need` | Emergency need | حاجة طارئة |
| `distributions.overrideReasons.missed_when_built` | Eligible but missed when the list was built | مستحق لكن سقط عند إعداد القائمة |
| `distributions.overrideReasons.newly_displaced` | Newly displaced, verified on site | نازح حديثًا وتم التحقق في الموقع |
| `distributions.overrideReasons.other` | Other (see note) | أخرى (انظر الملاحظة) |
| `distributions.overrideReasons.supervisor_instruction` | Supervisor instruction | تعليمات المشرف |

## distributions.print

| Key | English | Arabic |
|---|---|---|
| `distributions.print.auditNote` | Opening this page records that the sheet was printed, because it lists phone numbers. Print it for the distribution only, and attach the signed copy to the distribution. | فتح هذه الصفحة يُسجَّل كطباعة للكشف لأنه يتضمن أرقام الجوال. اطبعه لهذا التوزيع فقط، وأرفق النسخة الموقّعة بالتوزيع. |
| `distributions.print.back` | Back to the distribution | العودة إلى التوزيع |
| `distributions.print.print` | Print / Save as PDF | طباعة / حفظ بصيغة PDF |
| `distributions.print.sheet.colBeneficiary` | Beneficiary name | اسم المستفيد |
| `distributions.print.sheet.colGuardian` | Guardian name | اسم ولي الأمر |
| `distributions.print.sheet.colN` | # | # |
| `distributions.print.sheet.colName` | Full name | الاسم الكامل |
| `distributions.print.sheet.colPhone` | Phone | رقم الجوال |
| `distributions.print.sheet.colRef` | Beneficiary no. | رقم المستفيد |
| `distributions.print.sheet.colSignature` | Signature | التوقيع |
| `distributions.print.sheet.count` | Number of beneficiaries | عدد المستفيدين |
| `distributions.print.sheet.countHouseholds` | {n} families | {n} أسرة |
| `distributions.print.sheet.countPeople` | {n} people | {n} مستفيد |
| `distributions.print.sheet.empty` | No families on this list yet. | لا توجد أسر في هذا الكشف بعد. |
| `distributions.print.sheet.eyebrow` | Distribution list · to sign on receipt | كشف توزيع · للتوقيع عند الاستلام |
| `distributions.print.sheet.footer` | Third Pillar · after signing, scan this sheet and attach it to the distribution in the system | Third Pillar · بعد التوقيع، يُمسح هذا الكشف ويُرفق بالتوزيع في النظام |
| `distributions.print.sheet.place` | Place | المكان |
| `distributions.print.sheet.printed` | Printed on {date} · {ref} | طُبع بتاريخ {date} · {ref} |
| `distributions.print.sheet.program` | Program | البرنامج |
| `distributions.print.sheet.staffName` | Responsible staff member | اسم الموظف المسؤول |
| `distributions.print.sheet.staffSign` | Staff signature | توقيع الموظف |
| `distributions.print.sheet.when` | Date and time | التاريخ والوقت |
| `distributions.print.title` | Distribution list | قائمة التوزيع |

## distributions.received

| Key | English | Arabic |
|---|---|---|
| `distributions.received.blankets` | Blankets Received | استلام بطانيات |
| `distributions.received.cash` | Cash Assistance Received | استلام مساعدة نقدية |
| `distributions.received.clothing_voucher` | Clothing Voucher Received | استلام قسيمة ملابس |
| `distributions.received.food_parcel` | Food Parcel Received | استلام طرد غذائي |
| `distributions.received.hygiene_kit` | Hygiene Kit Received | استلام حقيبة نظافة |
| `distributions.received.other_aid` | Other Aid Received | استلام مساعدة أخرى |

## errors

| Key | English | Arabic |
|---|---|---|
| `errors.already_closed` | This distribution is already closed. | هذا التوزيع مغلق بالفعل. |
| `errors.already_collected` | Already collected at {at} at {stationName}, recorded by {staffName}. Only a Country Manager can override a second collection. | تم الاستلام سابقًا في {at} عند {stationName}، وسجّله {staffName}. وحده مدير الدولة يستطيع تجاوز الاستلام الثاني. |
| `errors.already_decided` | This item was already decided at {previousAt}. Reload the page. | تم البتّ في هذا البند في {previousAt}. أعد تحميل الصفحة. |
| `errors.collection_id_reused` | This collection id was already used for a different recipient. Reload the page and try again. | سبق استخدام معرّف الاستلام هذا لمستفيد آخر. أعد تحميل الصفحة وحاول مرة أخرى. |
| `errors.collection_not_found` | This collection does not exist in this country. Reload the review list; it may belong to another country. | هذا الاستلام غير موجود في هذه الدولة. أعد تحميل قائمة المراجعة؛ فقد يعود إلى دولة أخرى. |
| `errors.collection_window_closed` | Collections for this distribution closed on {until}. Ask a Country Manager to reopen it if a collection is still needed. | أُغلق الاستلام لهذا التوزيع في {until}. اطلب من مدير الدولة إعادة فتحه إن كان الاستلام لا يزال مطلوبًا. |
| `errors.collector_not_in_household` | The person collecting must be a member of this recipient's household. Pick the household member who is here, or record who they are first. | يجب أن يكون المستلم فردًا من أسرة هذا المستفيد. اختر فردًا من الأسرة الحاضر أو سجّل بياناته أولًا. |
| `errors.country_mismatch` | The country in the address and the x-country-id header differ. Send the same country id in both. | البلد في العنوان يختلف عن البلد في ترويسة x-country-id. أرسل المعرّف نفسه في الاثنين. |
| `errors.country_not_allowed` | You do not have access to this country. Ask a Country Manager or System Admin of that country to give you a role there. | ليس لديك صلاحية الوصول إلى هذا البلد. اطلب من مدير البلد أو مسؤول النظام فيه منحك دورًا هناك. |
| `errors.country_required` | This request needs a country. Choose the country you are working in, then try again. | يحتاج هذا الطلب إلى تحديد البلد. اختر البلد الذي تعمل فيه ثم حاول مرة أخرى. |
| `errors.decision_needs_reopen` | Distribution {distributionRef} is closed, so this decision cannot move or reverse its aid, and nothing was recorded. Ask someone with the {needsPermission} permission to reopen the distribution, then decide again. Keeping the aid as recorded can be decided without reopening. | التوزيع {distributionRef} مغلق، فلا يمكن لهذا القرار نقل مساعدته أو عكسها ولم يُسجَّل شيء. اطلب من صاحب صلاحية {needsPermission} إعادة فتح التوزيع ثم قرّر من جديد. يمكن البتّ في إبقاء المساعدة كما سُجّلت دون إعادة الفتح. |
| `errors.deny_reason_required` | Choose the reason this person was denied. | اختر سبب رفض هذا الشخص. |
| `errors.distribution_cancelled` | This distribution was cancelled, so it cannot be changed. Create a new distribution instead. | أُلغي هذا التوزيع فلا يمكن تعديله. أنشئ توزيعًا جديدًا بدلًا منه. |
| `errors.distribution_closed` | This distribution is closed, so it cannot be changed. Ask someone with the {needsPermission} permission to reopen it. | هذا التوزيع مغلق فلا يمكن تعديله. اطلب من صاحب صلاحية {needsPermission} إعادة فتحه. |
| `errors.distribution_not_found` | This distribution does not exist in this country. Reload the list; it may belong to another country. | هذا التوزيع غير موجود في هذه الدولة. أعد تحميل القائمة؛ فقد يتبع دولة أخرى. |
| `errors.document_not_found` | This file does not exist or is not in your countries. Upload it again, then attach it. | هذا الملف غير موجود أو ليس ضمن دولك. ارفعه مرة أخرى ثم أرفقه. |
| `errors.document_not_signed_sheet` | This file is not a signed sheet. Upload it again as a signed sheet. | هذا الملف ليس كشفًا موقّعًا. ارفعه مرة أخرى كشفًا موقّعًا. |
| `errors.document_not_uploaded` | This file has not finished uploading. Finish the upload, then attach it. | لم يكتمل رفع هذا الملف. أكمل الرفع ثم أرفقه. |
| `errors.duplicate_already_reversed` | The aid of this second collection was already reversed, so it cannot be moved to sadaqah or reversed again, and nothing was recorded. Choose Keep as recorded to close the item. | سبق عكس مساعدة هذا الاستلام الثاني، فلا يمكن نقلها إلى الصدقة أو عكسها مرة أخرى ولم يُسجَّل شيء. اختر الإبقاء كما سُجّل لإغلاق البند. |
| `errors.family_token_not_found` | This household has no active family card to revoke. If the card was lost, issue a new one instead. | لا توجد بطاقة عائلة سارية لهذه الأسرة لإلغائها. إن فُقدت البطاقة فأصدر بطاقة جديدة. |
| `errors.held_duplicate_blocked` | A second collection cannot be recorded on a distribution paid from held zakat. Ask Finance to record the spend on the ledger page. | لا يمكن تسجيل استلام ثانٍ في توزيع يُصرف من الزكاة المحتجزة. اطلب من المالية تسجيل الصرف في صفحة دفتر الحسابات. |
| `errors.household_in_distribution` | The household {householdRef} is already in this distribution. Find them in the list instead. | الأسرة {householdRef} موجودة في هذا التوزيع بالفعل. ابحث عنها في القائمة. |
| `errors.household_inactive` | The household {householdRef} is not active, so it cannot have a card. Activate the record first. | الأسرة {householdRef} غير نشطة فلا يمكن إصدار بطاقة لها. فعّل السجل أولًا. |
| `errors.household_not_found` | A household in the request is not in this country. Check the reference codes, or ask a Country Manager if the family should be listed. | أسرة في الطلب ليست في هذه الدولة. تحقق من رموز المراجع، أو اسأل مدير الدولة إن كان يجب إدراج الأسرة. |
| `errors.identity_not_checked` | Confirm that the person matches the record (photo or ID) before recording the collection. | تأكد من أن الشخص يطابق السجل (الصورة أو الهوية) قبل تسجيل الاستلام. |
| `errors.insufficient_balance` | The zakat held for {names} is less than the item amount. Lower the amount, leave them out, or ask Finance to check the held balance. | الزكاة المحتجزة لـ {names} أقل من قيمة الصنف. خفّض القيمة أو استبعدهم أو اطلب من المالية مراجعة الرصيد المحتجز. |
| `errors.location_inactive` | The location {locationName} was deactivated, so it cannot be used for a new distribution. Choose another location, or ask a Country Manager to reactivate it. | تم تعطيل الموقع {locationName}، فلا يمكن استخدامه لتوزيع جديد. اختر موقعًا آخر أو اطلب من مدير الدولة إعادة تفعيله. |
| `errors.location_not_found` | This location does not exist in this country. Reload the list; it may belong to another country, or ask a Country Manager to check it. | هذا الموقع غير موجود في هذه الدولة. أعد تحميل القائمة؛ فقد يتبع دولة أخرى، أو اطلب من مدير الدولة التحقق منه. |
| `errors.map_url_invalid` | The map link must be an https link from Google Maps ({allowedHosts}). Open the place in Google Maps, use Share, copy the link, and paste it here. | يجب أن يكون رابط الخريطة رابط https من خرائط غوغل ({allowedHosts}). افتح المكان في خرائط غوغل، اختر مشاركة، انسخ الرابط والصقه هنا. |
| `errors.no_head_of_household` | The household {householdRef} has no living head of household on record, so the fund cannot be decided. A case worker needs to record who the head is first. | لا يوجد رب أسرة على قيد الحياة مسجّل للأسرة {householdRef}، فلا يمكن تحديد الصندوق. يجب أن يسجّل أحد موظفي الحالات من هو رب الأسرة أولًا. |
| `errors.no_wakalah_for_distribution` | These people have no wakalah in force on the distribution date, so held zakat cannot be paid: {names}. Record a wakalah first, or leave them out. | لا توجد وكالة سارية في تاريخ التوزيع لهؤلاء، فلا يمكن صرف الزكاة المحتجزة: {names}. سجّل وكالة أولًا أو استبعدهم. |
| `errors.not_a_duplicate` | This collection is not a second collection, so it has no duplicate decision. | هذا الاستلام ليس استلامًا ثانيًا فلا يوجد له قرار تكرار. |
| `errors.not_assigned` | Only staff assigned to the distribution {distributionRef}, or a Country Manager, can record collections for it. Ask a Country Manager to add you. | وحدهم الموظفون المكلّفون بالتوزيع {distributionRef} أو مدير الدولة يستطيعون تسجيل الاستلام. اطلب من مدير الدولة إضافتك. |
| `errors.not_closed` | This distribution is not closed, so there is nothing to reopen. | هذا التوزيع غير مغلق فلا يوجد ما يُعاد فتحه. |
| `errors.not_eligible_for_fund` | Not eligible for this fund: {names}. The fund rule is Zakat only. Choose a distribution with Zakat & Sadaqah, or leave them out. | غير مستحقين لهذا الصندوق: {names}. قاعدة الصندوق هي الزكاة فقط. اختر توزيعًا بالزكاة والصدقة أو استبعدهم. |
| `errors.not_marked` | This person is marked {status}, and only a denied or not-present mark can be undone here. A collection that was recorded is corrected by a reversal request. | هذا الشخص مسجّل بالحالة {status}، ولا يمكن هنا التراجع إلا عن علامة الرفض أو عدم الحضور. يُصحَّح الاستلام المسجّل بطلب عكس. |
| `errors.not_scheduled` | This distribution is still pending, so collections cannot be recorded yet. Ask whoever manages it to schedule it first. | هذا التوزيع لا يزال قيد الانتظار فلا يمكن تسجيل الاستلام بعد. اطلب ممن يديره جدولته أولًا. |
| `errors.not_started` | This distribution starts on {date}. Collections can be recorded from that date. | يبدأ هذا التوزيع في {date}. يمكن تسجيل الاستلام ابتداءً من هذا التاريخ. |
| `errors.override_needs_lead` | A second collection needs a Country Manager. Ask someone with the {needsPermission} permission to override it. | الاستلام الثاني يحتاج إلى مدير الدولة. اطلب من صاحب صلاحية {needsPermission} تجاوزه. |
| `errors.own_entry` | You made this override, so someone else must decide it. Ask another {needsRole}. | أنت من أجرى هذا التجاوز، فيجب أن يقرره شخص آخر. اطلب من {needsRole} آخر. |
| `errors.partner_document_not_owned` | This file does not belong to this partner (it may be a household or distribution file). Upload it again from the partner page, then attach it. | هذا الملف لا يخص هذا الشريك (قد يكون ملف أسرة أو توزيع). ارفعه مرة أخرى من صفحة الشريك ثم أرفقه. |
| `errors.partner_document_type` | This file is not a partner document type. Choose one of the partner document types and upload again. | هذا الملف ليس من أنواع وثائق الشركاء. اختر أحد أنواع وثائق الشركاء وأعد الرفع. |
| `errors.partner_incomplete` | This partner cannot be saved as active yet. Fill in: {fields}. | لا يمكن حفظ هذا الشريك كشريك نشط بعد. أكمل: {fields}. |
| `errors.partner_not_found` | This partner does not exist. Reload the partner list; ask a Country Manager or System Admin if it should be there. | هذا الشريك غير موجود. أعد تحميل قائمة الشركاء؛ واطلب من مدير الدولة أو مسؤول النظام التحقق إن كان يجب أن يظهر. |
| `errors.partner_not_linked` | {partnerName} does not fund the program {programName}. Ask a System Admin to link the partner to the program, or choose another partner. | {partnerName} لا يموّل البرنامج {programName}. اطلب من مدير النظام ربط الشريك بالبرنامج أو اختر شريكًا آخر. |
| `errors.pending_rate_events` | {count} collections are waiting for an exchange rate, so the distribution cannot close. Ask Finance to enter the rate, then close again. | {count} من عمليات الاستلام تنتظر سعر الصرف فلا يمكن إغلاق التوزيع. اطلب من المالية إدخال السعر ثم أغلق مجددًا. |
| `errors.permission_denied` | You do not have the {missingPermission} permission in this country. Ask a Country Manager or System Admin to grant it. | ليست لديك صلاحية {missingPermission} في هذا البلد. اطلب من مدير البلد أو مسؤول النظام منحك إياها. |
| `errors.person_deceased` | {names} is recorded as deceased, so cannot be listed. Ask a case worker to correct the record if that is wrong. | {names} مسجّل كمتوفى فلا يمكن إدراجه. اطلب من الموظف المختص تصحيح السجل إن كان ذلك خطأ. |
| `errors.person_not_found` | A person in the request is not in this country. This distribution lists people, so send person ids; check them with a Country Manager. | شخص في الطلب ليس في هذه الدولة. هذا التوزيع يضم أشخاصًا، فأرسل معرّفات الأشخاص؛ وتحقق منها مع مدير الدولة. |
| `errors.program_country` | The program {programName} does not run in {countryName}. Choose another program, or ask a System Admin to attach it to this country. | البرنامج {programName} لا يعمل في {countryName}. اختر برنامجًا آخر أو اطلب من مدير النظام ربطه بهذه الدولة. |
| `errors.program_not_found` | This program does not exist. Reload the program list; ask a System Admin if it should be there. | هذا البرنامج غير موجود. أعد تحميل قائمة البرامج؛ واطلب من مسؤول النظام التحقق إن كان يجب أن يظهر. |
| `errors.recipient_not_found` | This recipient is not on this distribution. Reload the list; they may have been removed. | هذا المستفيد ليس ضمن هذا التوزيع. أعد تحميل القائمة؛ فقد تمت إزالته. |
| `errors.recipient_not_waiting` | This person is already marked {status}. Undo that first if it was a mistake. | هذا الشخص مسجّل بالفعل بالحالة {status}. تراجع عن ذلك أولًا إن كان خطأً. |
| `errors.reopen_date_invalid` | The new last collection date cannot be before {minDate} (today or the distribution date). Choose {minDate} or later. | لا يمكن أن يكون تاريخ آخر استلام الجديد قبل {minDate} (اليوم أو تاريخ التوزيع). اختر {minDate} أو بعده. |
| `errors.reopen_needs_lead` | Reopening needs the {needsPermission} permission. Ask a Country Manager. | إعادة الفتح تحتاج إلى صلاحية {needsPermission}. اطلب من مدير الدولة. |
| `errors.reopen_needs_new_date` | Collections for this distribution ended on {until}, so reopening it would still refuse every collection. Choose a new last collection date, then reopen. | انتهت فترة الاستلام لهذا التوزيع في {until}، فإعادة فتحه ستظل ترفض كل استلام. اختر تاريخًا جديدًا لآخر استلام ثم أعد الفتح. |
| `errors.reversal_open` | This aid already has an open reversal request, so the decision cannot reverse it again. Ask a Country Manager to approve or reject that request first, or choose Keep as recorded. | لهذه المساعدة طلب عكس مفتوح بالفعل، لذلك لا يمكن للقرار عكسها مرة أخرى. اطلب من مدير الدولة الموافقة على ذلك الطلب أو رفضه أولاً، أو اختر الإبقاء كما سُجّل. |
| `errors.scan_rate_limited` | Too many scans: the limit is {limit} a minute. Wait a moment and scan again. | عمليات مسح كثيرة: الحد {limit} في الدقيقة. انتظر قليلًا ثم امسح مجددًا. |
| `errors.sheet_not_found` | This signed sheet was not found. Reload the page. | لم يُعثر على هذا الكشف الموقّع. أعد تحميل الصفحة. |
| `errors.sheet_removed` | This file was removed from the signed sheets and cannot be attached again. Upload it again, then attach it. | أُزيل هذا الملف من الكشوف الموقّعة ولا يمكن إرفاقه مجددًا. ارفعه مرة أخرى ثم أرفقه. |
| `errors.staff_not_assigned` | You are not assigned to the distribution {distributionRef}. Ask a Country Manager to add you to its staff. | أنت غير مكلّف بالتوزيع {distributionRef}. اطلب من مدير الدولة إضافتك إلى فريقه. |
| `errors.station_not_found` | This station is not on this distribution. Reload the distribution; it may have been changed. | هذه المحطة ليست ضمن هذا التوزيع. أعد تحميل التوزيع؛ فقد يكون تغيّر. |
| `errors.station_reason_required` | This person is listed at a different station than {stationName}. Give the reason they are collecting here. | هذا الشخص مسجّل في محطة غير {stationName}. اذكر سبب استلامه هنا. |
| `errors.token_reissue_closed` | The distribution {distributionRef} is closed, so no new tokens can be issued. Ask a Country Manager to reopen it first. | التوزيع {distributionRef} مغلق فلا يمكن إصدار رموز جديدة. اطلب من مدير الدولة إعادة فتحه أولًا. |

## idCard.back

| Key | English | Arabic |
|---|---|---|
| `idCard.back` | Back to the family | العودة إلى الأسرة |

## idCard.backBlank

| Key | English | Arabic |
|---|---|---|
| `idCard.backBlank` | Back of the card (blank) | الوجه الخلفي للبطاقة (فارغ) |

## idCard.backLabel

| Key | English | Arabic |
|---|---|---|
| `idCard.backLabel` | Back | الوجه الخلفي |

## idCard.cancel

| Key | English | Arabic |
|---|---|---|
| `idCard.cancel` | Cancel | إلغاء |

## idCard.confirm

| Key | English | Arabic |
|---|---|---|
| `idCard.confirm` | Issue the card | إصدار البطاقة |

## idCard.confirmBody

| Key | English | Arabic |
|---|---|---|
| `idCard.confirmBody` | A new card replaces the earlier one: if this family already has a printed card, the old card stops working at once and they need this one. Continue? | البطاقة الجديدة تحل محل السابقة: إذا كانت لدى الأسرة بطاقة مطبوعة فستتوقف عن العمل فورًا وتحتاج الأسرة إلى هذه البطاقة. هل تريد المتابعة؟ |

## idCard.confirmTitle

| Key | English | Arabic |
|---|---|---|
| `idCard.confirmTitle` | Issue a new card? | إصدار بطاقة جديدة؟ |

## idCard.eyebrow

| Key | English | Arabic |
|---|---|---|
| `idCard.eyebrow` | Family ID card | بطاقة العائلة |

## idCard.face

| Key | English | Arabic |
|---|---|---|
| `idCard.face.familyId` | Family ID | رقم العائلة |
| `idCard.face.head` | Head of household | ربّ الأسرة |
| `idCard.face.qrAlt` | QR code for the family ID | رمز QR لرقم العائلة |
| `idCard.face.scan` | SCAN AT DISTRIBUTIONS | امسح عند التوزيع |
| `idCard.face.since` | Beneficiary since {date} | مستفيد منذ {date} |
| `idCard.face.title` | Family ID Card for Third Pillar | بطاقة العائلة – مؤسسة ثيرد بيلر |

## idCard.family

| Key | English | Arabic |
|---|---|---|
| `idCard.family` | Family | الأسرة |

## idCard.front

| Key | English | Arabic |
|---|---|---|
| `idCard.front` | Front | الوجه الأمامي |

## idCard.intro

| Key | English | Arabic |
|---|---|---|
| `idCard.intro` | A printed card for a family without a smartphone. It carries a QR code that staff scan at distributions. | بطاقة مطبوعة للأسرة التي لا تملك هاتفًا ذكيًا. تحمل رمز QR يمسحه الموظفون عند التوزيع. |

## idCard.issue

| Key | English | Arabic |
|---|---|---|
| `idCard.issue` | Issue and print card | إصدار البطاقة وطباعتها |

## idCard.issuing

| Key | English | Arabic |
|---|---|---|
| `idCard.issuing` | Issuing... | جارٍ الإصدار... |

## idCard.link

| Key | English | Arabic |
|---|---|---|
| `idCard.link` | Print ID card | طباعة بطاقة الهوية |

## idCard.print

| Key | English | Arabic |
|---|---|---|
| `idCard.print` | Print card | طباعة البطاقة |

## idCard.printHint

| Key | English | Arabic |
|---|---|---|
| `idCard.printHint` | Print at 100% scale (not "fit to page") so the card is 85.6 x 54 mm. Print the back too for a two-sided card. | اطبع بمقياس 100٪ (دون «ملاءمة الصفحة») ليكون حجم البطاقة 85.6 × 54 ملم. اطبع الوجه الخلفي أيضًا لبطاقة من وجهين. |

## idCard.shownOnce

| Key | English | Arabic |
|---|---|---|
| `idCard.shownOnce` | The card code is shown once and is not saved. If you reload this page you will need to issue the card again. | يظهر رمز البطاقة مرة واحدة ولا يُحفظ. إذا أعدت تحميل هذه الصفحة فستحتاج إلى إصدار البطاقة من جديد. |

## idCard.title

| Key | English | Arabic |
|---|---|---|
| `idCard.title` | Family ID card | بطاقة العائلة |

## locations.address

| Key | English | Arabic |
|---|---|---|
| `locations.address` | Full address | العنوان الكامل |

## locations.back

| Key | English | Arabic |
|---|---|---|
| `locations.back` | All distributions | كل التوزيعات |

## locations.deactivate

| Key | English | Arabic |
|---|---|---|
| `locations.deactivate` | Deactivate | إلغاء التفعيل |

## locations.directions

| Key | English | Arabic |
|---|---|---|
| `locations.directions` | Directions or landmark | الإرشادات أو معلم قريب |

## locations.edit

| Key | English | Arabic |
|---|---|---|
| `locations.edit` | Edit | تعديل |

## locations.editTitle

| Key | English | Arabic |
|---|---|---|
| `locations.editTitle` | Edit location | تعديل الموقع |

## locations.err

| Key | English | Arabic |
|---|---|---|
| `locations.err.load` | The locations could not be loaded. Check the connection and reload the page. | تعذر تحميل المواقع. تحقق من الاتصال وأعد تحميل الصفحة. |
| `locations.err.nameAddress` | Fill in the location name, the full address and a Google Maps link before saving. | أدخل اسم الموقع والعنوان الكامل ورابط خرائط Google قبل الحفظ. |

## locations.eyebrow

| Key | English | Arabic |
|---|---|---|
| `locations.eyebrow` | {country} · distributions | {country} · التوزيعات |

## locations.inactive

| Key | English | Arabic |
|---|---|---|
| `locations.inactive` | Inactive | غير فعّال |

## locations.intro

| Key | English | Arabic |
|---|---|---|
| `locations.intro` | Save each place once with its Google Maps link. Distributions use these locations, and the address and map link are sent to families by WhatsApp and email. | احفظ كل مكان مرة واحدة مع رابطه على خرائط Google. تستخدم التوزيعات هذه المواقع، ويُرسل العنوان ورابط الخريطة إلى الأسر عبر واتساب والبريد الإلكتروني. |

## locations.mapLink

| Key | English | Arabic |
|---|---|---|
| `locations.mapLink` | Google Maps link | رابط خرائط Google |

## locations.mapNoteBad

| Key | English | Arabic |
|---|---|---|
| `locations.mapNoteBad` | This doesn’t look like a Google Maps link. | لا يبدو هذا رابطا من خرائط Google. |

## locations.mapNoteEmpty

| Key | English | Arabic |
|---|---|---|
| `locations.mapNoteEmpty` | Paste the link from Google Maps (Share → Copy link). | الصق الرابط من خرائط Google (مشاركة ثم نسخ الرابط). |

## locations.mapNoteOk

| Key | English | Arabic |
|---|---|---|
| `locations.mapNoteOk` | Looks like a valid Google Maps link. | يبدو رابط خرائط Google صالحا. |

## locations.mapPlaceholder

| Key | English | Arabic |
|---|---|---|
| `locations.mapPlaceholder` | https://maps.app.goo.gl/… | https://maps.app.goo.gl/… |

## locations.name

| Key | English | Arabic |
|---|---|---|
| `locations.name` | Location name | اسم الموقع |

## locations.namePlaceholder

| Key | English | Arabic |
|---|---|---|
| `locations.namePlaceholder` | e.g. Al-Rahma community hall | مثال: قاعة الرحمة المجتمعية |

## locations.new

| Key | English | Arabic |
|---|---|---|
| `locations.new` | New location | موقع جديد |

## locations.newTitle

| Key | English | Arabic |
|---|---|---|
| `locations.newTitle` | New location | موقع جديد |

## locations.noMatch

| Key | English | Arabic |
|---|---|---|
| `locations.noMatch` | No location matches this search. | لا يوجد موقع يطابق هذا البحث. |

## locations.none

| Key | English | Arabic |
|---|---|---|
| `locations.none` | No locations yet. Add the first one with New location. | لا توجد مواقع بعد. أضف أول موقع بزر موقع جديد. |

## locations.openMap

| Key | English | Arabic |
|---|---|---|
| `locations.openMap` | Open map ↗ | فتح الخريطة ↗ |

## locations.reactivate

| Key | English | Arabic |
|---|---|---|
| `locations.reactivate` | Reactivate | إعادة التفعيل |

## locations.readOnly

| Key | English | Arabic |
|---|---|---|
| `locations.readOnly` | You can view locations here. Adding and editing need the locations permission; ask a Country Manager or System Admin. | يمكنك عرض المواقع هنا. الإضافة والتعديل يحتاجان صلاحية المواقع؛ اطلبها من مدير الدولة أو مدير النظام. |

## locations.save

| Key | English | Arabic |
|---|---|---|
| `locations.save` | Save location | حفظ الموقع |

## locations.searchLabel

| Key | English | Arabic |
|---|---|---|
| `locations.searchLabel` | Search locations | البحث في المواقع |

## locations.searchMaps

| Key | English | Arabic |
|---|---|---|
| `locations.searchMaps` | Search on Google Maps ↗ | ابحث في خرائط Google ↗ |

## locations.steps

| Key | English | Arabic |
|---|---|---|
| `locations.steps` | 1. Search the place on Google Maps · 2. Tap Share → Copy link · 3. Paste it below | 1. ابحث عن المكان في خرائط Google · 2. اضغط مشاركة ثم نسخ الرابط · 3. الصق الرابط أدناه |

## locations.title

| Key | English | Arabic |
|---|---|---|
| `locations.title` | Distribution locations | مواقع التوزيع |

## locations.usedBy

| Key | English | Arabic |
|---|---|---|
| `locations.usedBy` | {count, plural, one {Used by # distribution} other {Used by # distributions}} | {count, plural, zero {لا يستخدمه أي توزيع} one {يستخدمه توزيع واحد} two {يستخدمه توزيعان} few {يستخدمه # توزيعات} many {يستخدمه # توزيعا} other {يستخدمه # توزيع}} |

## nav.partners

| Key | English | Arabic |
|---|---|---|
| `nav.partners` | Partners | الشركاء |

## nav.reviewDistributions

| Key | English | Arabic |
|---|---|---|
| `nav.reviewDistributions` | Distributions | التوزيعات |

## notifications.override_added

| Key | English | Arabic |
|---|---|---|
| `notifications.override_added` | A family was added to a distribution at the table and needs your review | أُضيفت أسرة إلى توزيع عند الطاولة وتحتاج إلى مراجعتك |

## partners.add

| Key | English | Arabic |
|---|---|---|
| `partners.add` | Add partner | إضافة شريك |

## partners.choose

| Key | English | Arabic |
|---|---|---|
| `partners.choose` | Choose… | اختر… |

## partners.contactPerson

| Key | English | Arabic |
|---|---|---|
| `partners.contactPerson` | Contact person | جهة الاتصال |

## partners.countries

| Key | English | Arabic |
|---|---|---|
| `partners.countries.ca` | Canada | كندا |
| `partners.countries.eg` | Egypt | مصر |
| `partners.countries.other` | Other | أخرى |
| `partners.countries.ps` | Palestine | فلسطين |
| `partners.countries.uk` | United Kingdom | المملكة المتحدة |
| `partners.countries.us` | United States | الولايات المتحدة |

## partners.docTypes

| Key | English | Arabic |
|---|---|---|
| `partners.docTypes.charity_status` | Charity / non-profit status | صفة الجمعية / غير الربحية |
| `partners.docTypes.mou` | MOU | مذكرة تفاهم |
| `partners.docTypes.other_legal` | Other legal document | مستند قانوني آخر |
| `partners.docTypes.registration_certificate` | Registration certificate | شهادة التسجيل |
| `partners.docTypes.tax_exemption` | Tax exemption letter | خطاب الإعفاء الضريبي |

## partners.docs

| Key | English | Arabic |
|---|---|---|
| `partners.docs.intro` | MOUs and proof of status. Project proposals are attached to each partner program in Program settings. | مذكرات التفاهم وإثباتات الصفة. تُرفق مقترحات المشاريع بكل برنامج شريك في إعدادات البرنامج. |
| `partners.docs.none` | No documents yet. | لا توجد مستندات بعد. |
| `partners.docs.saveFirst` | Save the partner first; documents are attached to a saved partner. | احفظ الشريك أولا؛ تُرفق المستندات بشريك محفوظ. |
| `partners.docs.title` | Agreements and legal documents | الاتفاقيات والمستندات القانونية |

## partners.download

| Key | English | Arabic |
|---|---|---|
| `partners.download` | Download | تنزيل |

## partners.err

| Key | English | Arabic |
|---|---|---|
| `partners.err.docOpen` | This file could not be opened. It may belong to another country’s records; ask a Country Manager or System Admin of that country to open it. | تعذر فتح هذا الملف. قد يكون ضمن سجلات دولة أخرى؛ اطلب من مدير تلك الدولة أو مدير النظام فتحه. |
| `partners.err.fileSize` | This file is larger than 10 MB. Choose a smaller file or compress it. | حجم الملف أكبر من 10 ميغابايت. اختر ملفا أصغر أو اضغطه. |
| `partners.err.fileType` | This file type is not accepted. Choose a PDF, JPG, PNG or WebP file. | نوع الملف غير مقبول. اختر ملف PDF أو JPG أو PNG أو WebP. |
| `partners.err.load` | The partners could not be loaded. Check the connection and reload the page. | تعذر تحميل الشركاء. تحقق من الاتصال وأعد تحميل الصفحة. |
| `partners.err.mediaBad` | The media folder must be an https Google Drive link, or be left empty. Fix the link and save again. | يجب أن يكون مجلد الوسائط رابط Google Drive بـ https أو يُترك فارغا. صحح الرابط واحفظ من جديد. |
| `partners.err.typesMissing` | The partner document types are not set up, so a file cannot be attached. Ask a System Admin to check Document types. | أنواع مستندات الشركاء غير مهيأة فلا يمكن إرفاق ملف. اطلب من مدير النظام مراجعة أنواع المستندات. |
| `partners.err.uploadFailed` | The file could not be sent to storage, so nothing was attached. Check the connection and upload again. | تعذر إرسال الملف إلى التخزين فلم يُرفق شيء. تحقق من الاتصال وأعد الرفع. |

## partners.f

| Key | English | Arabic |
|---|---|---|
| `partners.f.address` | Address | العنوان |
| `partners.f.contactEmail` | Email | البريد الإلكتروني |
| `partners.f.contactName` | Name | الاسم |
| `partners.f.contactPhone` | Phone number | رقم الهاتف |
| `partners.f.country` | Country | الدولة |
| `partners.f.media` | Media folder (Google Drive link) | مجلد الوسائط (رابط Google Drive) |
| `partners.f.name` | Partner organisation name | اسم المؤسسة الشريكة |
| `partners.f.registrationId` | Non-profit / charity registration ID | رقم تسجيل الجمعية / المؤسسة غير الربحية |
| `partners.f.type` | Type of organisation | نوع المؤسسة |

## partners.fieldNames

| Key | English | Arabic |
|---|---|---|
| `partners.fieldNames.address` | address | العنوان |
| `partners.fieldNames.contactEmail` | contact email | بريد جهة الاتصال |
| `partners.fieldNames.contactName` | contact name | اسم جهة الاتصال |
| `partners.fieldNames.contactPhone` | contact phone | هاتف جهة الاتصال |
| `partners.fieldNames.country` | country | الدولة |
| `partners.fieldNames.name` | organisation name | اسم المؤسسة |
| `partners.fieldNames.type` | type of organisation | نوع المؤسسة |

## partners.intro

| Key | English | Arabic |
|---|---|---|
| `partners.intro` | Masjids, charities and other organisations that fund programs with us. Link a partner to a program in Program settings; its distributions are counted here automatically. | المساجد والجمعيات والمؤسسات التي تموّل البرامج معنا. اربط الشريك ببرنامج من إعدادات البرنامج، وتُحتسب توزيعاته هنا تلقائيا. |

## partners.mediaBad

| Key | English | Arabic |
|---|---|---|
| `partners.mediaBad` | This doesn’t look like a Google Drive link | لا يبدو هذا رابط Google Drive |

## partners.mediaEmpty

| Key | English | Arabic |
|---|---|---|
| `partners.mediaEmpty` | Optional · photos, videos and shared material for this partner | اختياري · صور وفيديوهات ومواد مشتركة لهذا الشريك |

## partners.mediaOk

| Key | English | Arabic |
|---|---|---|
| `partners.mediaOk` | Google Drive link · access is managed in Google Drive | رابط Google Drive · تُدار الصلاحيات في Google Drive |

## partners.mediaPlaceholder

| Key | English | Arabic |
|---|---|---|
| `partners.mediaPlaceholder` | https://drive.google.com/drive/folders/… | https://drive.google.com/drive/folders/… |

## partners.needs

| Key | English | Arabic |
|---|---|---|
| `partners.needs` | To save as an active partner, fill in: {fields}. | للحفظ كشريك فعّال، أكمل: {fields}. |

## partners.needsDraft

| Key | English | Arabic |
|---|---|---|
| `partners.needsDraft` | To save a draft, enter the organisation name and type. | لحفظ مسودة، أدخل اسم المؤسسة ونوعها. |

## partners.newName

| Key | English | Arabic |
|---|---|---|
| `partners.newName` | New partner | شريك جديد |

## partners.openMedia

| Key | English | Arabic |
|---|---|---|
| `partners.openMedia` | Open media folder ↗ | فتح مجلد الوسائط ↗ |

## partners.organisation

| Key | English | Arabic |
|---|---|---|
| `partners.organisation` | Organisation | المؤسسة |

## partners.save

| Key | English | Arabic |
|---|---|---|
| `partners.save` | Save partner | حفظ الشريك |

## partners.saveDraft

| Key | English | Arabic |
|---|---|---|
| `partners.saveDraft` | Save as draft | حفظ كمسودة |

## partners.saved

| Key | English | Arabic |
|---|---|---|
| `partners.saved` | Saved · logged in the audit log | تم الحفظ · سُجّل في سجل التدقيق |

## partners.signedOn

| Key | English | Arabic |
|---|---|---|
| `partners.signedOn` | Signed or issued {date} | وُقّعت أو صدرت في {date} |

## partners.snapshot

| Key | English | Arabic |
|---|---|---|
| `partners.snapshot.colAid` | Aid given (USD) | المساعدات (دولار) |
| `partners.snapshot.colDate` | Date | التاريخ |
| `partners.snapshot.colDistribution` | Distribution | التوزيع |
| `partners.snapshot.colServed` | Families · people | الأسر · الأشخاص |
| `partners.snapshot.covered` | Distributions covered | التوزيعات المغطاة |
| `partners.snapshot.distributions` | Distributions | التوزيعات |
| `partners.snapshot.distributionsSub` | closed, covered by this partner | المغلقة التي غطاها هذا الشريك |
| `partners.snapshot.families` | Families served | الأسر المخدومة |
| `partners.snapshot.familiesSub` | across all distributions | في كل التوزيعات |
| `partners.snapshot.load` | The snapshot could not be loaded. Reload the page to try again. | تعذر تحميل اللمحة. أعد تحميل الصفحة وحاول مرة أخرى. |
| `partners.snapshot.noDistributions` | No closed distributions yet. Totals appear once a distribution this partner funds is closed. | لا توجد توزيعات مغلقة بعد. تظهر الإجماليات عند إغلاق توزيع يموّله هذا الشريك. |
| `partners.snapshot.noPrograms` | No programs linked yet. In Program settings, choose this partner under “Funded by”. | لم يُربط أي برنامج بعد. في إعدادات البرنامج اختر هذا الشريك ضمن «الممول». |
| `partners.snapshot.people` | People served | الأشخاص المخدومون |
| `partners.snapshot.peopleSub` | adults and children | بالغون وأطفال |
| `partners.snapshot.programs` | Programs | البرامج |
| `partners.snapshot.programsFunded` | Programs funded | البرامج الممولة |
| `partners.snapshot.programsSub` | funded by this partner | التي يموّلها هذا الشريك |
| `partners.snapshot.title` | Partnership snapshot | لمحة عن الشراكة |
| `partners.snapshot.total` | Total aid given | إجمالي المساعدات |
| `partners.snapshot.totalSub` | USD equivalent | ما يعادله بالدولار |

## partners.state

| Key | English | Arabic |
|---|---|---|
| `partners.state.active` | Active | سارية |
| `partners.state.onFile` | On file | في الملف |
| `partners.state.previous` | Previous | سابقة |

## partners.status

| Key | English | Arabic |
|---|---|---|
| `partners.status.active` | Active | فعّال |
| `partners.status.draft` | Draft | مسودة |

## partners.tabsLabel

| Key | English | Arabic |
|---|---|---|
| `partners.tabsLabel` | Partner | الشريك |

## partners.title

| Key | English | Arabic |
|---|---|---|
| `partners.title` | Partners | الشركاء |

## partners.types

| Key | English | Arabic |
|---|---|---|
| `partners.types.charity` | Charity / non-profit | جمعية خيرية / غير ربحية |
| `partners.types.community_group` | Community group | مجموعة مجتمعية |
| `partners.types.company` | Company | شركة |
| `partners.types.foundation` | Foundation | مؤسسة |
| `partners.types.masjid` | Masjid | مسجد |
| `partners.types.other` | Other | أخرى |

## partners.upDate

| Key | English | Arabic |
|---|---|---|
| `partners.upDate` | Date signed / issued | تاريخ التوقيع / الإصدار |

## partners.upFile

| Key | English | Arabic |
|---|---|---|
| `partners.upFile` | File | الملف |

## partners.upType

| Key | English | Arabic |
|---|---|---|
| `partners.upType` | Document type | نوع المستند |

## partners.upload

| Key | English | Arabic |
|---|---|---|
| `partners.upload` | Upload | رفع |

## partners.uploadFormats

| Key | English | Arabic |
|---|---|---|
| `partners.uploadFormats` | PDF, JPG, PNG or WebP · up to 10 MB | PDF أو JPG أو PNG أو WebP · حتى 10 ميغابايت |

## partners.uploadNote

| Key | English | Arabic |
|---|---|---|
| `partners.uploadNote` | Uploading a new MOU keeps earlier versions; the newest is marked Active. | رفع مذكرة تفاهم جديدة يُبقي النسخ السابقة، وتُوسم الأحدث بأنها سارية. |

## partners.uploading

| Key | English | Arabic |
|---|---|---|
| `partners.uploading` | Uploading... | جار الرفع... |

## partners.view

| Key | English | Arabic |
|---|---|---|
| `partners.view` | View | عرض |

## permissionLabels.approve_applications

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.approve_applications` | Approve applications (Country Manager or System Admin) | الموافقة على الطلبات (مدير الدولة أو مدير النظام) |

## permissionLabels.approve_overrides

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.approve_overrides` | Approve overrides (Country Manager or System Admin) | الموافقة على الاستثناءات (مدير الدولة أو مدير النظام) |

## permissionLabels.assistance_log

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.assistance_log` | Log assistance (Case Worker or Country Manager) | تسجيل المساعدات (موظف حالات أو مدير الدولة) |

## permissionLabels.audit

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.audit` | Audit log | سجل التدقيق |

## permissionLabels.beneficiaries

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.beneficiaries` | Beneficiaries | المستفيدون |

## permissionLabels.country_settings

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.country_settings` | Country settings | إعدادات الدولة |

## permissionLabels.dashboard

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.dashboard` | Dashboard | لوحة المعلومات |

## permissionLabels.distributions

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.distributions` | Distributions | التوزيعات |

## permissionLabels.document_types

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.document_types` | Document types | أنواع المستندات |

## permissionLabels.export

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.export` | Export | التصدير |

## permissionLabels.form_editor

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.form_editor` | Form editor | محرر النماذج |

## permissionLabels.intake

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.intake` | Intake | التسجيل |

## permissionLabels.ledger_payout_revoke

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.ledger_payout_revoke` | Ledger payouts and revocations (Finance) | صرف المبالغ وإلغاؤها في الدفتر (المالية) |

## permissionLabels.ledger_record_spend

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.ledger_record_spend` | Record ledger spends (Finance) | تسجيل صرف من الدفتر (المالية) |

## permissionLabels.locations

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.locations` | Locations | المواقع |

## permissionLabels.medical

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.medical` | Medical records | السجلات الطبية |

## permissionLabels.messages

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.messages` | Messages | الرسائل |

## permissionLabels.partners

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.partners` | Partners (System Admin or Country Manager) | الشركاء (مدير النظام أو مدير الدولة) |

## permissionLabels.programs

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.programs` | Programs | البرامج |

## permissionLabels.rates

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.rates` | Exchange rates (Finance) | أسعار الصرف (المالية) |

## permissionLabels.records

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.records` | Family records | سجلات الأسر |

## permissionLabels.records_edit

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.records_edit` | Edit family records | تعديل سجلات الأسر |

## permissionLabels.tags

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.tags` | Tags | الوسوم |

## permissionLabels.users

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.users` | Users (System Admin) | المستخدمون (مدير النظام) |

## permissionLabels.zakat_assessment

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.zakat_assessment` | Zakat assessment | تقييم الزكاة |

## permissionLabels.zakat_review

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.zakat_review` | Zakat review (Sharia reviewer or Country Manager) | مراجعة الزكاة (مراجع شرعي أو مدير الدولة) |

## permissionLabels.zakat_settings

| Key | English | Arabic |
|---|---|---|
| `permissionLabels.zakat_settings` | Zakat settings | إعدادات الزكاة |

## programs.fundedBy

| Key | English | Arabic |
|---|---|---|
| `programs.fundedBy` | Funded by | الممول |

## programs.fundedDefault

| Key | English | Arabic |
|---|---|---|
| `programs.fundedDefault` | Third Pillar Charity · default | جمعية الركيزة الثالثة · الافتراضي |

## programs.fundedGroup

| Key | English | Arabic |
|---|---|---|
| `programs.fundedGroup` | Partners funding {name} | الشركاء الممولون لبرنامج {name} |

## programs.fundedNoPartners

| Key | English | Arabic |
|---|---|---|
| `programs.fundedNoPartners` | No active partners yet. Add one under Admin & settings, Partners. | لا يوجد شركاء فعّالون بعد. أضف شريكا من الإدارة والإعدادات، الشركاء. |

## programs.fundedNone

| Key | English | Arabic |
|---|---|---|
| `programs.fundedNone` | No partners · Third Pillar Charity funds this program in full. | لا شركاء · تموّل جمعية الركيزة الثالثة البرنامج بالكامل. |

## programs.fundedPartners

| Key | English | Arabic |
|---|---|---|
| `programs.fundedPartners` | Partners (optional · choose one or more) | الشركاء (اختياري · اختر شريكا أو أكثر) |

## programs.fundedSome

| Key | English | Arabic |
|---|---|---|
| `programs.fundedSome` | Each distribution from this program lets you set how much each partner covers. Third Pillar Charity covers the rest. | في كل توزيع من هذا البرنامج تحدد ما يغطيه كل شريك، وتغطي جمعية الركيزة الثالثة الباقي. |

## review.distributions

| Key | English | Arabic |
|---|---|---|
| `review.distributions.acknowledge` | Acknowledge | إقرار |
| `review.distributions.acknowledging` | Acknowledging... | جارٍ الإقرار... |
| `review.distributions.addedAt` | Added: {date} | تاريخ الإضافة: {date} |
| `review.distributions.attachSheet` | Attach sheet | إرفاق الكشف |
| `review.distributions.cancel` | Cancel | إلغاء |
| `review.distributions.close` | Close | إغلاق |
| `review.distributions.closedAt` | Closed {date} without a signed distribution list | أُغلق {date} دون كشف توزيع موقّع |
| `review.distributions.confirm` | Confirm decision | تأكيد القرار |
| `review.distributions.decide` | Decide | اتخاذ قرار |
| `review.distributions.decidedLine` | {outcome} on {date} | {outcome} بتاريخ {date} |
| `review.distributions.decidedReason` | Reason: {reason} | السبب: {reason} |
| `review.distributions.decidedTitle` | Decision recorded | سُجّل القرار |
| `review.distributions.distribution` | Distribution | التوزيع |
| `review.distributions.empty.duplicate` | No second collections are waiting for a decision. | لا توجد عمليات استلام ثانية بانتظار قرار. |
| `review.distributions.empty.missing_sheet` | Every closed distribution has its signed sheet. | لكل توزيع مغلق كشفه الموقّع. |
| `review.distributions.empty.override` | No added families are waiting to be acknowledged. | لا توجد أسر مضافة بانتظار الإقرار. |
| `review.distributions.incomplete` | Choose an outcome, and a reason unless you keep the aid as recorded. Other needs a note. | اختر نتيجة، وسبباً إلا إذا أبقيت المساعدة كما سُجّلت. السبب «أخرى» يحتاج إلى ملاحظة. |
| `review.distributions.intro` | Handovers that need a Country Manager: aid collected twice, families added at the table, and distributions closed without a signed sheet. | عمليات تسليم تحتاج إلى مدير الدولة: مساعدة استُلمت مرتين، وأسر أُضيفت عند الطاولة، وتوزيعات أُغلقت دون كشف موقّع. |
| `review.distributions.kinds.duplicate` | Collected twice | استلام مرتين |
| `review.distributions.kinds.missing_sheet` | Signed sheet missing | الكشف الموقّع ناقص |
| `review.distributions.kinds.override` | Added at the table | أُضيفت عند الطاولة |
| `review.distributions.loadFailed` | The list could not be loaded. Reload to try again. | تعذّر تحميل القائمة. أعد التحميل للمحاولة مرة أخرى. |
| `review.distributions.note.label` | Note | ملاحظة |
| `review.distributions.note.requiredHelp` | Add a note of at least 5 characters when the reason is Other. | أضف ملاحظة من 5 أحرف على الأقل عندما يكون السبب «أخرى». |
| `review.distributions.openDistribution` | Open distribution | فتح التوزيع |
| `review.distributions.outcome.keep_as_recorded` | Keep as recorded | الإبقاء كما سُجّل |
| `review.distributions.outcome.keep_as_recorded_help` | Both handovers stand as recorded and the item is closed. | تبقى عمليتا التسليم كما سُجّلتا ويُغلق البند. |
| `review.distributions.outcome.legend` | Outcome | النتيجة |
| `review.distributions.outcome.move_to_sadaqah` | Move to sadaqah | النقل إلى الصدقة |
| `review.distributions.outcome.move_to_sadaqah_help` | The second handover is reversed as zakat and recorded again as sadaqah. | يُعكس التسليم الثاني كزكاة ويُسجَّل من جديد كصدقة. |
| `review.distributions.outcome.reverse` | Reverse | العكس |
| `review.distributions.outcome.reverse_help` | The second handover is reversed: the aid is recovered or not counted. | يُعكس التسليم الثاني: تُسترد المساعدة أو لا تُحتسب. |
| `review.distributions.pair.collectedBy` | Collected by | المستلم |
| `review.distributions.pair.first` | First handover | التسليم الأول |
| `review.distributions.pair.firstGone` | The record of the first handover is not available, so only the second is shown. | سجل التسليم الأول غير متاح، لذلك يظهر الثاني فقط. |
| `review.distributions.pair.late` | Late | متأخر |
| `review.distributions.pair.loadFailed` | The two handovers could not be loaded. | تعذّر تحميل عمليتي التسليم. |
| `review.distributions.pair.loading` | Loading the two handovers... | جارٍ تحميل عمليتي التسليم... |
| `review.distributions.pair.reasonGiven` | Override reason | سبب الاستثناء |
| `review.distributions.pair.reversed` | Reversed | معكوس |
| `review.distributions.pair.second` | Second handover (this item) | التسليم الثاني (هذا البند) |
| `review.distributions.pair.staff` | Recorded by | سجّله |
| `review.distributions.pair.station` | Station | المحطة |
| `review.distributions.pair.title` | The two handovers | عمليتا التسليم |
| `review.distributions.reason.fraud` | Fraud | احتيال |
| `review.distributions.reason.fraudNote` | Fraud also flags the family record for follow-up. | الاحتيال يضع علامة على سجل الأسرة للمتابعة أيضاً. |
| `review.distributions.reason.legend` | Reason | السبب |
| `review.distributions.reason.optional` | Optional when keeping the aid as recorded. | اختياري عند الإبقاء على المساعدة كما سُجّلت. |
| `review.distributions.reason.other` | Other | أخرى |
| `review.distributions.reason.required` | Required to move or reverse the aid. | مطلوب لنقل المساعدة أو عكسها. |
| `review.distributions.reason.staff_error` | Staff error | خطأ من الموظفين |
| `review.distributions.reasonGiven` | Reason given | السبب المذكور |
| `review.distributions.secondAt` | Second handover: {date} | التسليم الثاني: {date} |
| `review.distributions.sections.duplicate` | Collected twice | استلام مرتين |
| `review.distributions.sections.missing_sheet` | Closed without a signed sheet | أُغلقت دون كشف موقّع |
| `review.distributions.sections.override` | Families added at the table | أسر أُضيفت عند الطاولة |
| `review.distributions.working` | Saving... | جارٍ الحفظ... |

## scan.added

| Key | English | Arabic |
|---|---|---|
| `scan.added` | Added to distribution | أُضيف إلى التوزيع |

## scan.addedReceived

| Key | English | Arabic |
|---|---|---|
| `scan.addedReceived` | Added & aid received | تمت الإضافة والاستلام |

## scan.back

| Key | English | Arabic |
|---|---|---|
| `scan.back` | Back | رجوع |

## scan.backToScanner

| Key | English | Arabic |
|---|---|---|
| `scan.backToScanner` | Back to scanner | العودة إلى الماسح |

## scan.blockedText

| Key | English | Arabic |
|---|---|---|
| `scan.blockedText` | {name} ({ref}) is on the list, but this distribution pays zakat only and they are not zakat-eligible. Nothing was logged. Deny aid, or ask a Country Manager if their eligibility record needs review. | {name} ({ref}) مدرج في القائمة، لكن هذا التوزيع يدفع من الزكاة فقط وهو غير مستحق للزكاة. لم يُسجَّل شيء. ارفض المساعدة، أو اطلب من مدير الدولة مراجعة سجل الاستحقاق. |

## scan.blockedTitle

| Key | English | Arabic |
|---|---|---|
| `scan.blockedTitle` | Not eligible for this fund | غير مستحق لهذا الصندوق |

## scan.cameraDenied

| Key | English | Arabic |
|---|---|---|
| `scan.cameraDenied` | The camera could not be opened. Allow camera access in the browser, or type the code from the card below. | تعذّر فتح الكاميرا. اسمح بالوصول إلى الكاميرا في المتصفح، أو اكتب الرمز الموجود على البطاقة في الحقل أدناه. |

## scan.cancel

| Key | English | Arabic |
|---|---|---|
| `scan.cancel` | Cancel – wrong person | إلغاء – شخص آخر |

## scan.checkPhoto

| Key | English | Arabic |
|---|---|---|
| `scan.checkPhoto` | Check this photo from the record matches the person in front of you | تأكّد من أن الصورة في السجل تطابق الشخص الذي أمامك |

## scan.checks

| Key | English | Arabic |
|---|---|---|
| `scan.checks.idActive` | Digital ID is active | الهوية الرقمية فعّالة |
| `scan.checks.notCollected` | Has not collected from this distribution | لم يستلم من هذا التوزيع |
| `scan.checks.onList` | On this distribution’s list | ضمن قائمة هذا التوزيع |
| `scan.checks.otherStation` | Listed at {station}, not at this station | مسجّل في {station} وليس في هذه النقطة |
| `scan.checks.sadaqah` | Paid as sadaqah (not zakat-eligible, or a sadaqah distribution) | يُدفع كصدقة (غير مستحق للزكاة، أو توزيع صدقة) |
| `scan.checks.zakat` | Zakat eligible (zakat-funded) | مستحق للزكاة (توزيع ممول من الزكاة) |

## scan.confirm

| Key | English | Arabic |
|---|---|---|
| `scan.confirm` | Confirm handed over & log | تأكيد التسليم وتسجيله |

## scan.deniedText

| Key | English | Arabic |
|---|---|---|
| `scan.deniedText` | {name} ({ref}) · Reason: {reason} · {time} · {staff} | {name} ({ref}) · السبب: {reason} · {time} · {staff} |

## scan.deniedTitle

| Key | English | Arabic |
|---|---|---|
| `scan.deniedTitle` | Aid denied & logged | تم رفض المساعدة وتسجيله |

## scan.deny

| Key | English | Arabic |
|---|---|---|
| `scan.deny` | Deny aid | رفض المساعدة |

## scan.denyNotePlaceholder

| Key | English | Arabic |
|---|---|---|
| `scan.denyNotePlaceholder` | What was said, where to refer them | ما قيل، وإلى أين تتم الإحالة |

## scan.denyNoticeRecorded

| Key | English | Arabic |
|---|---|---|
| `scan.denyNoticeRecorded` | The denial and reason are saved to this person’s record and this distribution’s scan log. | يُحفظ الرفض وسببه في سجل هذا الشخص وفي سجل المسح لهذا التوزيع. |

## scan.denyNoticeScanLog

| Key | English | Arabic |
|---|---|---|
| `scan.denyNoticeScanLog` | The denial and reason are saved to this distribution’s scan log. This person is not on its list, so there is no record row to mark. | يُحفظ الرفض وسببه في سجل المسح لهذا التوزيع. هذا الشخص غير مدرج في قائمته، لذلك لا يوجد سجل لتعليمه. |

## scan.denyReason

| Key | English | Arabic |
|---|---|---|
| `scan.denyReason` | Reason for denial | سبب الرفض |

## scan.denySubmit

| Key | English | Arabic |
|---|---|---|
| `scan.denySubmit` | Deny & log | رفض وتسجيل |

## scan.denyTitle

| Key | English | Arabic |
|---|---|---|
| `scan.denyTitle` | Deny aid to {name} | رفض المساعدة لـ {name} |

## scan.doneLogged

| Key | English | Arabic |
|---|---|---|
| `scan.doneLogged` | Assistance logged | تم تسجيل المساعدة |

## scan.doneText

| Key | English | Arabic |
|---|---|---|
| `scan.doneText` | {name} · {items} · {time} · {staff} | {name} · {items} · {time} · {staff} |

## scan.dupDoneText

| Key | English | Arabic |
|---|---|---|
| `scan.dupDoneText` | {name} ({ref}) · {items} · {reason} · {time} · {staff}. A Country Manager will review it. | {name} ({ref}) · {items} · {reason} · {time} · {staff}. سيراجعه مدير الدولة. |

## scan.dupDoneTitle

| Key | English | Arabic |
|---|---|---|
| `scan.dupDoneTitle` | Second collection recorded | سُجّل الاستلام الثاني |

## scan.dupNeedsLead

| Key | English | Arabic |
|---|---|---|
| `scan.dupNeedsLead` | Only a Country Manager can override a second collection. Ask a Country Manager to scan this card. | مدير الدولة وحده يستطيع تجاوز الاستلام الثاني. اطلب من مدير الدولة مسح هذه البطاقة. |

## scan.dupOverride

| Key | English | Arabic |
|---|---|---|
| `scan.dupOverride` | Override (needs country lead) | استثناء (يحتاج مدير الدولة) |

## scan.dupReason

| Key | English | Arabic |
|---|---|---|
| `scan.dupReason` | Reason for the second collection | سبب الاستلام الثاني |

## scan.dupSubmit

| Key | English | Arabic |
|---|---|---|
| `scan.dupSubmit` | Record second collection | تسجيل الاستلام الثاني |

## scan.dupText

| Key | English | Arabic |
|---|---|---|
| `scan.dupText` | {name} ({ref}) collected from this distribution at {at} at {station} (scanned by {staff}). Nothing was logged. | استلم {name} ({ref}) من هذا التوزيع في {at} عند {station} (قام بالمسح {staff}). لم يُسجَّل شيء. |

## scan.dupTitle

| Key | English | Arabic |
|---|---|---|
| `scan.dupTitle` | Already collected | سبق أن استلم |

## scan.eyebrow

| Key | English | Arabic |
|---|---|---|
| `scan.eyebrow` | Scanning for | المسح لصالح |

## scan.give

| Key | English | Arabic |
|---|---|---|
| `scan.give` | Give: {items} | المطلوب تسليمه: {items} |

## scan.householdOf

| Key | English | Arabic |
|---|---|---|
| `scan.householdOf` | {ref} · household of {count} | {ref} · أسرة من {count} |

## scan.identity

| Key | English | Arabic |
|---|---|---|
| `scan.identity` | This person matches the photo or ID on the record | هذا الشخص يطابق الصورة أو الهوية في السجل |

## scan.invalid

| Key | English | Arabic |
|---|---|---|
| `scan.invalid.not_valid_for_distribution.text` | It was issued for a different distribution, or this one is closed. Ask the family to visit the office. | صدرت لتوزيع آخر، أو أن هذا التوزيع مغلق. اطلب من العائلة زيارة المكتب. |
| `scan.invalid.not_valid_for_distribution.title` | This card is not valid for this distribution | هذه البطاقة غير صالحة لهذا التوزيع |
| `scan.invalid.unknown_token.text` | Check that the whole QR code is in view and scan again. If it keeps failing, ask the family to visit the office. | تأكّد من ظهور رمز QR كاملًا وأعد المسح. إذا استمر الفشل فاطلب من العائلة زيارة المكتب. |
| `scan.invalid.unknown_token.title` | This code was not recognised | لم يتم التعرف على هذا الرمز |

## scan.kind

| Key | English | Arabic |
|---|---|---|
| `scan.kind.blankets` | Blankets | بطانيات |
| `scan.kind.cash` | Cash | نقد |
| `scan.kind.clothing_voucher` | Clothing voucher | قسيمة ملابس |
| `scan.kind.food_parcel` | Food parcel | طرد غذائي |
| `scan.kind.hygiene_kit` | Hygiene kit | حقيبة نظافة |
| `scan.kind.other_aid` | Other aid | مساعدة أخرى |

## scan.loadFailed

| Key | English | Arabic |
|---|---|---|
| `scan.loadFailed` | The distribution could not be loaded, so the count is not shown. Reload the page; scanning still works. | تعذّر تحميل التوزيع فلا يظهر العدد. أعد تحميل الصفحة؛ المسح ما زال يعمل. |

## scan.lookUp

| Key | English | Arabic |
|---|---|---|
| `scan.lookUp` | Look up | بحث |

## scan.looking

| Key | English | Arabic |
|---|---|---|
| `scan.looking` | Looking up… | جارٍ البحث… |

## scan.manualLink

| Key | English | Arabic |
|---|---|---|
| `scan.manualLink` | No phone or lost ID? Search manually | لا يوجد هاتف أو الهوية مفقودة؟ ابحث يدويًا |

## scan.markReceived

| Key | English | Arabic |
|---|---|---|
| `scan.markReceived` | Mark aid received now ({items}) | تسجيل الاستلام الآن ({items}) |

## scan.next

| Key | English | Arabic |
|---|---|---|
| `scan.next` | Scan next | مسح التالي |

## scan.noCamera

| Key | English | Arabic |
|---|---|---|
| `scan.noCamera` | This device cannot read QR codes with the camera. Type or paste the code from the card below. | هذا الجهاز لا يستطيع قراءة رموز QR بالكاميرا. اكتب الرمز الموجود على البطاقة أو الصقه في الحقل أدناه. |

## scan.noCollector

| Key | English | Arabic |
|---|---|---|
| `scan.noCollector` | This family has no living head of household on record, so the handover cannot be logged here. A case worker needs to record who the head is first. | لا يوجد في سجل هذه العائلة رب أسرة على قيد الحياة، لذلك لا يمكن تسجيل التسليم هنا. على موظف الحالات أن يسجّل رب الأسرة أولًا. |

## scan.noPhoto

| Key | English | Arabic |
|---|---|---|
| `scan.noPhoto` | No photo is on this record. Check the person against their ID instead. | لا توجد صورة في هذا السجل. تحقّق من الشخص عبر هويته. |

## scan.notListedText

| Key | English | Arabic |
|---|---|---|
| `scan.notListedText` | Nothing has been logged. Choose what to do. | لم يُسجَّل شيء. اختر ما تريد فعله. |

## scan.notListedTitle

| Key | English | Arabic |
|---|---|---|
| `scan.notListedTitle` | This person is not on this distribution’s list | هذا الشخص غير مدرج في قائمة هذا التوزيع |

## scan.note

| Key | English | Arabic |
|---|---|---|
| `scan.note.beneficiary` | {name} is the beneficiary of this aid | {name} هو المستفيد من هذه المساعدة |
| `scan.note.guardian` | Zakat: hand it to {name} (the guardian) | الزكاة: سلّمها إلى {name} (الوصي) |
| `scan.note.head_of_household` | Zakat: hand it to {name} (head of household) | الزكاة: سلّمها إلى {name} (رب الأسرة) |

## scan.noteLabel

| Key | English | Arabic |
|---|---|---|
| `scan.noteLabel` | Note | ملاحظة |

## scan.override

| Key | English | Arabic |
|---|---|---|
| `scan.override` | Override: add to distribution | استثناء: إضافة إلى التوزيع |

## scan.overrideDonePending

| Key | English | Arabic |
|---|---|---|
| `scan.overrideDonePending` | {name} ({ref}) · override: {reason} · not yet collected · {staff} | {name} ({ref}) · استثناء: {reason} · لم يستلم بعد · {staff} |

## scan.overrideDoneReceived

| Key | English | Arabic |
|---|---|---|
| `scan.overrideDoneReceived` | {name} ({ref}) · override: {reason} · {items} logged · {staff} | {name} ({ref}) · استثناء: {reason} · سُجّل {items} · {staff} |

## scan.overrideNotePlaceholder

| Key | English | Arabic |
|---|---|---|
| `scan.overrideNotePlaceholder` | For example: recently displaced, verified by phone with a case worker | مثال: نزح حديثًا، وتم التحقق منه هاتفيًا مع موظف الحالات |

## scan.overrideNotice

| Key | English | Arabic |
|---|---|---|
| `scan.overrideNotice` | Logged as an override under your name. The country lead is notified. | يُسجَّل كاستثناء باسمك، ويُبلَّغ مدير الدولة. |

## scan.overrideReason

| Key | English | Arabic |
|---|---|---|
| `scan.overrideReason` | Reason for override | سبب الاستثناء |

## scan.overrideSubmit

| Key | English | Arabic |
|---|---|---|
| `scan.overrideSubmit` | Add to distribution & log | إضافة إلى التوزيع وتسجيل |

## scan.overrideTitle

| Key | English | Arabic |
|---|---|---|
| `scan.overrideTitle` | Add {name} to this distribution | إضافة {name} إلى هذا التوزيع |

## scan.photoAlt

| Key | English | Arabic |
|---|---|---|
| `scan.photoAlt` | Photo from the family record | صورة من سجل العائلة |

## scan.pointCamera

| Key | English | Arabic |
|---|---|---|
| `scan.pointCamera` | Point the camera at the QR code on the card | وجّه الكاميرا إلى رمز QR على البطاقة |

## scan.progress

| Key | English | Arabic |
|---|---|---|
| `scan.progress` | {count} of {total} collected | تم استلام {count} من {total} |

## scan.revokedText

| Key | English | Arabic |
|---|---|---|
| `scan.revokedText` | Nothing was logged. Ask the family to visit the office for a new card. | لم يُسجَّل شيء. اطلب من العائلة زيارة المكتب للحصول على بطاقة جديدة. |

## scan.revokedTitle

| Key | English | Arabic |
|---|---|---|
| `scan.revokedTitle` | This card was revoked | تم إلغاء هذه البطاقة |

## scan.saved

| Key | English | Arabic |
|---|---|---|
| `scan.saved` | Saved to the assistance history. | حُفظ في سجل المساعدات. |

## scan.saving

| Key | English | Arabic |
|---|---|---|
| `scan.saving` | Saving… | جارٍ الحفظ… |

## scan.stationReason

| Key | English | Arabic |
|---|---|---|
| `scan.stationReason` | Why is this person collecting at this station? | لماذا يستلم هذا الشخص من هذه النقطة؟ |

## scan.tokenHint

| Key | English | Arabic |
|---|---|---|
| `scan.tokenHint` | The code is sent once to look the card up and is not kept on this device. | يُرسَل الرمز مرة واحدة للبحث عن البطاقة ولا يُحفظ على هذا الجهاز. |

## scan.tokenLabel

| Key | English | Arabic |
|---|---|---|
| `scan.tokenLabel` | Card code | رمز البطاقة |

## scan.yourStation

| Key | English | Arabic |
|---|---|---|
| `scan.yourStation` | Your station | نقطتك |

## tokens.back

| Key | English | Arabic |
|---|---|---|
| `tokens.back` | Back to the distribution | العودة إلى التوزيع |

## tokens.cancel

| Key | English | Arabic |
|---|---|---|
| `tokens.cancel` | Cancel | إلغاء |

## tokens.confirm

| Key | English | Arabic |
|---|---|---|
| `tokens.confirm` | Issue the cards | إصدار البطاقات |

## tokens.confirmBody

| Key | English | Arabic |
|---|---|---|
| `tokens.confirmBody` | This issues a new card for each of the {count} families. Any card already issued for this distribution stops working, and a family that holds an earlier one needs the new card. Continue? | سيتم إصدار بطاقة جديدة لكل واحدة من {count} أسرة. أي بطاقة صدرت سابقًا لهذا التوزيع تتوقف عن العمل، وتحتاج الأسرة التي تحمل بطاقة سابقة إلى البطاقة الجديدة. هل تريد المتابعة؟ |

## tokens.confirmTitle

| Key | English | Arabic |
|---|---|---|
| `tokens.confirmTitle` | Issue new cards? | إصدار بطاقات جديدة؟ |

## tokens.intro

| Key | English | Arabic |
|---|---|---|
| `tokens.intro` | One card with a QR code for each family on the list. The codes are shown once, here: they are not saved anywhere, so print them now. | بطاقة برمز QR لكل أسرة في القائمة. تظهر الرموز مرة واحدة هنا ولا تُحفظ في أي مكان، لذلك اطبعها الآن. |

## tokens.issue

| Key | English | Arabic |
|---|---|---|
| `tokens.issue` | Issue and print cards | إصدار البطاقات وطباعتها |

## tokens.issuing

| Key | English | Arabic |
|---|---|---|
| `tokens.issuing` | Issuing... | جارٍ الإصدار... |

## tokens.noName

| Key | English | Arabic |
|---|---|---|
| `tokens.noName` | Family | أسرة |

## tokens.noRecipients

| Key | English | Arabic |
|---|---|---|
| `tokens.noRecipients` | There are no families on this distribution yet. Add families on the distribution page first. | لا توجد أسر في هذا التوزيع بعد. أضف الأسر من صفحة التوزيع أولًا. |

## tokens.none

| Key | English | Arabic |
|---|---|---|
| `tokens.none` | No cards were issued: the distribution has no families to issue for. Add families on the distribution page first. | لم تصدر أي بطاقات: لا توجد أسر في هذا التوزيع لإصدار بطاقات لها. أضف الأسر من صفحة التوزيع أولًا. |

## tokens.print

| Key | English | Arabic |
|---|---|---|
| `tokens.print` | Print cards | طباعة البطاقات |

## tokens.printHint

| Key | English | Arabic |
|---|---|---|
| `tokens.printHint` | {count} cards are ready. Print at 100% scale (not "fit to page"), then cut along the dotted lines. | البطاقات جاهزة ({count}). اطبع بمقياس 100٪ (دون «ملاءمة الصفحة») ثم قصّ على الخطوط المنقطة. |

## tokens.reloadNote

| Key | English | Arabic |
|---|---|---|
| `tokens.reloadNote` | If you reload this page the cards cannot be shown again; you will need to issue them again. | إذا أعدت تحميل هذه الصفحة فلن يمكن عرض البطاقات مرة أخرى، وستحتاج إلى إصدارها من جديد. |

## tokens.shownOnce

| Key | English | Arabic |
|---|---|---|
| `tokens.shownOnce` | Tokens were shown once; issue again to reprint. Issuing again makes the earlier cards stop working. | ظهرت الرموز مرة واحدة فقط؛ أصدر البطاقات من جديد لإعادة الطباعة. الإصدار من جديد يوقف البطاقات السابقة. |

## tokens.title

| Key | English | Arabic |
|---|---|---|
| `tokens.title` | Distribution cards | بطاقات التوزيع |
