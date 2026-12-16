# Phase 3c: Arabic review list

Every translation key Phase 3c added (present now in `en.json` or `ar.json`, absent at `d44edd4`, where the branch left main), with its English and Arabic text, for a native speaker to read before the field app reaches staff.

**How this file was made:** `npx tsx scripts/arabic-review-3c.ts` compares `packages/shared/src/i18n/en.json` and `ar.json` against the base commit and writes this file. Nothing here is typed by hand, so regenerate it (not edit it) if keys change. The field app reads the `app`, `common`, `errors` and `field` namespaces through `scripts/export-arb.ts`; the other namespaces are the web screens of Task 8 (Devices tab, close with missing files, receipts on the duplicate review).

**316 keys** in 5 namespaces; every key has both languages. Placeholders in braces (for example `{name}`) are filled in by the app and must stay exactly as written.

**Status: pending review by a native Arabic speaker.** Wording rule for beneficiaries: names, "the family", "the person", "they"; no labels. Every refusal must say why and who or what is needed.

## users (28)

| Key | English | Arabic |
|---|---|---|
| `users.manageTab` | Manage | الإدارة |
| `users.devicesTab` | Devices | الهواتف |
| `users.devices.title` | Phones used for field work | الهواتف المستخدمة في العمل الميداني |
| `users.devices.intro` | Revoking a phone stops it downloading or loading anything; what it already recorded can still be sent. Ordering a wipe deletes its saved data the next time it is online. Each action needs a reason. | سحب الإذن عن هاتف يمنعه من تنزيل أي شيء أو تحميله، ويبقى بإمكانه إرسال ما سجّله سابقًا. أمر المسح يحذف بياناته المحفوظة عند اتصاله بالإنترنت في المرة القادمة. يحتاج كل إجراء إلى سبب. |
| `users.devices.none` | This person has not signed in on a phone yet. | لم يسجّل هذا الشخص الدخول من أي هاتف بعد. |
| `users.devices.loadFailed` | The phones of this user could not be loaded. Try again; if it keeps failing, tell the system administrator. | تعذّر تحميل هواتف هذا المستخدم. حاول مرة أخرى، وإن تكرر الخطأ فأبلغ مدير النظام. |
| `users.devices.model` | Phone | الهاتف |
| `users.devices.platform` | System | النظام |
| `users.devices.appVersion` | App version | إصدار التطبيق |
| `users.devices.lastSeen` | Last seen | آخر ظهور |
| `users.devices.status` | Status | الحالة |
| `users.devices.android` | Android | أندرويد |
| `users.devices.ios` | iOS | iOS |
| `users.devices.state.active` | Active | نشط |
| `users.devices.state.revoked` | Revoked | مسحوب الإذن |
| `users.devices.state.wipeOrdered` | Wipe ordered | صدر أمر مسح |
| `users.devices.state.wiped` | Wiped | تم المسح |
| `users.devices.revoke` | Revoke | سحب الإذن |
| `users.devices.wipe` | Order wipe | أمر مسح |
| `users.devices.revokeAria` | Revoke {model} | سحب الإذن عن {model} |
| `users.devices.wipeAria` | Order a wipe of {model} | إصدار أمر مسح لـ {model} |
| `users.devices.reasonLabel` | Reason (recorded in the audit log) | السبب (يُسجَّل في سجل التدقيق) |
| `users.devices.reasonRequired` | Say why, so the action can be recorded. Then confirm. | اذكر السبب ليُسجَّل الإجراء، ثم أكّد. |
| `users.devices.revokeConfirm` | Revoke this phone | سحب الإذن عن هذا الهاتف |
| `users.devices.wipeConfirm` | Order the wipe | إصدار أمر المسح |
| `users.devices.revokeQuestion` | Revoke {model}? It will stop working for field work. | سحب الإذن عن {model}؟ سيتوقف عن العمل الميداني. |
| `users.devices.wipeQuestion` | Order {model} to delete its saved data the next time it is online? | إصدار أمر لـ {model} بحذف بياناته المحفوظة عند اتصاله بالإنترنت في المرة القادمة؟ |
| `users.devices.done` | Done. | تم. |

## review (12)

| Key | English | Arabic |
|---|---|---|
| `review.distributions.pair.mode` | Recorded | طريقة التسجيل |
| `review.distributions.pair.modeValue.online` | Online | متصل |
| `review.distributions.pair.modeValue.offline` | Offline | دون اتصال |
| `review.distributions.pair.receipt` | Receipt | إثبات الاستلام |
| `review.distributions.pair.receiptValue.signature` | Signature | توقيع |
| `review.distributions.pair.receiptValue.thumbprint` | Thumbprint | بصمة |
| `review.distributions.pair.receiptValue.paper` | Paper | ورقي |
| `review.distributions.pair.signatureAlt` | Signature given for this handover | التوقيع المقدَّم لهذا التسليم |
| `review.distributions.pair.thumbprintAlt` | Thumbprint photo given for this handover | صورة البصمة المقدَّمة لهذا التسليم |
| `review.distributions.pair.clockGapBadge` | Phone clock was off | ساعة الهاتف غير مضبوطة |
| `review.distributions.pair.clockGap` | The time on the phone differed a lot from the server's. The order follows the server's time. | اختلف وقت الهاتف كثيرًا عن وقت الخادم. يتبع الترتيب وقت الخادم. |
| `review.distributions.pair.noFile` | The file has not reached the server yet. | لم يصل الملف إلى الخادم بعد. |

## errors (22)

| Key | English | Arabic |
|---|---|---|
| `errors.close_files_needs_lead` | Closing with files still missing needs the {needsPermission} permission. Ask a Country Manager, or wait until the phones have sent their files. | الإغلاق مع بقاء ملفات ناقصة يحتاج إلى صلاحية {needsPermission}. اطلب من مدير الدولة، أو انتظر حتى ترسل الهواتف ملفاتها. |
| `errors.close_files_reason_required` | Say why the distribution is being closed with files still missing (for example, a phone was lost), then close again. | اذكر سبب إغلاق التوزيع مع بقاء ملفات ناقصة (مثل فقدان هاتف) ثم أعد الإغلاق. |
| `errors.app_update_required` | This version of the app is too old to work with the system. Update the app to version {minVersion} or later, then try again. Anything already saved on the phone is kept. | هذه النسخة من التطبيق قديمة ولا تعمل مع النظام. حدّث التطبيق إلى النسخة {minVersion} أو أحدث ثم حاول مجدداً. ما حُفظ على الهاتف يبقى كما هو. |
| `errors.device_not_registered` | This phone is not registered for field work. Sign in on the phone while it is online, so it can be registered, then try again. | هذا الهاتف غير مسجّل للعمل الميداني. سجّل الدخول على الهاتف وهو متصل بالإنترنت ليُسجَّل ثم حاول مجدداً. |
| `errors.device_revoked` | This phone was removed from field work by an administrator, so it cannot download or load anything. Anything already recorded on it can still be sent. Ask a Country Manager or System Admin to restore access or give you another phone. | أزال أحد المسؤولين هذا الهاتف من العمل الميداني، فلا يمكنه تنزيل شيء أو تحميله. ما سُجّل عليه يمكن إرساله. اطلب من مدير الدولة أو مسؤول النظام إعادة الصلاحية أو تزويدك بهاتف آخر. |
| `errors.device_wipe` | This phone was ordered wiped by an administrator. Its saved data will be deleted once the phone is online. Ask a Country Manager or System Admin if you think this is a mistake. | أمر أحد المسؤولين بمسح هذا الهاتف. ستُحذف بياناته المحفوظة عند اتصاله بالإنترنت. اطلب من مدير الدولة أو مسؤول النظام مراجعة الأمر إن كان خطأ. |
| `errors.device_other_user` | This phone is already registered to {ownerName}. They must be signed out and the phone removed from their devices first. Ask a Country Manager or System Admin to do that. | هذا الهاتف مسجّل بالفعل باسم {ownerName}. يجب أن يخرج من حسابه وأن يُزال الهاتف من أجهزته أولاً. اطلب ذلك من مدير الدولة أو مسؤول النظام. |
| `errors.device_scope` | This account may not manage the devices of that user. Ask a {needsRole} of one of their countries, or a System Admin, to do it. | لا يمكن لهذا الحساب إدارة أجهزة هذا المستخدم. اطلب ذلك من {needsRole} في إحدى دولهم أو من مسؤول النظام. |
| `errors.held_trust_online_only` | Aid from held trust funds can only be recorded while the phone is online, so this handover was not saved. Connect to the internet and record it again. | المساعدة من أموال الأمانة المحجوزة لا تُسجَّل إلا والهاتف متصل بالإنترنت، فلم يُحفظ هذا التسليم. اتصل بالإنترنت وسجّله من جديد. |
| `errors.package_not_ready` | The offline list for this distribution is not ready yet. Wait a minute and download it again. | القائمة غير المتصلة لهذا التوزيع ليست جاهزة بعد. انتظر دقيقة ثم نزّلها من جديد. |
| `errors.package_expired` | The offline list on this phone is more than 24 hours old. Connect to the internet and download it again before handing out aid. | مضى على القائمة غير المتصلة في هذا الهاتف أكثر من 24 ساعة. اتصل بالإنترنت ونزّلها من جديد قبل تسليم المساعدات. |
| `errors.package_not_found` | This download is not available to this phone. It may belong to another phone or user, or be a part that does not exist. Download the distribution again. | هذا التنزيل غير متاح لهذا الهاتف؛ فقد يخص هاتفاً أو مستخدماً آخر، أو جزءاً غير موجود. نزّل التوزيع من جديد. |
| `errors.files_pending` | {count} signature or thumbprint files have not reached the server yet, so the distribution was not closed. Ask the staff to connect their phones to the internet and let them send. A Country Manager can close it anyway and give a reason. | لم يصل إلى الخادم بعد عدد {count} من ملفات التواقيع أو بصمات الإبهام، فلم يُغلق التوزيع. اطلب من الموظفين توصيل هواتفهم بالإنترنت وإرسالها. يمكن لمدير الدولة إغلاقه رغم ذلك مع ذكر السبب. |
| `errors.file_not_expected` | This file was not declared by the handover it is for, so it was not accepted. Send the handover first, then its files. | لم يُصرَّح بهذا الملف في التسليم الذي يخصه فلم يُقبل. أرسل التسليم أولاً ثم ملفاته. |
| `errors.file_already_uploaded` | The {kind} file already reached the server, so nothing more needs to be sent for it. | وصل ملف {kind} إلى الخادم بالفعل، فلا حاجة إلى إرسال شيء آخر له. |
| `errors.file_mismatch` | The uploaded {kind} file does not match what the phone declared, so it was not accepted. Send the file again from the phone. | ملف {kind} المرفوع لا يطابق ما صرّح به الهاتف فلم يُقبل. أعد إرسال الملف من الهاتف. |
| `errors.queue_owner_only` | These saved handovers belong to {ownerName}, so only they, or a {needsRole} of this country, can send them. Ask {ownerName} to sign in and send, or ask a {needsRole}. | هذه التسليمات المحفوظة تخص {ownerName}، فلا يرسلها إلا هو أو {needsRole} في هذه الدولة. اطلب من {ownerName} تسجيل الدخول وإرسالها، أو اطلب من {needsRole} ذلك. |
| `errors.distribution_not_downloadable` | This distribution is {status}, so it cannot be downloaded for offline use. Choose a distribution that is pending or scheduled. | حالة هذا التوزيع {status}، فلا يمكن تنزيله للعمل دون اتصال. اختر توزيعاً قيد الانتظار أو مجدولاً. |
| `errors.receipt_required` | Cash handovers need a receipt: a signature, a thumbprint, or the paper sheet. Choose how the family confirmed receipt, then save again. | تسليم النقد يحتاج إلى إيصال: توقيع أو بصمة إبهام أو الورقة. اختر كيف أكدت العائلة الاستلام ثم احفظ من جديد. |
| `errors.mark_online_only` | Denied and not-present marks can only be set while the phone is online. Connect to the internet and mark again. | علامتا المرفوض وغير الحاضر لا تُسجَّلان إلا والهاتف متصل بالإنترنت. اتصل بالإنترنت وسجّل العلامة من جديد. |
| `errors.sync_item_invalid` | The server could not read this saved item ({problem}), so it was not saved. Update the app and send again; if it keeps happening, ask a Country Manager to report it. | تعذّرت على الخادم قراءة هذا العنصر المحفوظ ({problem}) فلم يُحفظ. حدّث التطبيق ثم أرسل من جديد، وإن تكرر ذلك فاطلب من مدير الدولة إبلاغ الدعم. |
| `errors.offline_mode_not_here` | This request records an online handover, so it cannot carry an offline mode. Handovers made offline are sent from the field app, which sends them in its own batch. | هذا الطلب يسجّل تسليماً متصلاً بالإنترنت فلا يمكن أن يحمل وضع عدم الاتصال. التسليمات التي تتم دون اتصال يرسلها تطبيق الميدان في دفعته الخاصة. |

## distributions (11)

| Key | English | Arabic |
|---|---|---|
| `distributions.detail.close.closeAnyway` | Close anyway | إغلاق رغم ذلك |
| `distributions.detail.close.closeAnywayHelp` | If a phone was lost or cannot send, close the distribution anyway and say why. The reason is recorded, and a file that arrives later is still kept. | إن فُقد هاتف أو تعذّر عليه الإرسال فأغلق التوزيع رغم ذلك واذكر السبب. يُسجَّل السبب، وأي ملف يصل لاحقًا يُحفظ. |
| `distributions.detail.close.closeAnywayReason` | Why close with files missing | سبب الإغلاق مع بقاء ملفات ناقصة |
| `distributions.detail.close.closeAnywayConfirm` | Close anyway | إغلاق رغم ذلك |
| `distributions.detail.close.filesPendingNow` | {count, plural, one {1 file is still waiting to arrive from a phone.} other {# files are still waiting to arrive from phones.}} | {count, plural, one {ما زال ملف واحد بانتظار الوصول من هاتف.} other {ما زالت # ملفات بانتظار الوصول من الهواتف.}} |
| `distributions.detail.close.missingTitle` | Files missing when the distribution was closed | ملفات كانت ناقصة عند إغلاق التوزيع |
| `distributions.detail.close.missingHelp` | This is the list at the moment of closing. A file can still arrive later from a phone; the count above is what is missing now. | هذه القائمة لحظة الإغلاق. قد يصل ملف لاحقًا من هاتف؛ والعدد أعلاه هو الناقص الآن. |
| `distributions.detail.close.missingItem` | Handover {id}: {kind} | التسليم {id}: {kind} |
| `distributions.detail.close.missingKind.signature` | signature image | صورة التوقيع |
| `distributions.detail.close.missingKind.signature_strokes` | signature strokes | خطوط التوقيع |
| `distributions.detail.close.missingKind.thumbprint` | thumbprint photo | صورة البصمة |

## field (243)

| Key | English | Arabic |
|---|---|---|
| `field.lock.title` | Locked | التطبيق مقفل |
| `field.lock.prompt` | Unlock to continue handing out aid. | افتح القفل لمتابعة توزيع المساعدات. |
| `field.lock.unlock` | Unlock | فتح القفل |
| `field.lock.failed` | Could not unlock. Use the phone screen lock (PIN, pattern, fingerprint or face) and try again. | تعذّر فتح القفل. استخدم قفل شاشة الهاتف (رمز PIN أو النمط أو البصمة أو الوجه) ثم حاول مرة أخرى. |
| `field.lock.unavailable` | This phone has no screen lock set up. Set a PIN, pattern or fingerprint in the phone settings, then open the app again. | لا يوجد قفل للشاشة على هذا الهاتف. أعدّ رمز PIN أو نمطاً أو بصمة من إعدادات الهاتف ثم افتح التطبيق مرة أخرى. |
| `field.signin.eyebrow` | Staff only | للموظفين فقط |
| `field.signin.title` | Sign in to the field app | تسجيل الدخول إلى تطبيق العمل الميداني |
| `field.signin.button` | Sign in | تسجيل الدخول |
| `field.signin.signingIn` | Signing in... | جارٍ تسجيل الدخول... |
| `field.signin.failed` | Sign-in failed. Check that the phone is online and try again. | تعذّر تسجيل الدخول. تأكد أن الهاتف متصل بالإنترنت ثم حاول مرة أخرى. |
| `field.signin.notAllowed` | This account has no access. Ask a Country Manager or System Admin. | لا يملك هذا الحساب صلاحية الدخول. اطلب من مدير الدولة أو مسؤول النظام. |
| `field.signin.notConfigured` | Sign-in is not set up in this build of the app. Ask the person who gave you the app for the current version. | تسجيل الدخول غير مُعدّ في هذه النسخة من التطبيق. اطلب النسخة الحالية ممن زوّدك بالتطبيق. |
| `field.updateRequired.title` | Update required | التحديث مطلوب |
| `field.updateRequired.sending` | Sending what is saved on this phone before you update… | جارٍ إرسال ما هو محفوظ على هذا الهاتف قبل التحديث… |
| `field.deviceBlocked.title` | This phone cannot be used | لا يمكن استخدام هذا الهاتف |
| `field.deviceBlocked.wiping` | Sending what is saved on this phone, then clearing it… | جارٍ إرسال ما هو محفوظ على هذا الهاتف ثم مسحه… |
| `field.deviceBlocked.wiped` | The saved data on this phone has been deleted. | حُذفت البيانات المحفوظة على هذا الهاتف. |
| `field.deviceBlocked.lostOne` | 1 saved handover could not be sent before the phone was cleared, so it was deleted and the server does not have it. Tell a Country Manager or System Admin so it can be recorded again. | تعذّر إرسال تسليم واحد محفوظ قبل مسح الهاتف، فحُذف ولا يملكه الخادم. أبلغ مدير الدولة أو مسؤول النظام ليُسجَّل من جديد. |
| `field.deviceBlocked.lost` | {n} saved handovers could not be sent before the phone was cleared, so they were deleted and the server does not have them. Tell a Country Manager or System Admin so they can be recorded again. | تعذّر إرسال {n} من عمليات التسليم المحفوظة قبل مسح الهاتف، فحُذفت ولا يملكها الخادم. أبلغ مدير الدولة أو مسؤول النظام لتُسجَّل من جديد. |
| `field.deviceBlocked.notConfirmed` | The server has not been told yet that this phone was cleared. That happens by itself the next time you sign in while the phone is online. | لم يُبلَّغ الخادم بعد بأن الهاتف قد مُسح. سيحدث ذلك تلقائيًا عند تسجيل دخولك التالي والهاتف متصل بالإنترنت. |
| `field.deviceBlocked.failed` | The saved data on this phone could not be deleted completely. Close the app and open it again to try once more. If it keeps happening, tell a Country Manager or System Admin. | تعذّر حذف البيانات المحفوظة على هذا الهاتف بالكامل. أغلق التطبيق وافتحه من جديد للمحاولة مرة أخرى. وإن تكرر ذلك فأبلغ مدير الدولة أو مسؤول النظام. |
| `field.signOut.action` | Sign out | تسجيل الخروج |
| `field.signOut.confirmTitle` | Sign out? | تسجيل الخروج؟ |
| `field.signOut.confirmBody` | Everything saved on this phone has been sent. Signing out deletes the downloaded lists and saved data from this phone. You will need a connection to sign in again. | أُرسل كل ما هو محفوظ على هذا الهاتف. يؤدي تسجيل الخروج إلى حذف القوائم المنزَّلة والبيانات المحفوظة من هذا الهاتف. ستحتاج إلى اتصال بالإنترنت لتسجيل الدخول مجددًا. |
| `field.signOut.waitingTitle` | Saved items are waiting to be sent | عناصر محفوظة بانتظار الإرسال |
| `field.signOut.waitingBody` | Not sent yet: {n}. Send them now; the phone signs out once they are all sent. | لم يُرسَل بعد: {n}. أرسلها الآن، وسيسجّل الهاتف خروجك بعد إرسالها جميعًا. |
| `field.signOut.sendAndSignOut` | Send and sign out | أرسل ثم سجّل الخروج |
| `field.signOut.cancel` | Cancel | إلغاء |
| `field.signOut.sending` | Sending… | جارٍ الإرسال… |
| `field.signOut.discardTitle` | Some items could not be sent | تعذّر إرسال بعض العناصر |
| `field.signOut.discardBody` | Not sent: {waiting} waiting, {refused} not accepted by the server, {files} receipt files. Signing out now deletes them for good and the server will not have them. To keep them, stay signed in, connect to the internet and press Send now in the queue. If the server keeps refusing them, ask a Country Manager. | لم يُرسَل: {waiting} بانتظار الإرسال، و{refused} لم يقبلها الخادم، و{files} من ملفات الإيصال. تسجيل الخروج الآن يحذفها نهائيًا ولن تكون لدى الخادم. للاحتفاظ بها ابقَ مسجّلًا، واتصل بالإنترنت، ثم اضغط أرسل الآن في قائمة الإرسال. وإن واصل الخادم رفضها فاطلب المساعدة من مدير الدولة. |
| `field.signOut.keep` | Stay signed in | البقاء مسجّلًا |
| `field.signOut.discard` | Delete them and sign out | احذفها وسجّل الخروج |
| `field.signOut.failed` | Signing out could not be finished. Close the app and open it again. If it keeps happening, tell a Country Manager or System Admin. | تعذّر إكمال تسجيل الخروج. أغلق التطبيق وافتحه من جديد. وإن تكرر ذلك فأبلغ مدير الدولة أو مسؤول النظام. |
| `field.home.signedInAs` | Signed in as {name} | تم تسجيل الدخول باسم {name} |
| `field.role.countryManager` | Country Manager | مدير الدولة |
| `field.role.approveOverrides` | Approve overrides (Country Manager or System Admin) | الموافقة على الاستثناءات (مدير الدولة أو مدير النظام) |
| `field.startFailed` | The app could not open its saved data on this phone, so it stopped to protect it. Do not clear the app's storage. Tell your Country Manager or System Admin. | تعذّر على التطبيق فتح بياناته المحفوظة على هذا الهاتف، فتوقف لحمايتها. لا تمسح بيانات التطبيق. أبلغ مدير الدولة أو مسؤول النظام. |
| `field.download.notVerified` | The download could not be verified, so it was discarded. Try again. If it keeps happening, tell your Country Manager or System Admin. | تعذّر التحقق من التنزيل فتم تجاهله. حاول مرة أخرى، وإن تكرر ذلك فأبلغ مدير الدولة أو مسؤول النظام. |
| `field.download.corrupt` | A part of the download kept arriving damaged. Check the connection and download again; the parts already received are kept. | ظل جزء من التنزيل يصل تالفاً. تحقق من الاتصال ثم نزّل من جديد؛ الأجزاء التي وصلت سابقاً محفوظة. |
| `field.download.unreachable` | The server could not be reached, so the download stopped. Connect to the internet and try again; what was received is kept. | تعذّر الوصول إلى الخادم فتوقف التنزيل. اتصل بالإنترنت وحاول مرة أخرى؛ ما وصل منه محفوظ. |
| `field.download.failed` | The download failed. Try again; if it keeps happening, tell your Country Manager or System Admin. | فشل التنزيل. حاول مرة أخرى، وإن تكرر ذلك فأبلغ مدير الدولة أو مسؤول النظام. |
| `field.dist.title` | Distributions | التوزيعات |
| `field.dist.refresh` | Refresh | تحديث |
| `field.dist.today` | Today | اليوم |
| `field.dist.upcoming` | Upcoming | القادمة |
| `field.dist.none` | No distributions for you today or coming up. | لا توجد توزيعات لك اليوم أو في الأيام القادمة. |
| `field.dist.noCountry` | This account has no distributions in any country. Ask a Country Manager or System Admin to assign you. | ليس لهذا الحساب توزيعات في أي دولة. اطلب من مدير الدولة أو مسؤول النظام تكليفك. |
| `field.dist.mode.online` | Online | متصل بالإنترنت |
| `field.dist.mode.offline` | Offline: showing what is on this phone | دون اتصال: تُعرض البيانات المحفوظة على هذا الهاتف |
| `field.dist.state.notDownloaded` | Not downloaded | غير منزَّل |
| `field.dist.state.downloading` | Downloading {done} of {total} | جارٍ التنزيل {done} من {total} |
| `field.dist.state.ready` | Ready | جاهز |
| `field.dist.state.outOfDate` | Out of date | يحتاج إلى تحديث |
| `field.dist.action.download` | Download | تنزيل |
| `field.dist.action.resume` | Resume | متابعة التنزيل |
| `field.dist.action.again` | Download again | تنزيل من جديد |
| `field.dist.action.scan` | Open scanner | فتح الماسح |
| `field.dist.status.pending` | Pending | قيد الانتظار |
| `field.dist.status.scheduled` | Scheduled | مجدول |
| `field.dist.status.closed` | Closed | مغلق |
| `field.dist.status.cancelled` | Cancelled | ملغى |
| `field.dist.staleBanner` | A downloaded list is more than {hours} hours old. Connect to the internet and download it again before handing out aid. | مضى على قائمة منزَّلة أكثر من {hours} ساعة. اتصل بالإنترنت ونزّلها من جديد قبل تسليم المساعدات. |
| `field.mode.online` | Online | متصل بالإنترنت |
| `field.mode.offline` | Offline: scans are checked against the list on this phone | دون اتصال: يتم فحص البطاقات على القائمة المحفوظة في هذا الهاتف |
| `field.scan.eyebrow` | Scanning for | المسح لصالح |
| `field.scan.heldTrustOnline` | No connection. This distribution pays from held zakat and needs a connection. Try again. | لا يوجد اتصال. يُدفع هذا التوزيع من الزكاة المحتجزة ويحتاج إلى اتصال بالإنترنت. حاول مرة أخرى. |
| `field.scan.progress` | {count} of {total} collected | تم استلام {count} من {total} |
| `field.scan.pointCamera` | Point the camera at the QR code on the card | وجّه الكاميرا إلى رمز QR على البطاقة |
| `field.scan.noCamera` | This phone cannot read QR codes with the camera. Type or paste the code from the card below. | لا يستطيع هذا الهاتف قراءة رموز QR بالكاميرا. اكتب الرمز الموجود على البطاقة أو الصقه في الحقل أدناه. |
| `field.scan.cameraDenied` | The camera could not be opened. Allow camera access for this app in the phone settings, or type the code from the card below. | تعذّر فتح الكاميرا. اسمح للتطبيق باستخدام الكاميرا من إعدادات الهاتف، أو اكتب الرمز الموجود على البطاقة في الحقل أدناه. |
| `field.scan.tokenLabel` | Card code | رمز البطاقة |
| `field.scan.tokenHint` | The code is used once to look the card up and is not saved on this phone. | يُستخدم الرمز مرة واحدة للبحث عن البطاقة ولا يُحفظ على هذا الهاتف. |
| `field.scan.lookUp` | Look up | بحث |
| `field.scan.looking` | Looking up… | جارٍ البحث… |
| `field.scan.manualLink` | No phone or lost ID? Search manually | لا يوجد هاتف أو الهوية مفقودة؟ ابحث يدويًا |
| `field.scan.yourStation` | Your station | نقطتك |
| `field.scan.noList` | This phone is offline and has no downloaded list for this distribution, so the card cannot be checked. Connect to the internet and scan again, or download the list while online. | هذا الهاتف غير متصل بالإنترنت وليس عليه قائمة منزَّلة لهذا التوزيع، لذلك لا يمكن فحص البطاقة. اتصل بالإنترنت وأعد المسح، أو نزّل القائمة وأنت متصل. |
| `field.scan.queuedNote` | Checked on this phone. The scan is saved and is sent when the phone is online. | تم الفحص على هذا الهاتف. المسح محفوظ ويُرسَل عندما يتصل الهاتف بالإنترنت. |
| `field.scan.next` | Scan next | مسح التالي |
| `field.scan.backToScanner` | Back to scanner | العودة إلى الماسح |
| `field.scan.cancel` | Cancel – wrong person | إلغاء – شخص آخر |
| `field.scan.openFamily` | Check the person | التحقق من الشخص |
| `field.scan.checkPhoto` | Check this photo from the record matches the person in front of you | تأكّد من أن الصورة في السجل تطابق الشخص الذي أمامك |
| `field.scan.householdOf` | {ref} · household of {count} | {ref} · أسرة من {count} |
| `field.scan.give` | Give: {items} | المطلوب تسليمه: {items} |
| `field.scan.checks.onList` | On this distribution’s list | ضمن قائمة هذا التوزيع |
| `field.scan.checks.idActive` | Digital ID is active | الهوية الرقمية فعّالة |
| `field.scan.checks.notCollected` | Has not collected from this distribution | لم تستلم الأسرة من هذا التوزيع |
| `field.scan.checks.zakat` | Zakat eligible (zakat-funded distribution) | مستحقة للزكاة (توزيع ممول من الزكاة) |
| `field.scan.checks.sadaqah` | Paid as sadaqah (not zakat-eligible, or a sadaqah distribution) | تُدفع كصدقة (غير مستحقة للزكاة، أو توزيع صدقة) |
| `field.scan.checks.otherStation` | Listed at {station}, not at this station | مسجّلة في {station} وليس في هذه النقطة |
| `field.scan.note.head_of_household` | Zakat: hand it to {name} (head of the family) | الزكاة: سلّمها إلى {name} (رب الأسرة) |
| `field.scan.note.guardian` | Zakat: hand it to {name} (the guardian) | الزكاة: سلّمها إلى {name} (الوصي) |
| `field.scan.note.beneficiary` | {name} is the beneficiary of this aid | المستفيد من هذه المساعدة هو {name} |
| `field.scan.kind.cash` | Cash | نقد |
| `field.scan.kind.food_parcel` | Food parcel | طرد غذائي |
| `field.scan.kind.clothing_voucher` | Clothing voucher | قسيمة ملابس |
| `field.scan.kind.hygiene_kit` | Hygiene kit | حقيبة نظافة |
| `field.scan.kind.blankets` | Blankets | بطانيات |
| `field.scan.kind.other_aid` | Other aid | مساعدة أخرى |
| `field.scan.result.on_list.title` | On the list | ضمن القائمة |
| `field.scan.result.on_list_other_station.title` | At another station | في نقطة أخرى |
| `field.scan.result.on_list_other_station.text` | {name} is listed at {station}, not at this station. A handover here needs a reason. | اسم {name} مسجّل في {station} وليس في هذه النقطة. يحتاج التسليم هنا إلى ذكر السبب. |
| `field.scan.result.not_on_list.title` | Not on the list | خارج القائمة |
| `field.scan.result.not_on_list.text` | This person is not on this distribution’s list, so nothing was handed over. To add them to the distribution, ask a Country Manager to do it in the web app. | هذا الشخص غير مدرج في قائمة هذا التوزيع، لذلك لم يُسلَّم شيء. لإضافته إلى التوزيع اطلب من مدير الدولة ذلك من تطبيق الويب. |
| `field.scan.result.already_collected.title` | Already collected | سبق أن استلمت |
| `field.scan.result.already_collected.full` | {name} ({ref}) collected from this distribution at {at} at {station} (scanned by {staff}). Nothing was logged. | استلمت أسرة {name} ({ref}) من هذا التوزيع في {at} عند {station} (قام بالمسح {staff}). لم يُسجَّل شيء. |
| `field.scan.result.already_collected.atOnly` | {name} ({ref}) collected from this distribution at {at}. Nothing was logged. | استلمت أسرة {name} ({ref}) من هذا التوزيع في {at}. لم يُسجَّل شيء. |
| `field.scan.result.already_collected.none` | {name} ({ref}) has already collected from this distribution. Nothing was logged. | سبق أن استلمت أسرة {name} ({ref}) من هذا التوزيع. لم يُسجَّل شيء. |
| `field.scan.result.already_collected.needsLead` | A second collection needs a Country Manager to approve it in the web app. | الاستلام الثاني يحتاج إلى موافقة مدير الدولة من تطبيق الويب. |
| `field.scan.result.revoked.title` | Revoked or lost ID | هوية ملغاة أو مفقودة |
| `field.scan.result.revoked.text` | This card was revoked or reported lost. Nothing was logged. Ask the family to visit the office for a new card. | هذه البطاقة ملغاة أو أُبلغ عن فقدانها. لم يُسجَّل شيء. اطلب من العائلة زيارة المكتب للحصول على بطاقة جديدة. |
| `field.scan.result.not_valid_for_distribution.title` | Not valid for this distribution | غير صالحة لهذا التوزيع |
| `field.scan.result.not_valid_for_distribution.text` | This card was issued for a different distribution, or this one is closed. Nothing was logged. Ask the family to visit the office. | صدرت هذه البطاقة لتوزيع آخر، أو أن هذا التوزيع مغلق. لم يُسجَّل شيء. اطلب من العائلة زيارة المكتب. |
| `field.scan.result.not_eligible_for_fund.title` | Not eligible for this fund | غير مستحقة لهذا الصندوق |
| `field.scan.result.not_eligible_for_fund.text` | {name} ({ref}) is on the list, but this distribution pays zakat only and they are not zakat-eligible. Nothing was logged. Ask a Country Manager if their eligibility record needs review. | أسرة {name} ({ref}) مدرجة في القائمة، لكن هذا التوزيع يدفع من الزكاة فقط وهي غير مستحقة للزكاة. لم يُسجَّل شيء. اطلب من مدير الدولة مراجعة سجل الاستحقاق إن لزم. |
| `field.scan.result.unknown_token.title` | Code not recognised | الرمز غير معروف |
| `field.scan.result.unknown_token.text` | Check that the whole QR code is in view and scan again. If it keeps failing, ask the family to visit the office. | تأكّد من ظهور رمز QR كاملًا وأعد المسح. إذا استمر الفشل فاطلب من العائلة زيارة المكتب. |
| `field.family.openedByScan` | Opened by scanning the QR code · {time} | فُتح بمسح رمز QR · {time} |
| `field.family.openedBySearch` | Opened from the manual search, no card scanned · {time} | فُتح من البحث اليدوي دون مسح بطاقة · {time} |
| `field.family.checkNote` | Check the photo matches the person in front of you before marking aid. | تأكّد من أن الصورة تطابق الشخص الذي أمامك قبل تسجيل المساعدة. |
| `field.family.photoOpen` | Open the photo | فتح الصورة |
| `field.family.photoClose` | Close | إغلاق |
| `field.family.photoMustOpen` | Open the photo and check it matches the person in front of you before confirming. | افتح الصورة وتأكّد من أنها تطابق الشخص الذي أمامك قبل التأكيد. |
| `field.family.noPhoto` | No photo in the download; check the record | لا توجد صورة في التنزيل؛ تحقّق من السجل |
| `field.family.identity` | I checked this person against their ID or the record | تحققت من هذا الشخص بمقارنته بهويته أو بالسجل |
| `field.family.identityNeeded` | Tick the box once you have checked this person against their ID or the record, then confirm. | ضع علامة في المربع بعد التحقق من هذا الشخص بمقارنته بهويته أو بالسجل، ثم أكّد. |
| `field.family.zakat` | Zakat | الزكاة |
| `field.family.zakatEligible` | Eligible | مستحقة |
| `field.family.zakatNotEligible` | Not eligible | غير مستحقة |
| `field.family.sadaqah` | Paid as sadaqah | تُدفع كصدقة |
| `field.family.today` | Today’s distribution | توزيع اليوم |
| `field.family.confirm` | Confirm handed over & log | تأكيد التسليم وتسجيله |
| `field.family.stationReason` | Why is this person collecting at this station? | لماذا يستلم هذا الشخص من هذه النقطة؟ |
| `field.family.stationReasonNeeded` | Write why this person is collecting at this station before confirming. | اكتب سبب استلام هذا الشخص من هذه النقطة قبل التأكيد. |
| `field.family.aidDenied` | Aid denied | رفض المساعدة |
| `field.family.notPresent` | Not present | غير حاضر |
| `field.family.denyReason` | Reason | السبب |
| `field.family.choose` | Choose… | اختر… |
| `field.family.confirmDenial` | Confirm denial | تأكيد الرفض |
| `field.family.cancelDeny` | Cancel | إلغاء |
| `field.family.markedAbsent` | Not present | غير حاضر |
| `field.family.markedAbsentText` | Marked at {time}. They can still collect until {date}. | سُجّل في {time}. يمكنهم الاستلام حتى {date}. |
| `field.family.markedDenied` | Aid denied | تم رفض المساعدة |
| `field.family.markedDeniedText` | Reason: {reason} · marked at {time}. | السبب: {reason} · سُجّل في {time}. |
| `field.family.markOnlineOnly` | Marking needs a connection. Nothing is handed over, so you can mark this family later. | التعليم يحتاج إلى اتصال بالإنترنت. لم يُسلَّم شيء، لذلك يمكنك تعليم هذه الأسرة لاحقًا. |
| `field.family.markFailed` | The mark was not saved. Try again. | لم يُحفظ التعليم. حاول مرة أخرى. |
| `field.family.scanNext` | Scan next family | مسح الأسرة التالية |
| `field.family.members` | Family members ({count}) | أفراد الأسرة ({count}) |
| `field.family.member` | {name} · {role} | {name} · {role} |
| `field.family.noCollector` | This family has no living head of the family on record, so the handover cannot be logged. A case worker needs to record who the head is first. | لا يوجد في سجل هذه الأسرة رب أسرة على قيد الحياة، لذلك لا يمكن تسجيل التسليم. على موظف الحالات أن يسجّل رب الأسرة أولًا. |
| `field.family.notWaiting.removed` | This family was removed from this distribution, so nothing can be handed over. Ask a Country Manager if this is a mistake. | أُزيلت هذه الأسرة من هذا التوزيع، لذلك لا يمكن تسليمها شيئًا. اسأل مدير الدولة إن كان ذلك خطأ. |
| `field.family.role.head` | Head of the family | رب الأسرة |
| `field.family.role.spouse` | Spouse | الزوج/الزوجة |
| `field.family.role.child` | Child | ابن/ابنة |
| `field.family.role.other_child` | Other child | طفل آخر |
| `field.family.role.parent` | Parent | أحد الوالدين |
| `field.family.role.sibling` | Sibling | أخ/أخت |
| `field.family.role.other_adult` | Other adult | بالغ آخر |
| `field.lookup.title` | Search manually | البحث اليدوي |
| `field.lookup.label` | Name, household reference or station | الاسم أو الرقم المرجعي للأسرة أو النقطة |
| `field.lookup.prompt` | Type at least two letters of a name, a household reference or a station name. This searches the list on this phone, so it works offline. | اكتب حرفين على الأقل من اسم، أو الرقم المرجعي للأسرة، أو اسم النقطة. يبحث هذا في القائمة المحفوظة على هذا الهاتف، لذلك يعمل دون اتصال. |
| `field.lookup.none` | No family on this phone’s list matches “{query}”. Check the spelling, or try the household reference. | لا توجد أسرة في قائمة هذا الهاتف تطابق «{query}». تحقق من الكتابة، أو جرّب الرقم المرجعي للأسرة. |
| `field.lookup.noList` | This phone has no downloaded list for this distribution, so there is nothing to search. Connect to the internet and download the list first. | ليست على هذا الهاتف قائمة منزَّلة لهذا التوزيع، لذلك لا يوجد ما يمكن البحث فيه. اتصل بالإنترنت ونزّل القائمة أولًا. |
| `field.lookup.rowSub` | {ref} · household of {count} | {ref} · أسرة من {count} |
| `field.lookup.station` | Station: {station} | النقطة: {station} |
| `field.lookup.status.waiting` | Waiting | في الانتظار |
| `field.lookup.status.collected` | Collected | استلمت |
| `field.lookup.status.denied` | Denied | مرفوضة |
| `field.lookup.status.absent` | Not present | غير حاضرة |
| `field.deny.outside_area` | Outside the distribution area | خارج منطقة التوزيع |
| `field.deny.not_enrolled` | Not enrolled in this program | غير مسجّلة في هذا البرنامج |
| `field.deny.not_zakat_eligible` | Not zakat-eligible (zakat-funded) | غير مستحقة للزكاة (تمويل زكاة) |
| `field.deny.photo_mismatch` | ID photo does not match the person | صورة الهوية لا تطابق الشخص |
| `field.deny.similar_aid_this_month` | Already received similar aid this month | سبق أن استلمت مساعدة مماثلة هذا الشهر |
| `field.deny.other` | Other | أخرى |
| `field.queue.title` | Queue | قائمة الإرسال |
| `field.queue.intro` | Handovers and denied scans saved on this phone are sent to the server whenever the phone is online. | تُرسَل عمليات التسليم وعمليات المسح المرفوضة المحفوظة على هذا الهاتف إلى الخادم كلما كان الهاتف متصلًا. |
| `field.queue.waitingTitle` | Waiting to be sent | بانتظار الإرسال |
| `field.queue.sentTitle` | Sent | أُرسلت |
| `field.queue.rejectedTitle` | Not accepted | لم تُقبل |
| `field.queue.empty` | Nothing is waiting. Everything saved on this phone has been sent. | لا شيء بانتظار الإرسال. كل ما حُفظ على هذا الهاتف قد أُرسل. |
| `field.queue.sendNow` | Send now | أرسل الآن |
| `field.queue.sending` | Sending… | جارٍ الإرسال… |
| `field.queue.resend` | Send again | أرسل مرة أخرى |
| `field.queue.ownerWaiting` | {n} handovers by {name} are waiting. {name} or a Country Manager of {country} must sign in to send them. | هناك {n} عمليات تسليم لدى {name} بانتظار الإرسال. على {name} أو على مدير الدولة في {country} تسجيل الدخول لإرسالها. |
| `field.queue.ownerWaitingOne` | 1 handover by {name} is waiting. {name} or a Country Manager of {country} must sign in to send it. | هناك تسليم واحد لدى {name} بانتظار الإرسال. على {name} أو على مدير الدولة في {country} تسجيل الدخول لإرساله. |
| `field.queue.thisCountry` | this country | هذه الدولة |
| `field.queue.unknownOwner` | another user | مستخدم آخر |
| `field.queue.kindCollection` | Handover | تسليم |
| `field.queue.kindDenial` | Denied scan | مسح مرفوض |
| `field.queue.unknownFamily` | Family not on this phone | الأسرة غير موجودة على هذا الهاتف |
| `field.queue.statusWaiting` | Waiting to be sent | بانتظار الإرسال |
| `field.queue.statusSent` | Sent | أُرسلت |
| `field.queue.statusDuplicate` | Collected twice: sent for review | استُلمت مرتين: أُرسلت للمراجعة |
| `field.queue.statusReview` | Sent: it needs a review | أُرسلت: تحتاج إلى مراجعة |
| `field.queue.statusClock` | Sent: the phone's clock differs from the server's | أُرسلت: ساعة الهاتف تختلف عن ساعة الخادم |
| `field.queue.statusRejected` | Not accepted | لم تُقبل |
| `field.queue.statusLost` | Deleted before it was sent | حُذفت قبل إرسالها |
| `field.queue.lostTitle` | Deleted before they were sent | حُذفت قبل إرسالها |
| `field.queue.lostHelp` | This phone deleted the distribution’s data before this could be sent, because the distribution is more than 14 days old or its country was locked. The server never received it. Tell a Country Manager so the handover can be recorded again. | حذف هذا الهاتف بيانات التوزيع قبل إرسال هذا العنصر، لأن التوزيع مضى عليه أكثر من 14 يومًا أو أُغلقت دولته. لم يستلمه الخادم قط. أبلغ مدير الدولة ليُسجَّل التسليم من جديد. |
| `field.queue.itemUnreadable` | This saved item cannot be read, so it can never be sent. Tell a Country Manager or System Admin. | تعذّرت قراءة هذا العنصر المحفوظ، فلا يمكن إرساله أبدًا. أبلغ مدير الدولة أو مسؤول النظام. |
| `field.queue.rejectedHelp` | When this is resolved, send it again. The handover stays saved on this phone until then. | عند معالجة السبب، أرسلها مرة أخرى. يبقى التسليم محفوظًا على هذا الهاتف حتى ذلك الحين. |
| `field.queue.reasonUnknown` | The server did not accept it (code {code}). Ask a Country Manager. | لم يقبلها الخادم (الرمز {code}). اطلب المساعدة من مدير الدولة. |
| `field.queue.offlineNote` | The phone could not reach the server. It tries again by itself, or press Send now. | تعذّر على الهاتف الوصول إلى الخادم. سيعيد المحاولة تلقائيًا، أو اضغط أرسل الآن. |
| `field.queue.batchRefused` | The server did not take the queue. {reason} | لم يقبل الخادم قائمة الإرسال. {reason} |
| `field.queue.filesWaiting` | Receipt files waiting to be uploaded: {n}. | ملفات الإيصال بانتظار الرفع: {n}. |
| `field.queue.filesRefused` | Receipt files that could not be uploaded: {n}. {reason} | ملفات إيصال تعذّر رفعها: {n}. {reason} |
| `field.queue.fileLost` | The file is no longer on this phone, so it cannot be sent. Ask a Country Manager. | الملف لم يعد موجودًا على هذا الهاتف، لذا لا يمكن إرساله. اطلب المساعدة من مدير الدولة. |
| `field.receipt.eyebrow` | Confirm receipt | تأكيد الاستلام |
| `field.receipt.declaration` | I confirm I received this aid from Third Pillar today: {amount}. | أؤكد أنني استلمت اليوم هذه المساعدة من مؤسسة Third Pillar: {amount}. |
| `field.receipt.tabSignature` | Signature | التوقيع |
| `field.receipt.tabThumbprint` | Thumbprint | بصمة الإبهام |
| `field.receipt.tabPaper` | On paper | على الورق |
| `field.receipt.signHere` | Recipient signs here with a finger, stylus or mouse | يوقّع المستلم هنا بإصبعه أو بقلم اللمس أو بالفأرة |
| `field.receipt.padLabel` | Signature area | منطقة التوقيع |
| `field.receipt.inkWaiting` | Waiting for signature | بانتظار التوقيع |
| `field.receipt.inkCaptured` | Signature captured | تم التقاط التوقيع |
| `field.receipt.clear` | Clear | مسح |
| `field.receipt.photoLabel` | Photo of inked thumbprint, or of the recipient holding their ID | صورة لبصمة الإبهام بالحبر، أو للمستلم وهو يحمل هويته |
| `field.receipt.takePhoto` | Take photo | التقاط صورة |
| `field.receipt.retakePhoto` | Take another photo | التقاط صورة أخرى |
| `field.receipt.photoWaiting` | Opens the camera on a phone | يفتح الكاميرا على الهاتف |
| `field.receipt.photoAttached` | Photo attached | تم إرفاق الصورة |
| `field.receipt.photoFailed` | The photo could not be taken or prepared. Try again, or use the signature or the paper sheet instead. | تعذّر التقاط الصورة أو تجهيزها. حاول مرة أخرى، أو استخدم التوقيع أو الورقة بدلًا منها. |
| `field.receipt.photoTooLarge` | The photo is still larger than 2 MB after shrinking it. Take it again, closer to the thumbprint or ID. | ما زالت الصورة أكبر من 2 ميغابايت بعد تصغيرها. التقطها مجددًا من مسافة أقرب إلى البصمة أو الهوية. |
| `field.receipt.paperCheck` | The recipient signed the printed sign sheet. The scanned sheet must be attached before this distribution can be closed. | وقّع المستلم على ورقة التوقيع المطبوعة. يجب إرفاق الورقة الممسوحة ضوئيًا قبل إغلاق هذا التوزيع. |
| `field.receipt.cashNeedsReceipt` | Cash needs a receipt. Take a signature or a thumbprint photo, or tick the paper sheet, then save. | تسليم النقد يحتاج إلى إيصال. التقط توقيعًا أو صورة بصمة، أو ضع علامة على الورقة، ثم احفظ. |
| `field.receipt.optionalNote` | A receipt is optional for this aid. If the family signs, add it here. | الإيصال اختياري لهذه المساعدة. إن وقّعت الأسرة فأضف التوقيع هنا. |
| `field.receipt.save` | Save confirmation | حفظ التأكيد |
| `field.receipt.saving` | Saving… | جارٍ الحفظ… |
| `field.receipt.cancel` | Cancel | إلغاء |
| `field.receipt.saveFailed` | The handover could not be saved on this phone. Free some storage space and try again. If it keeps failing, ask a Country Manager. | تعذّر حفظ التسليم على هذا الهاتف. أفرِغ بعض مساحة التخزين وحاول مرة أخرى. إذا استمر الفشل فاطلب المساعدة من مدير الدولة. |
| `field.receipt.nothingLogged` | Nothing was handed over or logged. | لم يُسلَّم شيء ولم يُسجَّل شيء. |
| `field.receipt.doneTitle` | Handover recorded | تم تسجيل التسليم |
| `field.receipt.doneLine` | {name} · {amount} · {how} · {time} · {staff} | {name} · {amount} · {how} · {time} · {staff} |
| `field.receipt.how.signature` | Signed on screen | وُقّع على الشاشة |
| `field.receipt.how.thumbprint` | Thumbprint photo | صورة بصمة الإبهام |
| `field.receipt.how.paper` | Signed on paper sheet | وُقّع على الورقة |
| `field.receipt.how.none` | No receipt | بلا إيصال |
| `field.receipt.doneOnline` | Saved to the family’s assistance history. The receipt files are uploaded when the phone is online. | حُفظ في سجل مساعدات الأسرة. تُرفع ملفات الإيصال عندما يتصل الهاتف بالإنترنت. |
| `field.receipt.doneOffline` | Saved on this phone. The handover and its receipt files are sent when the phone is online. | حُفظ على هذا الهاتف. يُرسَل التسليم وملفات إيصاله عندما يتصل الهاتف بالإنترنت. |

