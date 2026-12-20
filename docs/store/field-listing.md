# Third Pillar Field listing drafts

The first planned distribution is an internal Android APK. The approved display names are Third Pillar Field and الركيزة الثالثة. Support and privacy contacts remain pending. These drafts are for internal review only.

## English

**Short description**

Scan cards, check assigned lists and send saved records when connected.

**Full description**

Third Pillar Field is a work tool for authorized staff. Sign in with an organization account, choose your country and download an assigned list before leaving coverage. Scan a card or enter its code, check the matching record and save the result. The queue shows what still needs to be sent and which records need attention. Connect again to complete the transfer. The app supports English and Arabic.

**Privacy draft for legal review**

The organization uses your account, device identifier and assigned country to control access. Assigned records can include names, identification references and photos. Scans, confirmations, times, staff identifiers and requested signatures or photos are used to document activity and resolve errors. The app stores downloaded records and pending work on the phone and sends records to the organization. In local network mode, an authorized distribution phone can receive records before the server does. Only use a managed device. Report a missing phone immediately. Contact [privacy contact] to ask about access, correction, retention or deletion. Confirm the controller, legal basis, recipients, retention periods and transfer arrangements before publication.

## العربية

**وصف مختصر**

امسح البطاقات وراجع القوائم المكلّف بها وأرسل السجلات المحفوظة عند الاتصال.

**وصف كامل**

هذا التطبيق أداة عمل للموظفين المخوّلين. سجّل الدخول بحساب المؤسسة واختر البلد ونزّل القائمة المكلّف بها قبل مغادرة نطاق التغطية. امسح البطاقة أو أدخل رمزها ثم راجع السجل المطابق واحفظ النتيجة. تعرض قائمة الإرسال السجلات التي تنتظر الإرسال وتلك التي تحتاج إلى مراجعة. اتصل بالإنترنت مجددًا لإكمال الإرسال. يدعم التطبيق العربية والإنجليزية.

**مسودة الخصوصية للمراجعة القانونية**

تستخدم المؤسسة حسابك ومعرّف جهازك والبلد المكلّف به لضبط صلاحيات الوصول. قد تشمل السجلات المخصّصة لك أسماء ومعرّفات وصورًا. تُستخدم عمليات المسح والتأكيد وأوقاتها ومعرّفات الموظفين والتوقيعات أو الصور المطلوبة لتوثيق العمل ومعالجة الأخطاء. يحفظ التطبيق القوائم والأعمال المعلّقة على الهاتف ويرسل السجلات إلى المؤسسة. عند استخدام الشبكة المحلية قد يستقبل هاتف مخوّل في موقع التوزيع السجلات قبل وصولها إلى الخادم. استخدم جهازًا تديره المؤسسة وأبلغ فورًا عن فقدانه. للاستفسار عن الاطلاع على البيانات أو تصحيحها أو مدة حفظها أو حذفها تواصل مع [جهة اتصال الخصوصية]. يجب تأكيد هوية الجهة المسؤولة والأساس القانوني والمستلمين ومدد الاحتفاظ وترتيبات نقل البيانات قبل النشر.

## Review worksheet

- Support email [pending], support URL [pending], privacy URL [pending].
- Proposed rating answers for this staff workflow are no gambling, simulated violence, sexual content, advertising, public chat or purchases. Disclose camera capture and staff file uploads. Verify the final questionnaire against the release binary.
- Check the data declarations for account and device IDs, names, household information, images, signatures, activity, server logs, authentication providers and diagnostics. Verify retention, deletion, optional collection, transfers and the SDK inventory with the operator.
- Capture each supported phone size from the final build in both languages using synthetic records only. Include home, downloaded list, scan and queue. Exclude live codes, staff identities and production endpoints. Inspect at full size before attaching.

### Preview drafts

The [preview directory](previews/) contains Home and Tools in both languages, with fictitious schedules and no live accounts. These are Flutter widget renders. The tablet layout uses the phone controls across a wider screen. Check safe areas, status bars and device-specific controls on the actual targets before submission.

From `apps/field`, run `flutter test --dart-define=FIELD_STORE_PREVIEWS=true test/screens/dashboard_test.dart` to regenerate the drafts. The fixtures use 1080 x 1920 for Android and 1320 x 2868 and 2064 x 2752 for the iOS device classes. Recheck the [Apple screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/) and [Google Play asset guidance](https://support.google.com/googleplay/android-developer/answer/9866151?hl=en) before submitting.

### Data safety review

| Workflow | Proposed classification and purpose | Verify before submission |
| --- | --- | --- |
| Organization sign-in | Staff account identifiers, name and email for account access and attribution | Identity provider disclosures, retention, account deletion and recovery process |
| Phone registration | Random device ID, model, platform, OS and app version for access control and compatibility | Server access logs, retention and whether any vendor receives identifiers |
| Lists and collections | Household and collector identifiers, eligibility, timestamps, activity and recorded values for assigned work | Limit access to assigned staff. Verify treatment of sensitive and financial information in each jurisdiction. |
| Receipts | Signature image and strokes or thumbprint photo when selected. Optional family photo and document photo. | Confirm consent process, local retention, role-based access and deletion. Distinguish photos from device unlock, which uses the operating system. |
| Hub and recovery | Scoped records, staff and device IDs, checksums and approval metadata for duplicate control and retry | Check the local transfer, server transfer, removal after settlement and revocation on actual devices. |

The app manifest proposes linked app functionality data without tracking. Confirm with the operator that there are no advertising uses, cross-app tracking, analytics recipients or undeclared processors. Reconcile [Apple's privacy manifest guidance](https://developer.apple.com/documentation/bundleresources/describing-data-use-in-privacy-manifests) with the archive privacy report, including SDKs and required-reason API usage. Keep the disclosure worksheet in draft until the operator confirms the complete service-side data flow. The manifest alone cannot establish the server's handling of data.
