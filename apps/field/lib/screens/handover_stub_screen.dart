import 'package:flutter/material.dart';

import '../handover/handover_request.dart';
import '../l10n/app_localizations.dart';
import '../theme.dart';

/// The hand-off point to Task 15: it receives the [HandoverRequest] and shows who the handover is for. The receipt,
/// the signature and the queueing of the collection are built there, replacing this screen.
class HandoverStubScreen extends StatelessWidget {
  const HandoverStubScreen({super.key, required this.request});
  final HandoverRequest request;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return Scaffold(
      appBar: AppBar(
        backgroundColor: AppColors.navy,
        foregroundColor: AppColors.cream,
        title: Text(t.field_family_confirm),
      ),
      body: Padding(
        padding: const EdgeInsets.all(20),
        child: Text(
          '${request.recipient.name} · ${request.recipient.ref}',
          style: Theme.of(context).textTheme.titleMedium,
        ),
      ),
    );
  }
}

Future<void> openHandoverStub(BuildContext context, HandoverRequest request) =>
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => HandoverStubScreen(request: request),
      ),
    );
