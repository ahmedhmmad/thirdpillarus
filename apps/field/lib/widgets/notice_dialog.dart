import 'package:flutter/material.dart';

import '../theme.dart';

/// A message staff must be able to read to the end: it stays until they press OK. A snack bar is only for a short
/// confirmation that needs no action.
Future<void> showNotice(BuildContext context, String text) => showDialog<void>(
  context: context,
  builder: (ctx) => AlertDialog(
    backgroundColor: AppColors.surface,
    surfaceTintColor: Colors.transparent,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
    content: SingleChildScrollView(
      child: Semantics(liveRegion: true, child: Text(text)),
    ),
    actions: [
      TextButton(
        key: const Key('notice-ok'),
        onPressed: () => Navigator.pop(ctx),
        child: Text(MaterialLocalizations.of(ctx).okButtonLabel),
      ),
    ],
  ),
);
