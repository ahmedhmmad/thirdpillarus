import 'dart:convert';
import 'dart:typed_data';

import 'package:drift/drift.dart';

import '../data/db.dart';
import '../l10n/app_localizations.dart';
import 'classify.dart';
import 'distribution_info.dart';

/// One aid line: what is given and how much (a package line `{kind, money: {amount, currency}}` or the scan's
/// `{kind, amount}`).
class AidItem {
  const AidItem({
    required this.kind,
    required this.amount,
    required this.currency,
    this.item,
    this.quantity,
  });

  factory AidItem.fromPackage(Map<String, dynamic> j, String fallbackCurrency) {
    final money = j['money'] as Map?;
    return AidItem(
      kind: j['kind'] as String? ?? 'other_aid',
      amount: '${money?['amount'] ?? j['amount'] ?? '0'}',
      currency: '${money?['currency'] ?? fallbackCurrency}'.trim(),
      item: j['item'] as String?,
      quantity: (j['quantity'] as num?)?.toInt(),
    );
  }

  final String kind;
  final String amount;
  final String currency;
  final String? item;
  final int? quantity;
}

/// "45.00 USD" with the whole part grouped; in Arabic the amount is isolated left to right so the currency does not
/// move (as `formatMoney` on the web).
String moneyText(String amount, String currency, {required bool arabic}) {
  final neg = amount.startsWith('-');
  final raw = neg ? amount.substring(1) : amount;
  final parts = raw.split('.');
  final whole = parts.first.replaceAllMapped(
    RegExp(r'\B(?=(\d{3})+(?!\d))'),
    (_) => ',',
  );
  final text =
      '${neg ? '-' : ''}$whole${parts.length > 1 ? '.${parts[1]}' : ''}${currency.isEmpty ? '' : ' $currency'}';
  return arabic ? '\u2066$text\u2069' : text;
}

String kindLabel(AppLocalizations t, String kind) => switch (kind) {
  'cash' => t.field_scan_kind_cash,
  'food_parcel' => t.field_scan_kind_food_parcel,
  'clothing_voucher' => t.field_scan_kind_clothing_voucher,
  'hygiene_kit' => t.field_scan_kind_hygiene_kit,
  'blankets' => t.field_scan_kind_blankets,
  _ => t.field_scan_kind_other_aid,
};

/// "Food parcel × 2 45.00 USD, Cash 20.00 USD".
String itemsText(
  AppLocalizations t,
  List<AidItem> items, {
  required bool arabic,
}) => items
    .map((i) {
      final label = i.kind == 'other_aid' && (i.item ?? '').isNotEmpty
          ? i.item!
          : kindLabel(t, i.kind);
      final qty = (i.quantity ?? 1) > 1 ? ' × ${i.quantity}' : '';
      return '$label$qty ${moneyText(i.amount, i.currency, arabic: arabic)}';
    })
    .join(', ');

class MayReceive {
  const MayReceive({required this.name, required this.note});
  final String name;

  /// `head_of_household`, `guardian` or `beneficiary`.
  final String note;
}

String? mayReceiveText(AppLocalizations t, MayReceive m) => switch (m.note) {
  'head_of_household' => t.field_scan_note_head_of_household(m.name),
  'guardian' => t.field_scan_note_guardian(m.name),
  'beneficiary' => t.field_scan_note_beneficiary(m.name),
  _ => null,
};

class PersonInfo {
  const PersonInfo({
    required this.id,
    required this.name,
    required this.role,
    required this.mayCollect,
    this.thumbnail,
  });
  final String id;
  final String name;
  final String role;
  final bool mayCollect;

  /// The small photo from the download; null when the record had none.
  final Uint8List? thumbnail;
}

/// A recipient as the screens show it: from the scan's answer when online, from the downloaded package when not. The
/// photos and the family always come from the package (the app has no other way to show a photo).
class RecipientView {
  const RecipientView({
    required this.id,
    required this.ref,
    required this.name,
    required this.size,
    required this.stationName,
    required this.fund,
    required this.mayReceive,
    required this.items,
    this.householdId,
    this.stationId,
    this.collectorId,
    this.collectorName,
    this.eligibilityId,
    this.status = 'waiting',
    this.people = const [],
  });

  /// From the answer of `POST /api/distributions/:id/scan`.
  factory RecipientView.fromOnline(
    Map<String, dynamic> j,
    DistributionInfo dist,
  ) {
    final stationName = j['stationName'] as String? ?? '';
    String? stationId;
    for (final s in dist.stations) {
      if (s.name == stationName) stationId = s.id;
    }
    final collector = j['collector'] as Map?;
    return RecipientView(
      id: j['id'] as String,
      ref: j['householdRef'] as String? ?? '',
      name: j['displayName'] as String? ?? '',
      size: (j['size'] as num?)?.toInt() ?? 0,
      stationId: stationId,
      stationName: stationName,
      fund: j['fund'] as String?,
      mayReceive: [
        for (final m in (j['mayReceive'] as List? ?? const []))
          MayReceive(
            name: (m as Map)['name'] as String? ?? '',
            note: m['note'] as String? ?? '',
          ),
      ],
      items: [
        for (final i in (j['items'] as List? ?? const []))
          AidItem.fromPackage(i as Map<String, dynamic>, dist.currency),
      ],
      collectorId: collector?['id'] as String?,
      collectorName: collector?['name'] as String?,
      status: j['status'] as String? ?? 'waiting',
    );
  }

  /// From the downloaded package; [facts] carries the status with a handover still queued on this phone counted.
  /// Null when the recipient is not in the package.
  ///
  /// [tokenHash] is the scanned card: when the package names its holder (a head or spouse card), that person is the
  /// collector shown, as the server's scan answer does.
  static Future<RecipientView?> local(
    AppDatabase db,
    DistributionInfo dist,
    String recipientId, {
    String? tokenHash,
  }) async {
    final row = await (db.select(
      db.recipients,
    )..where((t) => t.id.equals(recipientId))).getSingleOrNull();
    if (row == null) return null;
    final facts = await ScanFacts.factsForRecipient(db, dist.id, recipientId);
    final data = jsonDecode(row.dataJson) as Map<String, dynamic>;
    final people = await loadPeople(db, recipientId);
    return RecipientView._fromData(data, dist, facts, people, tokenHash);
  }

  factory RecipientView._fromData(
    Map<String, dynamic> data,
    DistributionInfo dist,
    RecipientFacts? facts,
    List<PersonInfo> people,
    String? tokenHash,
  ) {
    PersonInfo? head;
    for (final p in people) {
      if (p.role == 'head' && p.mayCollect) head ??= p;
    }
    final holderId = _holderOf(data, tokenHash);
    PersonInfo? holder;
    for (final p in people) {
      if (p.id == holderId && p.mayCollect) holder = p;
    }
    final collector = holder ?? head;
    final rule =
        facts?.fundRule ?? data['fundRule'] as String? ?? dist.fundRule;
    final eligible = facts?.eligibleForFund ?? data['eligibleForFund'] == true;
    final stationId = data['stationId'] as String?;
    return RecipientView(
      id: data['id'] as String,
      householdId: data['householdId'] as String?,
      ref: data['householdRef'] as String? ?? '',
      name: data['displayName'] as String? ?? '',
      size: (data['size'] as num?)?.toInt() ?? people.length,
      stationId: stationId,
      stationName: dist.stationName(stationId),
      fund: decideFund(rule, eligible),
      mayReceive: [
        for (final m in (data['mayReceive'] as List? ?? const []))
          MayReceive(
            name: (m as Map)['name'] as String? ?? '',
            note: m['note'] as String? ?? '',
          ),
      ],
      items: [
        for (final i
            in ((data['amount'] as Map?)?['items'] as List? ?? const []))
          AidItem.fromPackage(i as Map<String, dynamic>, dist.currency),
      ],
      collectorId: collector?.id,
      collectorName: collector?.name,
      eligibilityId: data['eligibilityId'] as String?,
      status: facts?.status ?? data['status'] as String? ?? 'waiting',
      people: people,
    );
  }

  /// The holder person the package names for [tokenHash] (a family or digital card), if any.
  static String? _holderOf(Map<String, dynamic> data, String? tokenHash) {
    if (tokenHash == null) return null;
    for (final t in (data['tokenHashes'] as List? ?? const [])) {
      final m = t as Map<String, dynamic>;
      if ((m['hash'] as String?)?.toLowerCase() == tokenHash.toLowerCase()) {
        return (m['holder'] as Map?)?['personId'] as String?;
      }
    }
    return null;
  }

  /// The people of [recipientId]'s household as downloaded, with their photos.
  static Future<List<PersonInfo>> loadPeople(
    AppDatabase db,
    String recipientId,
  ) async {
    final row = await (db.select(
      db.recipients,
    )..where((t) => t.id.equals(recipientId))).getSingleOrNull();
    if (row == null) return const [];
    final data = jsonDecode(row.dataJson) as Map<String, dynamic>;
    final meta = <String, Map<String, dynamic>>{
      for (final p in (data['people'] as List? ?? const []))
        (p as Map<String, dynamic>)['id'] as String: p,
    };
    final rows = await (db.select(
      db.people,
    )..where((t) => t.recipientId.equals(recipientId))).get();
    return [
      for (final p in rows)
        PersonInfo(
          id: p.id,
          name: p.name,
          role: meta[p.id]?['role'] as String? ?? '',
          mayCollect: meta[p.id]?['mayCollect'] != false,
          thumbnail: p.thumbnail == null || p.thumbnail!.isEmpty
              ? null
              : p.thumbnail,
        ),
    ];
  }

  /// A copy with the household of the download, when the answer of the server did not carry it.
  RecipientView withPeople(List<PersonInfo> list) => RecipientView(
    id: id,
    householdId: householdId,
    ref: ref,
    name: name,
    size: size,
    stationId: stationId,
    stationName: stationName,
    fund: fund,
    mayReceive: mayReceive,
    items: items,
    collectorId: collectorId,
    collectorName: collectorName,
    eligibilityId: eligibilityId,
    status: status,
    people: list,
  );

  final String id;
  final String? householdId;
  final String ref;
  final String name;
  final int size;
  final String? stationId;
  final String stationName;

  /// `zakat`, `sadaqah` or null (not payable).
  final String? fund;
  final List<MayReceive> mayReceive;
  final List<AidItem> items;
  final String? collectorId;
  final String? collectorName;
  final String? eligibilityId;
  final String status;
  final List<PersonInfo> people;

  /// The person who collects: the living head of the family, with the photo to check.
  PersonInfo? get collector {
    for (final p in people) {
      if (p.id == collectorId) return p;
    }
    return null;
  }
}
