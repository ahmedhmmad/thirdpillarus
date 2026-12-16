import 'package:flutter/material.dart';

import '../l10n/app_localizations.dart';
import '../sync/connection.dart';
import '../theme.dart';

/// Says Online or Offline on every field screen (mockup gap: the mockups show no connection state, so it is a strip in
/// the app's success and warning tones). Unknown (nothing asked yet) reads as offline: the phone then works from its
/// own list.
class ModeBanner extends StatelessWidget {
  const ModeBanner({super.key, required this.connection});
  final ConnectionMode connection;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: connection,
    builder: (context, _) {
      final t = AppLocalizations.of(context);
      final online = connection.online == true;
      return Semantics(
        liveRegion: true,
        child: Container(
          key: const Key('mode-banner'),
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 6),
          color: online ? AppColors.successStrongBg : AppColors.warnBg,
          child: Text(
            online ? t.field_mode_online : t.field_mode_offline,
            style: Theme.of(context).textTheme.labelLarge?.copyWith(
              color: online ? AppColors.successStrongFg : AppColors.warnFg,
              fontSize: 13,
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
      );
    },
  );
}
