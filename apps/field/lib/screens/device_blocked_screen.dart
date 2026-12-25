import 'package:flutter/material.dart';

import '../api/errors.dart';
import '../app.dart';
import '../l10n/app_localizations.dart';
import '../security/wiper.dart';
import '../theme.dart';

/// A revoked phone (403 `device_revoked`) or one ordered wiped (410 `device_wipe`), plan calls 11 and 17. On opening it
/// sends what the phone can still send (the server takes a revoked phone's waiting records as `needs_review`), then
/// deletes everything and tells the server, and says why, who to ask and how many saved records could not be sent. (Mockup
/// gap: built from the app's own parts, like the Update required screen.)
class DeviceBlockedScreen extends StatefulWidget {
  const DeviceBlockedScreen({
    super.key,
    required this.error,
    required this.services,
  });

  final ApiError error;
  final AppServices services;

  @override
  State<DeviceBlockedScreen> createState() => _DeviceBlockedScreenState();
}

class _DeviceBlockedScreenState extends State<DeviceBlockedScreen> {
  WipeReport? _report;
  bool _failed = false;

  @override
  void initState() {
    super.initState();
    _run();
  }

  Future<void> _run() async {
    final reason = widget.error.code == 'device_wipe'
        ? WipeReason.deviceWipe
        : WipeReason.deviceRevoked;
    try {
      final report = await widget.services.wipeDevice(reason);
      if (mounted) setState(() => _report = report);
    } on Object {
      if (mounted) setState(() => _failed = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final report = _report;
    final working = report == null && !_failed;
    final note = TextStyle(
      color: AppColors.slate,
      fontSize: theme.textTheme.bodyMedium?.fontSize,
    );
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.phonelink_erase, size: 48),
                const SizedBox(height: 16),
                Text(
                  t.field_deviceBlocked_title,
                  textAlign: TextAlign.center,
                  style: theme.textTheme.headlineMedium,
                ),
                const SizedBox(height: 8),
                Text(
                  errorText(context, widget.error),
                  key: const Key('blocked-why'),
                  textAlign: TextAlign.center,
                ),
                const SizedBox(height: 16),
                if (working) ...[
                  const LinearProgressIndicator(),
                  const SizedBox(height: 8),
                  Text(
                    t.field_deviceBlocked_wiping,
                    key: const Key('blocked-wiping'),
                    textAlign: TextAlign.center,
                    style: note,
                  ),
                ],
                if (_failed)
                  Text(
                    t.field_deviceBlocked_failed,
                    key: const Key('blocked-failed'),
                    textAlign: TextAlign.center,
                    style: note.copyWith(
                      color: AppColors.dangerFg,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                if (report != null) ...[
                  Text(
                    t.field_deviceBlocked_wiped,
                    key: const Key('blocked-wiped'),
                    textAlign: TextAlign.center,
                    style: note.copyWith(fontWeight: FontWeight.w700),
                  ),
                  if (report.lost > 0) ...[
                    const SizedBox(height: 12),
                    Text(
                      report.lost == 1
                          ? t.field_deviceBlocked_lostOne
                          : t.field_deviceBlocked_lost(report.lost),
                      key: const Key('blocked-lost'),
                      textAlign: TextAlign.center,
                      style: note.copyWith(
                        color: AppColors.dangerFg,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ],
                  const SizedBox(height: 16),
                  FilledButton(
                    key: const Key('blocked-start-again'),
                    onPressed: () {
                      // Nothing of the phone is left: back to sign-in, as after signing out.
                      widget.services.signals.clear();
                      widget.services.signedOut.value++;
                    },
                    child: Text(t.field_deviceBlocked_startAgain),
                  ),
                  if (!report.confirmed) ...[
                    const SizedBox(height: 12),
                    Text(
                      t.field_deviceBlocked_notConfirmed,
                      key: const Key('blocked-unconfirmed'),
                      textAlign: TextAlign.center,
                      style: note,
                    ),
                  ],
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
