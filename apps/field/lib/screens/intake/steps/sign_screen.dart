import 'package:flutter/material.dart';

import '../../../intake/flow.dart';
import '../../../intake/form.dart';
import '../../../l10n/app_localizations.dart';
import '../../../theme.dart';
import '../../../widgets/latin_digits.dart';
import '../../../widgets/notice_banner.dart';
import '../../../widgets/signature_pad.dart';
import '../../../intake/intake_files.dart';
import '../ask.dart';
import '../parts.dart';
import '../words.dart';

Future<void> openSignScreen(
  BuildContext context,
  IntakeFlow flow,
  IntakePerson signer,
) => Navigator.of(context).push(
  MaterialPageRoute<void>(
    fullscreenDialog: true,
    builder: (_) => SignScreen(flow: flow, signer: signer),
  ),
);

/// The page the family member holds: what the signature is for, and the pad (SignatureFlow.dc.html). Nothing else of the
/// registration can be reached from it.
class SignScreen extends StatefulWidget {
  const SignScreen({super.key, required this.flow, required this.signer});
  final IntakeFlow flow;
  final IntakePerson signer;

  @override
  State<SignScreen> createState() => _SignScreenState();
}

class _SignScreenState extends State<SignScreen> {
  final _pad = SignaturePadController();
  bool _saving = false;
  String? _wrong;

  @override
  void dispose() {
    _pad.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final t = AppLocalizations.of(context);
    setState(() {
      _saving = true;
      _wrong = null;
    });
    try {
      final data = await _pad.export();
      await widget.flow.sign(widget.signer.key, data.png, data.strokesJson);
      // Also when consent cannot be taken now. The page behind says why, maybe already in a dialog over this one: that stays.
      if (mounted) {
        Navigator.of(context).removeRoute(ModalRoute.of(context)!);
      }
    } on IntakeFilesFull {
      _wrong = t.field_intake_filesFull(maxIntakeFiles);
    } on IntakeDraftClosed {
      _wrong = t.field_intake_gone;
    } on Object {
      _wrong = t.field_intake_saveFailed;
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final flow = widget.flow;
    final form = flow.form;
    final name = nameInText(t, form, widget.signer);
    return Scaffold(
      backgroundColor: AppColors.page,
      body: SafeArea(
        child: Column(
          children: [
            IntakeHeader(
              title: t.field_intake_signerTitle(name),
              over: t.intake_wakalah_methods_signature,
              onBack: _saving ? null : () => Navigator.of(context).pop(),
              backLabel: t.field_intake_back,
            ),
            Expanded(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: PageCards([
                  IntakeCard(
                    title: t.field_intake_signFor,
                    children: [
                      for (final p in flow.coveredBy(widget.signer))
                        if (form.wakalah[p.key] case final w? when w.on)
                          _terms(t, p, w),
                    ],
                  ),
                  Text(
                    t.field_intake_signHere(name),
                    style: const TextStyle(
                      fontSize: 16,
                      fontWeight: FontWeight.w600,
                      color: AppColors.ink2,
                    ),
                  ),
                  SignaturePad(
                    controller: _pad,
                    semanticLabel: t.field_intake_signHere(name),
                    height: 220,
                  ),
                  if (_wrong != null)
                    NoticeBanner(tone: NoticeTone.danger, text: _wrong!),
                ]),
              ),
            ),
            Container(
              color: AppColors.surface,
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 10),
              child: ListenableBuilder(
                listenable: _pad,
                builder: (context, _) => Row(
                  children: [
                    Expanded(
                      flex: 2,
                      child: IntakeSecondary(
                        key: const Key('sign-clear'),
                        label: t.field_receipt_clear,
                        onPressed: _saving ? null : _pad.clear,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      flex: 3,
                      child: IntakePrimary(
                        key: const Key('sign-save'),
                        label: t.field_intake_signSave,
                        onPressed: _pad.hasInk && !_saving ? _save : null,
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _terms(AppLocalizations t, IntakePerson p, IntakeWakalah w) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(
        personName(t, widget.flow.form, p),
        style: const TextStyle(
          fontSize: 16,
          fontWeight: FontWeight.w700,
          color: AppColors.ink,
        ),
      ),
      IntakeHint(
        [
          for (final (id, text) in wakalahScopes(t))
            if (w.scopes.contains(id))
              id == 'other' && w.otherProject.trim().isNotEmpty
                  ? w.otherProject.trim()
                  : text,
          w.validUntil.isEmpty
              ? t.field_intake_signNoEnd
              : t.field_intake_signUntil(isolatedDate(w.validUntil)),
        ].join(isArabic(context) ? '، ' : ', '),
      ),
    ],
  );
}
