import 'package:flutter/material.dart';

import '../theme.dart';

enum NoticeTone { info, warn, danger }

/// A sentence staff must see, with what they can do about it as [actions].
class NoticeBanner extends StatelessWidget {
  const NoticeBanner({
    super.key,
    required this.text,
    this.tone = NoticeTone.warn,
    this.actions = const [],
  });
  final String text;
  final NoticeTone tone;
  final List<Widget> actions;

  @override
  Widget build(BuildContext context) {
    final (bg, line, fg) = switch (tone) {
      NoticeTone.info => (AppColors.infoBg, AppColors.infoBg, AppColors.infoFg),
      NoticeTone.warn => (
        AppColors.warnBg,
        AppColors.warnLine,
        AppColors.warnFg,
      ),
      NoticeTone.danger => (
        AppColors.dangerBg,
        AppColors.dangerLine,
        AppColors.dangerFg,
      ),
    };
    return Semantics(
      liveRegion: true,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 14),
        decoration: BoxDecoration(
          color: bg,
          border: Border.all(color: line),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              text,
              style: Theme.of(context).textTheme.labelLarge?.copyWith(
                color: fg,
                fontWeight: FontWeight.w700,
                fontSize: 15,
              ),
            ),
            if (actions.isNotEmpty) Wrap(spacing: 8, children: actions),
          ],
        ),
      ),
    );
  }
}
