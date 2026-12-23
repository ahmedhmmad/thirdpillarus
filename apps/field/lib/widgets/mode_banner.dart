import 'package:flutter/material.dart';

import '../l10n/app_localizations.dart';
import '../sync/connection.dart';
import '../theme.dart';

/// Says Online, Local network or Offline on every field screen (mockup gap: the mockups show no connection state, so it is
/// a strip in the app's success, information and warning tones).
class ModeBanner extends StatelessWidget {
  const ModeBanner({super.key, required this.connection});
  final ConnectionMode connection;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: connection,
    builder: (context, _) {
      final t = AppLocalizations.of(context);
      final (text, bg, fg) = switch (connection.mode) {
        FieldMode.online => (
          t.field_mode_online,
          AppColors.successStrongBg,
          AppColors.successStrongFg,
        ),
        FieldMode.localNetwork => (
          t.field_mode_localNetwork,
          AppColors.infoBg,
          AppColors.infoFg,
        ),
        FieldMode.offline => (
          t.field_mode_offline,
          AppColors.warnBg,
          AppColors.warnFg,
        ),
      };
      return Semantics(
        liveRegion: true,
        child: Container(
          key: const Key('mode-banner'),
          width: double.infinity,
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 6),
          color: bg,
          child: Text(
            text,
            style: Theme.of(context).textTheme.labelLarge?.copyWith(
              color: fg,
              fontSize: 13,
              fontWeight: FontWeight.w700,
            ),
          ),
        ),
      );
    },
  );
}
