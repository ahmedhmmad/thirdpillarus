import 'package:flutter/material.dart';

import '../api/errors.dart';
import '../auth/sign_in.dart';
import '../l10n/app_localizations.dart';
import '../sync/queue_recovery.dart' show RecoveryOutcome;
import '../theme.dart';
import '../widgets/notice_banner.dart';
import '../widgets/notice_dialog.dart';

/// The web Login screen for a phone: its navy brand pane becomes a band across the top and its cream form pane sits
/// below (the mockup shows no phone sign-in; this is the gap the rulings list).
class SignInScreen extends StatefulWidget {
  const SignInScreen({
    super.key,
    required this.onSignIn,
    this.onLanguage,
    this.hasPending,
    this.lost,
    this.changes,
    this.onRecover,
  });
  final Future<void> Function(String)? onLanguage;
  final Future<bool> Function()? hasPending;

  /// How many saved records were deleted unsent. Said here because someone whose only country is locked cannot sign in, so
  /// cannot reach the queue screen.
  final Future<int> Function()? lost;

  /// Says when to read [hasPending] and [lost] again.
  final Listenable? changes;
  final Future<RecoveryOutcome> Function()? onRecover;

  /// Runs the sign-in. Throws what [SignIn.run] throws; this screen turns each into words.
  final Future<void> Function() onSignIn;

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  bool _busy = false;
  Object? _error;
  late Future<bool>? _pending = widget.hasPending?.call();
  late Future<int>? _lost = widget.lost?.call();

  @override
  void initState() {
    super.initState();
    widget.changes?.addListener(_read);
  }

  @override
  void didUpdateWidget(SignInScreen old) {
    super.didUpdateWidget(old);
    if (old.changes == widget.changes) return;
    old.changes?.removeListener(_read);
    widget.changes?.addListener(_read);
  }

  @override
  void dispose() {
    widget.changes?.removeListener(_read);
    super.dispose();
  }

  void _read() => setState(() {
    _pending = widget.hasPending?.call();
    _lost = widget.lost?.call();
  });

  Future<void> _recover() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    var done = const RecoveryOutcome();
    try {
      done = await widget.onRecover!();
    } on SignInCancelled {
      return;
    } on Object {
      // Never display a server response or a beneficiary record in recovery.
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _pending = widget.hasPending?.call();
        });
      }
    }
    if (!mounted) return;
    final t = AppLocalizations.of(context);
    await showNotice(
      context,
      [
        if (!done.ok)
          t.field_signin_recoveryFailed
        else if (done.sent || done.open == 0)
          t.field_signin_recovered,
        if (done.open > 0) t.field_signin_recoveryOpen(done.open),
      ].join('\n\n'),
    );
  }

  Future<void> _run() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onSignIn();
    } on SignInCancelled {
      // Closed the Cognito page: nothing to say.
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final arabic = Localizations.localeOf(context).languageCode == 'ar';
    final error = _error;

    return Scaffold(
      backgroundColor: AppColors.cream,
      body: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          // The brand pane, as a band.
          Container(
            color: AppColors.navy,
            child: SafeArea(
              bottom: false,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 24),
                child: ExcludeSemantics(
                  child: Image.asset(
                    'assets/brand/logo-352.webp',
                    width: 200,
                    height: 200,
                    fit: BoxFit.contain,
                  ),
                ),
              ),
            ),
          ),
          Expanded(
            child: SafeArea(
              top: false,
              child: SingleChildScrollView(
                padding: const EdgeInsets.fromLTRB(24, 32, 24, 24),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      arabic
                          ? t.field_signin_eyebrow
                          : t.field_signin_eyebrow.toUpperCase(),
                      style: TextStyle(
                        fontFamily: arabic ? AppFonts.arabic : AppFonts.label,
                        fontSize: 13,
                        fontWeight: arabic ? FontWeight.w600 : FontWeight.w500,
                        letterSpacing: arabic ? 0 : 13 * 0.12,
                        color: AppColors.brass,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      t.field_signin_title,
                      style: theme.textTheme.headlineLarge?.copyWith(
                        color: AppColors.navy,
                      ),
                    ),
                    const SizedBox(height: 20),
                    FutureBuilder<int>(
                      future: _lost,
                      builder: (_, state) {
                        final n = state.data ?? 0;
                        if (n == 0) return const SizedBox.shrink();
                        return Padding(
                          padding: const EdgeInsets.only(bottom: 20),
                          child: NoticeBanner(
                            key: const Key('sign-in-lost'),
                            tone: NoticeTone.danger,
                            text: n == 1
                                ? t.field_deviceBlocked_lostOne
                                : t.field_deviceBlocked_lost(n),
                          ),
                        );
                      },
                    ),
                    if (error != null) ...[
                      Semantics(
                        liveRegion: true,
                        child: Container(
                          key: const Key('sign-in-error'),
                          padding: const EdgeInsets.symmetric(
                            vertical: 10,
                            horizontal: 14,
                          ),
                          decoration: BoxDecoration(
                            color: AppColors.dangerBg,
                            border: Border.all(color: AppColors.dangerLine),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Text(
                            error is _LanguageNotSaved
                                ? t.field_home_languageError
                                : signInErrorText(t, error),
                            style: theme.textTheme.labelLarge?.copyWith(
                              color: AppColors.dangerFg,
                              fontWeight: FontWeight.w700,
                              fontSize: 15,
                            ),
                          ),
                        ),
                      ),
                      const SizedBox(height: 20),
                    ],
                    FilledButton(
                      onPressed: _busy ? null : _run,
                      style: FilledButton.styleFrom(
                        minimumSize: const Size.fromHeight(52),
                        backgroundColor: AppColors.navy,
                        foregroundColor: AppColors.cream,
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(8),
                        ),
                        textStyle: theme.textTheme.titleMedium,
                      ),
                      child: Text(
                        _busy
                            ? t.field_signin_signingIn
                            : t.field_signin_button,
                      ),
                    ),
                    if (widget.onLanguage != null)
                      TextButton.icon(
                        onPressed: _busy
                            ? null
                            : () async {
                                setState(() {
                                  _busy = true;
                                  _error = null;
                                });
                                try {
                                  await widget.onLanguage!(
                                    arabic ? 'en' : 'ar',
                                  );
                                } on Object {
                                  if (mounted) {
                                    setState(
                                      () => _error = const _LanguageNotSaved(),
                                    );
                                  }
                                } finally {
                                  if (mounted) setState(() => _busy = false);
                                }
                              },
                        icon: const Icon(Icons.language),
                        label: Text(
                          arabic ? t.field_home_english : t.field_home_arabic,
                          style: const TextStyle(fontFamily: AppFonts.arabic),
                        ),
                      ),
                    if (widget.onRecover != null)
                      FutureBuilder<bool>(
                        future: _pending,
                        builder: (_, state) => state.data == true
                            ? TextButton.icon(
                                style: TextButton.styleFrom(
                                  minimumSize: const Size.fromHeight(48),
                                ),
                                onPressed: _busy ? null : _recover,
                                icon: const Icon(Icons.cloud_upload_outlined),
                                label: Text(t.field_signin_recover),
                              )
                            : const SizedBox.shrink(),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _LanguageNotSaved {
  const _LanguageNotSaved();
}

/// Why a sign-in failed, in the user's language.
String signInErrorText(AppLocalizations t, Object e) {
  if (e is NotConfigured) return t.field_signin_notConfigured;
  if (e is ApiError) {
    final known = knownErrorText(t, e);
    if (known != null) return known;
    if (e.status == 403) return t.field_signin_notAllowed;
  }
  return t.field_signin_failed;
}
