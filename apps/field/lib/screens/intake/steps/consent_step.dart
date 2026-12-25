import 'package:flutter/material.dart';

import '../../../intake/form.dart';
import '../../../theme.dart';
import '../../../widgets/notice_banner.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';
import 'documents_step.dart' show takeIntakePhoto;
import 'sign_screen.dart';

/// Said on every consent page while the form is too old to take consent with.
class KitOldBanner extends StatelessWidget {
  const KitOldBanner(this.ask, {super.key});
  final Ask ask;

  @override
  Widget build(BuildContext context) => NoticeBanner(
    key: const Key('consent-kit-old'),
    text: ask.t.field_intake_kitOld,
    actions: [
      TextButton(
        onPressed: () => ask.flow.services.intakeKits.refresh(
          ask.flow.kit.countryId,
          force: true,
        ),
        child: Text(ask.t.intake_formVersion_retry),
      ),
    ],
  );
}

/// The wakalah text and the privacy notice, to read aloud (WakalahForm.dc.html). Then each signer has their own page.
class ConsentStep extends StatefulWidget {
  const ConsentStep(this.ask, {super.key});
  final Ask ask;

  @override
  State<ConsentStep> createState() => _ConsentStepState();
}

class _ConsentStepState extends State<ConsentStep> {
  /// The text is shown in the other language: the family may not read that of the app.
  bool _other = false;

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = widget.ask;
    final kit = flow.kit;
    final form = flow.form;
    final arabic = isArabic(context) != _other;
    final lang = arabic ? 'ar' : 'en';
    final standing = flow.standingVersion;
    final signers = flow.signers;
    Widget words(String text, Color color) => Directionality(
      textDirection: arabic ? TextDirection.rtl : TextDirection.ltr,
      child: Text(
        text,
        locale: Locale(lang),
        style: TextStyle(
          fontFamily: arabic ? AppFonts.arabic : AppFonts.latinBody,
          fontSize: 16,
          height: 1.6,
          color: color,
        ),
      ),
    );
    return PageCards([
      if (!flow.mayConsent) KitOldBanner(widget.ask),
      if (standing != null)
        NoticeBanner(
          key: const Key('wakalah-stands'),
          tone: NoticeTone.info,
          text: t.field_intake_wakalahStands(standing),
        ),
      IntakeCard(
        title: t.field_intake_wakalahTitle,
        children: [
          if (kit.wakalahApprovedAt == null)
            NoticeBanner(
              key: const Key('wakalah-draft'),
              text: t.field_intake_wakalahDraft(kit.versions['wakalah']!),
            ),
          words(kit.wakalahText.of(lang), AppColors.ink),
          Align(
            alignment: AlignmentDirectional.centerStart,
            child: IntakeSecondary(
              key: const Key('other-language'),
              label: arabic
                  ? t.field_intake_showEnglish
                  : t.field_intake_showArabic,
              icon: Icons.translate,
              onPressed: () => setState(() => _other = !_other),
            ),
          ),
          widget.ask.group('consent.wakalahAcknowledged', '', [
            IntakeCheck(
              key: const Key('wakalah-ack'),
              value: form.wakalahAck,
              label: t.intake_consent_wakalahAck(
                standing ?? kit.versions['wakalah']!,
              ),
              onChanged: (v) => flow.consent((f) => f.wakalahAck = v),
            ),
          ]),
        ],
      ),
      Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(
          color: AppColors.navy,
          borderRadius: BorderRadius.circular(12),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              header: true,
              child: Text(
                t.intake_consent_privacyTitle,
                style: Theme.of(context).textTheme.titleMedium
                    ?.copyWith(color: AppColors.gold, fontSize: 18),
              ),
            ),
            const SizedBox(height: 8),
            words(kit.privacyNotice.of(lang), AppColors.cream),
            const SizedBox(height: 4),
            Text(
              t.intake_consent_noticeVersion(kit.versions['privacy']!),
              style: const TextStyle(fontSize: 13, color: AppColors.gold),
            ),
            const SizedBox(height: 6),
            IntakeCheck(
              key: const Key('privacy-ack'),
              value: form.privacyAck,
              label: t.intake_consent_privacyAck,
              framed: false,
              onNavy: true,
              onChanged: (v) => flow.consent((f) => f.privacyAck = v),
            ),
          ],
        ),
      ),
      if (flow.errors['consent.privacyAcknowledged'] case final key?)
        widget.ask.group('consent.privacyAcknowledged', problemText(t, key), [
          const SizedBox.shrink(),
        ]),
      IntakeCard(
        title: t.intake_consent_perPerson,
        tile: true,
        children: [
          IntakeHint(t.intake_consent_perPersonHelp),
          if (signers.isEmpty)
            NoticeBanner(text: t.field_intake_signersUnknown)
          else
            for (final s in signers)
              Text(
                [for (final p in flow.coveredBy(s)) nameInText(t, form, p)]
                    .join(isArabic(context) ? '، ' : ', '),
                style: const TextStyle(
                  fontSize: 15,
                  fontWeight: FontWeight.w600,
                  color: AppColors.ink,
                ),
              ),
        ],
      ),
    ]);
  }
}

/// One signer: what they agree to for themselves and for the minors they sign for, how, and the proof of it.
class SignerStep extends StatelessWidget {
  const SignerStep(this.ask, this.signer, {super.key});
  final Ask ask;
  final IntakePerson signer;

  List<IntakePerson> get _covered => ask.flow.coveredBy(signer);

  /// The wakalahs of this signer that are given.
  Iterable<IntakeWakalah> _given(IntakeForm f) => [
    for (final p in _covered)
      if (f.wakalah[p.key] case final w? when w.on) w,
  ];

  /// A wakalah for one more person starts as the one this signer already gives.
  void _record(IntakeForm f, IntakePerson p, bool on) {
    final like = _given(f).firstOrNull;
    final before = f.wakalah[p.key];
    if (before != null || like == null) {
      final w = f.wakalah[p.key] ??= IntakeWakalah();
      w.on = on;
      if (on && like != null) {
        w
          ..consentMethod = like.consentMethod
          ..witnessName = like.witnessName
          ..witnessName2 = like.witnessName2;
      }
      return;
    }
    f.wakalah[p.key] = IntakeWakalah.fromJson({
      ...like.toJson(),
      'scopes': [...like.scopes],
      'on': on,
    });
  }

  @override
  Widget build(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final covered = _covered;
    final minors = covered.sublist(1);
    final names = isArabic(context) ? '، ' : ', ';
    return PageCards([
      if (!flow.mayConsent) KitOldBanner(ask),
      if (flow.standingVersion case final standing?)
        NoticeBanner(
          tone: NoticeTone.info,
          text: t.field_intake_wakalahStands(standing),
        ),
      Text(
        t.field_intake_signerTitle(nameInText(t, form, signer)),
        style: Theme.of(context).textTheme.titleMedium
            ?.copyWith(color: AppColors.navy, fontSize: 20),
      ),
      if (minors.isNotEmpty)
        NoticeBanner(
          key: const Key('signs-for'),
          tone: NoticeTone.info,
          text:
              '${t.field_intake_signsFor(nameInText(t, form, signer))} '
              '${[for (final p in minors) nameInText(t, form, p)].join(names)}',
        ),
      for (final p in covered) _person(context, p),
      if (_given(form).isNotEmpty) _proof(context),
    ]);
  }

  Widget _person(BuildContext context, IntakePerson p) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final agrees = !form.unticked.contains(p.key);
    final w = form.wakalah[p.key];
    final at = 'consent.perPerson.${flow.indexOf(p)}.wakalah';
    void set(void Function(IntakeWakalah w) change, {bool typed = false}) =>
        flow.consent((f) => change(f.wakalah[p.key]!), typed: typed);
    return IntakeCard(
      key: Key('consent-${p.key}'),
      tile: p.key != signer.key,
      children: [
        IntakeCheck(
          key: Key('agrees-${p.key}'),
          value: agrees,
          label: personName(t, form, p),
          detail: p.key == signer.key
              ? t.intake_consent_agrees
              : t.intake_consent_guardian,
          onChanged: (v) => flow.consent((f) {
            f.unticked.remove(p.key);
            if (v) return;
            f.unticked.add(p.key);
            f.wakalah[p.key]?.on = false;
          }),
        ),
        if (agrees) ...[
          IntakeCheck(
            key: Key('wakalah-${p.key}'),
            value: w?.on ?? false,
            label: t.intake_wakalah_record,
            onChanged: (v) => flow.consent((f) => _record(f, p, v)),
          ),
          if (w != null && w.on) ...[
            ask.group('$at.scopes', t.intake_wakalah_scopes, [
              for (final (id, text) in wakalahScopes(t))
                IntakeCheck(
                  key: Key('scope-${p.key}-$id'),
                  value: w.scopes.contains(id),
                  label: text,
                  onChanged: (v) => set((w) {
                    w.scopes.remove(id);
                    if (v) w.scopes.add(id);
                  }),
                ),
            ], required: true),
            if (w.scopes.contains('other'))
              ask.text(
                '$at.otherProject',
                t.intake_wakalah_otherProject,
                w.otherProject,
                (v) => set((w) => w.otherProject = v, typed: true),
                required: true,
              ),
            ask.date(
              '$at.validUntil',
              t.intake_wakalah_validUntil,
              w.validUntil,
              (v) => set((w) => w.validUntil = v, typed: true),
            ),
          ],
          if (p.phone.trim().isNotEmpty) ..._messaging(context, p),
        ],
      ],
    );
  }

  List<Widget> _messaging(BuildContext context, IntakePerson p) {
    final Ask(:t, :flow) = ask;
    final lang = isArabic(context) ? 'ar' : 'en';
    final box = flow.form.messaging[p.key] ?? IntakeMessaging();
    void set(void Function(IntakeMessaging m) change) =>
        flow.consent((f) => change(f.messaging[p.key] ??= IntakeMessaging()));
    return [
      Text(
        t.intake_consent_messagingTitle,
        style: const TextStyle(
          fontSize: 15,
          fontWeight: FontWeight.w600,
          color: AppColors.ink2,
        ),
      ),
      IntakeCheck(
        key: Key('whatsapp-${p.key}'),
        value: box.whatsapp,
        label: flow.kit.whatsapp.of(lang),
        framed: false,
        onChanged: (v) => set((m) => m.whatsapp = v),
      ),
      IntakeCheck(
        key: Key('sms-${p.key}'),
        value: box.sms,
        label: flow.kit.sms.of(lang),
        framed: false,
        onChanged: (v) => set((m) => m.sms = v),
      ),
      IntakeHint(t.intake_consent_messagingHelp),
    ];
  }

  /// How the signer agrees to all of it, once.
  Widget _proof(BuildContext context) {
    final Ask(:t, :flow) = ask;
    final form = flow.form;
    final first = _covered.firstWhere((p) => form.wakalah[p.key]?.on ?? false);
    final at = 'consent.perPerson.${flow.indexOf(first)}.wakalah';
    final w = form.wakalah[first.key]!;
    void set(void Function(IntakeWakalah w) change, {bool typed = false}) =>
        flow.consent((f) => _given(f).forEach(change), typed: typed);
    final proof = flow.evidenceOf(signer.key);
    return IntakeCard(
      strong: true,
      children: [
        ask.pills(
          '$at.consentMethod',
          t.intake_wakalah_method,
          w.consentMethod,
          consentMethods(t),
          (v) => set((w) => w.consentMethod = v),
          required: true,
        ),
        if (w.consentMethod == 'verbal_witness') ...[
          ask.text(
            '$at.witnessName',
            t.intake_wakalah_witness1,
            w.witnessName,
            (v) => set((w) => w.witnessName = v, typed: true),
            required: true,
          ),
          ask.text(
            '$at.witnessName2',
            t.intake_wakalah_witness2,
            w.witnessName2,
            (v) => set((w) => w.witnessName2 = v, typed: true),
            required: true,
          ),
        ],
        if (w.consentMethod == 'signature') ...[
          if (proof == null)
            IntakeHint(t.field_intake_notSigned, key: const Key('not-signed'))
          else ...[
            IntakePreview(files: flow.services.intakeFiles, id: proof.id),
            IntakeHint(t.field_intake_signed, key: const Key('signed')),
          ],
          _wide(
            IntakePrimary(
              key: const Key('sign'),
              label: proof == null
                  ? t.field_intake_signOpen(nameInText(t, form, signer))
                  : t.field_intake_signAgain,
              onPressed: () => openSignScreen(context, flow, signer),
            ),
          ),
        ],
        if (w.consentMethod == 'thumbprint') ...[
          if (proof == null)
            IntakeHint(t.field_intake_thumbNone, key: const Key('not-signed'))
          else ...[
            IntakePreview(files: flow.services.intakeFiles, id: proof.id),
            IntakeHint(t.field_intake_thumbSaved, key: const Key('signed')),
          ],
          IntakeSecondary(
            key: const Key('thumbprint'),
            label: t.field_intake_thumbLabel,
            icon: Icons.photo_camera_outlined,
            onPressed: () => takeIntakePhoto(
              context,
              flow,
              signer.key,
              'consent_thumbprint',
            ),
          ),
        ],
      ],
    );
  }

  Widget _wide(Widget child) => SizedBox(width: double.infinity, child: child);
}
