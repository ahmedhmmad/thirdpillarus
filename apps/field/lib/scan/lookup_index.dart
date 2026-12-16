import 'dart:convert';

import '../data/db.dart';
import 'classify.dart';
import 'distribution_info.dart';
import 'name_match.dart';

/// One downloaded family as the manual search lists it.
class LookupEntry {
  const LookupEntry({
    required this.id,
    required this.ref,
    required this.name,
    required this.size,
    required this.stationId,
    required this.stationName,
    required this.status,
    required this.haystacks,
    required this.names,
  });
  final String id;
  final String ref;
  final String name;
  final int size;
  final String stationId;
  final String stationName;

  /// `waiting`, `collected`, `denied` or `absent` (a removed family is not listed).
  final String status;
  final List<String> haystacks;

  /// The names alone (the family's and its people's), the only text a name typed in the other script is matched to.
  final List<String> names;
}

/// The recipients of a downloaded package, searchable by name (Arabic or Latin), household reference or station,
/// entirely on the phone.
class LookupIndex {
  LookupIndex(this.entries);

  final List<LookupEntry> entries;

  /// Null when no activated package of the distribution is on the phone.
  static Future<LookupIndex?> load(
    AppDatabase db,
    DistributionInfo dist,
  ) async {
    if (!await ScanFacts.hasPackage(db, dist.id)) return null;
    final facts = await ScanFacts.factsForPackage(db, dist.id);
    final rows = await db.select(db.recipients).get();
    final out = <LookupEntry>[];
    for (final r in rows) {
      final f = facts[r.id];
      if (f == null || f.status == 'removed') continue;
      final data = jsonDecode(r.dataJson) as Map<String, dynamic>;
      final station = dist.stationName(r.stationId);
      final name = data['displayName'] as String? ?? '';
      final names = [
        name,
        for (final p in (data['people'] as List? ?? const []))
          (p as Map)['name'] as String? ?? '',
      ];
      final ref = data['householdRef'] as String? ?? '';
      out.add(
        LookupEntry(
          id: r.id,
          ref: ref,
          name: name,
          size: (data['size'] as num?)?.toInt() ?? 0,
          stationId: r.stationId,
          stationName: station,
          status: f.status,
          haystacks: [...names, ref, station],
          names: names,
        ),
      );
    }
    return LookupIndex(out);
  }

  /// Families matching [query] (every word of it), same-script matches before the cross-script ones.
  List<LookupEntry> search(String query) {
    final scored = <(int, LookupEntry)>[];
    for (final e in entries) {
      final s = matchQuery(query, e.haystacks, names: e.names);
      if (s > 0) scored.add((s, e));
    }
    scored.sort((a, b) {
      final c = b.$1.compareTo(a.$1);
      return c != 0 ? c : a.$2.name.compareTo(b.$2.name);
    });
    return [for (final s in scored) s.$2];
  }
}

/// The scan result a family found by search is in: the lower half of `classifyScan`, with no card to check.
String classifyRecipient(RecipientFacts r, {String? scannedStationId}) {
  if (r.status == 'removed') return 'not_on_list';
  if (r.status == 'collected') return 'already_collected';
  if (decideFund(r.fundRule, r.eligibleForFund) == null) {
    return 'not_eligible_for_fund';
  }
  if (scannedStationId != null && scannedStationId != r.stationId) {
    return 'on_list_other_station';
  }
  return 'on_list';
}
