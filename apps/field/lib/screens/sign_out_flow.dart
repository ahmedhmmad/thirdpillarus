import 'package:flutter/material.dart';

import '../app.dart';
import '../l10n/app_localizations.dart';
import '../security/wiper.dart' show Unsent;
import '../theme.dart';
import '../widgets/notice_dialog.dart';

/// Signing out deletes everything on the phone (plan call 17), so it never starts without asking, and never throws away
/// what the server has not got without saying so in words:
///
///  - nothing unsent: one confirmation, then the wipe;
///  - items or files waiting: it offers to send them first (Send and sign out); the wipe follows only once nothing is
///    unsent;
///  - something still unsent after that (no connection, a refusal, another user's records), or only refused items or unfinished registrations: a
///    second, plainly worded choice, "Delete them and sign out" or "Stay signed in". Deleting is only ever that explicit
///    choice; the default is to stay.
///
/// A hub takes nothing new from other phones meanwhile, or it would be deleted unseen; it goes on if the person stays.
///
/// (Mockup gap: dialogs in the app's own parts.)
Future<void> signOutFlow(BuildContext context, AppServices s) async {
  await s.holdHub(true);
  try {
    if (context.mounted) await _signOut(context, s);
  } finally {
    await s.holdHub(false);
  }
}

Future<void> _signOut(BuildContext context, AppServices s) async {
  await s.queue.rejectUnreadable();
  var unsent = await s.wiper.unsent();
  if (!context.mounted) return;

  if (unsent.total == 0) {
    final ok = await _ask(
      context,
      title: (t) => t.field_signOut_confirmTitle,
      body: (t) => t.field_signOut_confirmBody,
      yesKey: 'sign-out-confirm',
      yes: (t) => t.field_signOut_action,
      noKey: 'sign-out-cancel',
      no: (t) => t.field_signOut_cancel,
    );
    if (ok == true && context.mounted) await _finish(context, s, unsent);
    return;
  }

  if (unsent.canSend) {
    final send = await _ask(
      context,
      title: (t) => t.field_signOut_waitingTitle,
      body: (t) => [
        t.field_signOut_waitingBody(unsent.waiting + unsent.files),
        if (unsent.drafts > 0) t.field_signOut_discardDrafts(unsent.drafts),
      ].join('\n\n'),
      yesKey: 'sign-out-send',
      yes: (t) => t.field_signOut_sendAndSignOut,
      noKey: 'sign-out-cancel',
      no: (t) => t.field_signOut_cancel,
    );
    if (send != true || !context.mounted) return;
    await _sending(context, () => s.flushQueue(retryBlocked: true));
    unsent = await s.wiper.unsent();
    if (!context.mounted) return;
    if (unsent.total == 0) {
      await _finish(context, s, unsent);
      return;
    }
  }

  final onlyDrafts = unsent.total == unsent.drafts;
  final discard = await _ask(
    context,
    title: (t) => onlyDrafts
        ? t.field_signOut_discardDraftsTitle
        : t.field_signOut_discardTitle,
    body: (t) => [
      if (!onlyDrafts)
        t.field_signOut_discardBody(
          unsent.waiting,
          unsent.rejected,
          unsent.files,
        ),
      if (unsent.open > 0) t.field_signOut_discardOpen(unsent.open),
      if (unsent.drafts > 0) t.field_signOut_discardDrafts(unsent.drafts),
    ].join('\n\n'),
    yesKey: 'sign-out-discard',
    yes: (t) => t.field_signOut_discard,
    noKey: 'sign-out-keep',
    no: (t) => t.field_signOut_keep,
    destructive: true,
  );
  if (discard == true && context.mounted) await _finish(context, s, unsent);
}

/// The wipe, for exactly what the person was shown ([shown]). Something new in the queue since then sends them back to
/// the question instead of being deleted.
Future<void> _finish(BuildContext context, AppServices s, Unsent shown) async {
  bool? done; // null: it failed
  try {
    done = await s.signOut(expected: shown);
  } on Object {
    done = null;
  }
  if (done == true || !context.mounted) return;
  if (done == false) return signOutFlow(context, s);
  await showNotice(context, AppLocalizations.of(context).field_signOut_failed);
}

Future<void> _sending(BuildContext context, Future<void> Function() work) {
  final t = AppLocalizations.of(context);
  showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (_) => PopScope(
      canPop: false,
      child: AlertDialog(
        content: Row(
          children: [
            const SizedBox(
              width: 24,
              height: 24,
              child: CircularProgressIndicator(strokeWidth: 3),
            ),
            const SizedBox(width: 16),
            Expanded(child: Text(t.field_signOut_sending)),
          ],
        ),
      ),
    ),
  );
  return work().whenComplete(() {
    if (context.mounted) Navigator.of(context, rootNavigator: true).pop();
  });
}

Future<bool?> _ask(
  BuildContext context, {
  required String Function(AppLocalizations) title,
  required String Function(AppLocalizations) body,
  required String yesKey,
  required String Function(AppLocalizations) yes,
  required String noKey,
  required String Function(AppLocalizations) no,
  bool destructive = false,
}) {
  return showDialog<bool>(
    context: context,
    builder: (ctx) {
      final t = AppLocalizations.of(ctx);
      return AlertDialog(
        backgroundColor: AppColors.surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        title: Text(title(t)),
        titleTextStyle: Theme.of(ctx).textTheme.headlineMedium
            ?.copyWith(color: AppColors.navy),
        content: SingleChildScrollView(child: Text(body(t))),
        actions: [
          TextButton(
            key: Key(noKey),
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(no(t)),
          ),
          TextButton(
            key: Key(yesKey),
            onPressed: () => Navigator.of(ctx).pop(true),
            style: destructive
                ? TextButton.styleFrom(foregroundColor: AppColors.dangerFg)
                : null,
            child: Text(yes(t)),
          ),
        ],
      );
    },
  );
}

/// The app bar button, in the style of Refresh beside it.
class SignOutButton extends StatelessWidget {
  const SignOutButton({super.key, required this.services});

  final AppServices services;

  @override
  Widget build(BuildContext context) {
    return TextButton(
      key: const Key('sign-out'),
      onPressed: () => signOutFlow(context, services),
      style: TextButton.styleFrom(foregroundColor: AppColors.cream),
      child: Text(AppLocalizations.of(context).field_signOut_action),
    );
  }
}
