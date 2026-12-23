import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';

import '../app.dart';
import '../auth/session.dart';
import '../data/db.dart';
import '../l10n/app_localizations.dart';
import '../scan/distribution_info.dart';
import '../scan/recipient_view.dart';
import '../util/uuid.dart';
import '../widgets/latin_digits.dart';

Future<String?> assistanceProgram(AppDatabase db, String distribution) async {
  final row = await DistributionInfo.activePackage(db, distribution);
  if (row == null) return null;
  return jsonDecode(row.manifestJson)['assistanceProgramId'] as String?;
}

bool validFieldAmount(String value, String currency) {
  final places = currency == 'JOD' ? 3 : 2;
  if (!RegExp(r'^[0-9]{1,12}(\.[0-9]{1,3})?$').hasMatch(value)) return false;
  final parts = value.split('.');
  final decimals = parts.length == 2 ? parts.last : '';
  if (decimals.length > places) return false;
  final minor = int.parse(parts.first + decimals.padRight(places, '0'));
  return minor > 0 && minor <= 10000000000000;
}

class AssistanceScreen extends StatefulWidget {
  const AssistanceScreen({
    super.key,
    required this.services,
    required this.session,
    required this.dist,
    required this.recipient,
    required this.programId,
  });
  final AppServices services;
  final Session session;
  final DistributionInfo dist;
  final RecipientView recipient;
  final String programId;
  @override
  State<AssistanceScreen> createState() => _AssistanceScreenState();
}

class _AssistanceScreenState extends State<AssistanceScreen> {
  final _id = uuidV4();
  final _amount = TextEditingController();
  final _item = TextEditingController();
  final _quantity = TextEditingController();
  final _other = TextEditingController();
  String? _person, _collector, _type, _method, _fund, _error;
  bool _saving = false;

  @override
  void dispose() {
    for (final controller in [_amount, _item, _quantity, _other]) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    if (_saving) return;
    final t = AppLocalizations.of(context);
    final dist = widget.dist;
    final amount = _amount.text.trim();
    final quantity = int.tryParse(_quantity.text.trim(), radix: 10);
    if (_person == null ||
        _collector == null ||
        _type == null ||
        _method == null ||
        _fund == null ||
        !validFieldAmount(amount, dist.currency) ||
        (_type == 'other' && _other.text.trim().isEmpty) ||
        (_method == 'in_kind' &&
            (_item.text.trim().isEmpty ||
                quantity == null ||
                quantity < 1 ||
                quantity > 100000))) {
      setState(() => _error = t.field_assistanceLog_invalid);
      return;
    }
    setState(() => _saving = true);
    final services = widget.services;
    final now = services.clock().toLocal();
    final session = widget.session;
    final payload = jsonEncode({
      'type': 'assistance',
      'distributionId': dist.id,
      'countryId': session.countryId,
      'countryCode': session.countryCode,
      'staffName': session.name,
      'assistance': {
        'id': _id,
        'recipientId': widget.recipient.id,
        'deviceTime': now.toUtc().toIso8601String(),
        'event': {
          'personId': _person,
          'collectedByPersonId': _collector,
          'programId': widget.programId,
          'eventDate': now.toIso8601String().substring(0, 10),
          'fund': _fund,
          'fundingSource': 'pool',
          'type': _type,
          'method': _method,
          'money': {'amount': amount, 'currency': dist.currency},
          if (_type == 'other') 'typeOther': _other.text.trim(),
          if (_method == 'in_kind') ...{
            'item': _item.text.trim(),
            'quantity': quantity,
          },
        },
      },
    });
    try {
      await services.db.transaction(() async {
        final current = await services.db.currentSession();
        if (current == null ||
            current.userId != session.userId ||
            current.countryId != session.countryId ||
            dist.heldTrust ||
            await assistanceProgram(services.db, dist.id) != widget.programId) {
          throw StateError('Distribution or session changed');
        }
        await services.db.enqueue(
          payloadJson: payload,
          ownerUserId: session.userId,
        );
      });
    } on Object {
      if (mounted) {
        setState(() {
          _saving = false;
          _error = t.field_assistanceLog_failed;
        });
      }
      return;
    }
    unawaited(services.flushQueue());
    if (!mounted) return;
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(t.field_assistanceLog_saved)));
    Navigator.pop(context);
  }

  Widget _select(
    String label,
    Map<String, String> choices,
    void Function(String?) change,
  ) => DropdownButtonFormField<String>(
    isExpanded: true,
    decoration: InputDecoration(labelText: label),
    items: [
      for (final e in choices.entries)
        DropdownMenuItem(value: e.key, child: Text(e.value)),
    ],
    onChanged: (value) => setState(() => change(value)),
  );

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final people = widget.recipient.people;
    return Scaffold(
      appBar: AppBar(title: Text(t.field_assistanceLog_title)),
      body: SafeArea(
        child: AbsorbPointer(
          absorbing: _saving,
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Text(
                widget.dist.title,
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 8),
              Text(t.field_assistanceLog_hint),
              _select(t.field_assistanceLog_person, {
                for (final p in people) p.id: p.name,
              }, (v) => _person = v),
              _select(t.field_assistanceLog_collector, {
                for (final p in people)
                  if (p.mayCollect) p.id: p.name,
              }, (v) => _collector = v),
              _select(t.field_assistanceLog_category, {
                'monthly_cash': t.field_assistanceLog_monthly_cash,
                'food_parcel': t.field_assistanceLog_food_parcel,
                'rent': t.field_assistanceLog_rent,
                'sponsorship_stipend':
                    t.field_assistanceLog_sponsorship_stipend,
                'medical': t.field_assistanceLog_medical,
                'education': t.field_assistanceLog_education,
                'winter_kit': t.field_assistanceLog_winter_kit,
                'other': t.field_deny_other,
              }, (v) => _type = v),
              if (_type == 'other')
                TextField(
                  controller: _other,
                  maxLength: 200,
                  decoration: InputDecoration(
                    labelText: t.field_assistanceLog_other,
                  ),
                ),
              _select(t.field_assistanceLog_method, {
                'cash': t.field_scan_kind_cash,
                'mobile_wallet': t.field_assistanceLog_mobile_wallet,
                'bank_transfer': t.field_assistanceLog_bank_transfer,
                'voucher': t.field_assistanceLog_voucher,
                'in_kind': t.field_assistanceLog_in_kind,
              }, (v) => _method = v),
              if (_method == 'in_kind') ...[
                TextField(
                  controller: _item,
                  maxLength: 200,
                  decoration: InputDecoration(
                    labelText: t.field_assistanceLog_item,
                  ),
                ),
                TextField(
                  controller: _quantity,
                  keyboardType: TextInputType.number,
                  inputFormatters: const [LatinDigits()],
                  textDirection: TextDirection.ltr,
                  decoration: InputDecoration(
                    labelText: t.field_assistanceLog_quantity,
                  ),
                ),
              ],
              _select(t.field_assistanceLog_fund, {
                'sadaqah': t.field_assistanceLog_sadaqah,
                'zakat': t.field_family_zakat,
              }, (v) => _fund = v),
              TextField(
                controller: _amount,
                keyboardType: const TextInputType.numberWithOptions(
                  decimal: true,
                ),
                inputFormatters: const [LatinDigits()],
                textDirection: TextDirection.ltr,
                decoration: InputDecoration(
                  labelText: t.field_assistanceLog_amount,
                  suffixText: widget.dist.currency,
                ),
              ),
              const SizedBox(height: 16),
              if (_error != null)
                Semantics(
                  liveRegion: true,
                  child: Text(
                    _error!,
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
              FilledButton(
                onPressed: _saving ? null : _save,
                style: FilledButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                ),
                child: Text(t.field_assistanceLog_save),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
