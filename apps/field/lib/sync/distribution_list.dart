import 'dart:convert';

import 'package:drift/drift.dart';

import '../data/db.dart';
import '../scan/distribution_info.dart';
import 'manifest_verifier.dart';

/// Where a distribution's offline package stands on this phone.
enum DownloadState { notDownloaded, downloading, ready, outOfDate }

/// One row of the distributions list: the server's header and what this phone holds of it.
class DistributionEntry {
  const DistributionEntry({
    this.hasFieldPolicy = false,
    this.hasHub = false,
    this.hubGap,
    required this.header,
    required this.state,
    this.done = 0,
    this.total = 0,
    this.generatedAt,
  });

  final Map<String, dynamic> header;
  final bool hasFieldPolicy;

  /// Whether the downloaded list names a hub, and what keeps this phone from working with it.
  final bool hasHub;
  final HubGap? hubGap;
  final DownloadState state;

  /// Chunks on the phone and chunks in the package, while [state] is [DownloadState.downloading].
  final int done;
  final int total;

  /// When the package on the phone was made (server time).
  final DateTime? generatedAt;

  String get id => header['id'] as String;
  String get title => header['title'] as String? ?? '';
  String get refCode => header['refCode'] as String? ?? '';
  String get date => header['date'] as String? ?? '';
  String? get lateUntil => header['lateUntil'] as String?;
  String get status => header['status'] as String? ?? '';
  String get locationName =>
      (header['location'] as Map?)?['name'] as String? ?? '';

  DistributionEntry copyWith({DownloadState? state, int? done, int? total}) =>
      DistributionEntry(
        hasFieldPolicy: hasFieldPolicy,
        hasHub: hasHub,
        hubGap: hubGap,
        header: header,
        state: state ?? this.state,
        done: done ?? this.done,
        total: total ?? this.total,
        generatedAt: generatedAt,
      );
}

/// The distributions this phone holds, one per distribution: a package that is still downloading is shown as such even
/// when an older one is ready.
Future<Map<String, DistributionEntry>> localEntries(
  AppDatabase db, {
  required DateTime now,
  required Duration maxAge,
}) async {
  final out = <String, DistributionEntry>{};
  for (final row in await db.select(db.distributions).get()) {
    final manifest = PackageManifest.tryParse(jsonDecode(row.manifestJson));
    if (manifest == null) continue;
    final header = jsonDecode(row.headerJson) as Map<String, dynamic>;
    final generated = DateTime.tryParse(manifest.generatedAt);
    DistributionEntry entry;
    if (row.activatedAt == null) {
      final n = db.chunks.index.count();
      final q = db.selectOnly(db.chunks)
        ..addColumns([n])
        ..where(db.chunks.packageId.equals(row.packageId));
      final done = (await q.getSingle()).read(n) ?? 0;
      entry = DistributionEntry(
        header: header,
        state: DownloadState.downloading,
        done: done,
        total: manifest.chunkCount,
        generatedAt: generated,
      );
    } else {
      final old = generated != null && now.difference(generated) > maxAge;
      final package = jsonDecode(row.manifestJson) as Map;
      entry = DistributionEntry(
        header: header,
        state: old ? DownloadState.outOfDate : DownloadState.ready,
        hasFieldPolicy: package['fieldPolicy'] is Map,
        hasHub: package['hub'] is Map,
        hubGap: HubGap.of(package, now),
        generatedAt: generated,
      );
    }
    final id = manifest.distributionId;
    final have = out[id];
    if (have == null || entry.state == DownloadState.downloading) {
      out[id] = entry;
    }
  }
  return out;
}

/// The server's list with what the phone holds of each, or (offline) just what the phone holds. Only distributions
/// from today on (or whose late window has not ended) and not closed or cancelled are listed, soonest first.
List<DistributionEntry> listEntries({
  required List<Map<String, dynamic>>? remote,
  required Map<String, DistributionEntry> local,
  required DateTime now,
}) {
  final today = dayOf(now);
  final all = <DistributionEntry>[];
  if (remote == null) {
    all.addAll(local.values);
  } else {
    for (final header in remote) {
      final mine = local[header['id']];
      all.add(
        DistributionEntry(
          header: header,
          state: mine?.state ?? DownloadState.notDownloaded,
          hasFieldPolicy: mine?.hasFieldPolicy ?? false,
          hasHub: mine?.hasHub ?? false,
          hubGap: mine?.hubGap,
          done: mine?.done ?? 0,
          total: mine?.total ?? 0,
          generatedAt: mine?.generatedAt,
        ),
      );
    }
  }
  final shown = all.where((e) {
    if (e.status == 'closed' || e.status == 'cancelled') return false;
    final last = e.lateUntil != null && e.lateUntil!.compareTo(e.date) > 0
        ? e.lateUntil!
        : e.date;
    return last.compareTo(today) >= 0;
  }).toList()..sort((a, b) => a.date.compareTo(b.date));
  return shown;
}

/// Whether the entry's date is today or earlier (its late window still open), as opposed to coming up.
bool isTodayOrLate(DistributionEntry e, DateTime now) =>
    e.date.compareTo(dayOf(now)) <= 0;

/// [d] as `YYYY-MM-DD`.
String dayOf(DateTime d) =>
    '${d.year.toString().padLeft(4, '0')}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';
