import 'dart:convert';

import '../data/db.dart';
import '../l10n/app_localizations.dart';
import '../sync/hub_token.dart';

/// Why this phone cannot work with the distribution's hub, said before the first family is at the table.
enum HubGap {
  /// The list names another hub than the server does now.
  changed,

  /// This person is not on the staff list, so the hub does not take handovers from them.
  notAssigned,

  /// No phone was the hub when the list was downloaded.
  none,

  /// The permission to work with the hub ended.
  expired;

  /// Null when all is well, or when the country works without a hub.
  static HubGap? of(Map<dynamic, dynamic> manifest, DateTime now) {
    if (manifest['hubChanged'] == true) return changed;
    if (manifest['fieldPolicy']?['hubRequired'] != true) return null;
    if (manifest['hubState'] == 'not_assigned') return notAssigned;
    if (manifest['hub'] == null) return none;
    final end = hubTokenEnd(manifest['hubToken']);
    return end == null || !now.isBefore(end) ? expired : null;
  }

  String text(AppLocalizations t) => switch (this) {
    changed => t.field_hub_gap_changed,
    notAssigned => t.field_hub_gap_notAssigned,
    none => t.field_hub_gap_none,
    expired => t.field_hub_gap_expired,
  };
}

class StationInfo {
  const StationInfo({required this.id, required this.name});
  final String id;
  final String name;
}

/// The parts of a distribution's header (`FieldDistributionHeaderSchema`) the scan, family and lookup screens read.
class DistributionInfo {
  const DistributionInfo({
    this.countryId,
    required this.id,
    required this.title,
    required this.refCode,
    required this.status,
    required this.unit,
    required this.fundRule,
    required this.currency,
    required this.date,
    required this.stations,
    required this.locationName,
    this.fundingSource = 'pool',
    this.lateUntil,
    this.heldReview = false,
    this.attachments = false,
  });

  factory DistributionInfo.fromHeader(
    Map<String, dynamic> h, {
    String? countryId,
    bool heldReview = false,
    bool attachments = false,
  }) => DistributionInfo(
    countryId: countryId,
    heldReview: heldReview,
    attachments: attachments,
    id: h['id'] as String,
    title: h['title'] as String? ?? '',
    refCode: h['refCode'] as String? ?? '',
    status: h['status'] as String? ?? 'closed',
    unit: h['unit'] as String? ?? 'household',
    fundRule: h['fundRule'] as String? ?? 'zakat_and_sadaqah',
    currency: h['currency'] as String? ?? '',
    fundingSource: h['fundingSource'] as String? ?? 'pool',
    date: h['date'] as String? ?? '',
    lateUntil: h['lateUntil'] as String?,
    locationName: (h['location'] as Map?)?['name'] as String? ?? '',
    stations: [
      for (final s in (h['stations'] as List? ?? const []))
        StationInfo(
          id: (s as Map)['id'] as String,
          name: s['name'] as String? ?? '',
        ),
    ],
  );

  final String id;
  final String? countryId;
  final String title;
  final String refCode;
  final String status;
  final String unit;
  final String fundRule;
  final String currency;

  /// `pool` or `held_trust` (the package header's `fundingSource`).
  final bool heldReview;
  final bool attachments;
  bool get requiresConnection => heldTrust && !heldReview;
  final String fundingSource;
  bool get heldTrust => fundingSource == 'held_trust';
  final String date;
  final String? lateUntil;
  final String locationName;
  final List<StationInfo> stations;

  String stationName(String? stationId) {
    for (final s in stations) {
      if (s.id == stationId) return s.name;
    }
    return '';
  }

  /// The last day a family may still collect: the late window's end, or the day itself.
  String get lastDay =>
      lateUntil != null && lateUntil!.compareTo(date) > 0 ? lateUntil! : date;

  /// The header of the downloaded (activated) package of [distributionId], null when there is none. When there are
  /// several the most recently activated one counts, as in [ScanFacts.fromLocal].
  static Future<DistributionInfo?> load(
    AppDatabase db,
    String distributionId,
  ) async {
    final row = await activePackage(db, distributionId);
    return row == null
        ? null
        : DistributionInfo.fromHeader(
            jsonDecode(row.headerJson) as Map<String, dynamic>,
            attachments: jsonDecode(row.manifestJson)['attachments'] == true,
            countryId: row.countryId,
            heldReview: jsonDecode(row.manifestJson)['heldReview'] == true,
          );
  }

  static Future<DistributionRow?> activePackage(
    AppDatabase db,
    String distributionId,
  ) async {
    final rows = await (db.select(
      db.distributions,
    )..where((t) => t.activatedAt.isNotNull())).get();
    DistributionRow? best;
    for (final row in rows) {
      try {
        final header = jsonDecode(row.headerJson) as Map<String, dynamic>;
        if (header['id'] != distributionId) continue;
        if (best == null || row.activatedAt!.isAfter(best.activatedAt!)) {
          best = row;
        }
      } on Object {
        continue;
      }
    }
    return best;
  }
}
