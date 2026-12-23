import 'dart:async';
import 'dart:convert';

import 'package:crypto/crypto.dart' as crypto;
import 'package:drift/drift.dart';

import '../api/client.dart';
import '../api/errors.dart';
import '../data/db.dart';
import '../env.dart';
import 'manifest_verifier.dart';

/// The manifest could not be verified (wrong signature, wrong key, or not the package that was asked for). Nothing of
/// it is kept. The person is told "could not be verified" and who can help.
class ManifestNotVerified implements Exception {
  const ManifestNotVerified();
  @override
  String toString() => 'ManifestNotVerified';
}

/// Chunk [index] still did not match its SHA-256 after every try, or its content is not a package chunk. The chunks
/// before it stay on the phone, so the next try resumes here.
class ChunkCorrupt implements Exception {
  const ChunkCorrupt(this.index);
  final int index;
  @override
  String toString() => 'ChunkCorrupt($index)';
}

typedef DownloadProgress = void Function(int done, int total);

/// Downloads one distribution's offline package: signed manifest, chunks checked one by one, then activation.
///
/// Until activation the package is not usable: its recipients are not unpacked and no screen or the offline gate counts
/// it. A cut download keeps the verified manifest and every chunk that arrived, and the next call goes on from the first
/// missing chunk without asking the server for a new package.
class Downloader {
  Downloader({
    required this.api,
    required this.db,
    this.publicKey = Env.fieldSigningPublicKey,
    DateTime Function()? clock,
    this.chunkTimeout = const Duration(seconds: 60),
  }) : _clock = clock ?? DateTime.now;

  final ApiClient api;
  final AppDatabase db;

  /// Base64 raw Ed25519 public key that signs manifests.
  final String publicKey;
  final Duration chunkTimeout;
  final DateTime Function() _clock;

  /// A chunk whose hash does not match is fetched again this many times (so it is asked for at most 1 + this).
  static const hashRetries = 3;

  final _running = <String, Future<void>>{};

  /// Downloads the package of [distributionId] for [countryId]; [header] is the distribution's header from
  /// `GET /api/field/distributions`, kept next to the package. A download already running for the same distribution is
  /// joined, not started twice. Throws [ManifestNotVerified], [ChunkCorrupt], [ApiError] or [ApiUnreachable].
  Future<void> download(
    String distributionId, {
    required String countryId,
    required Map<String, Object?> header,
    DownloadProgress? onProgress,
    String? hubFingerprint,
  }) => _running[distributionId] ??=
      _run(
        distributionId,
        countryId,
        header,
        onProgress,
        hubFingerprint,
      ).whenComplete(() {
        // A block, not an arrow: returning the removed future itself would make whenComplete wait on itself.
        _running.remove(distributionId);
      });

  Future<void> _run(
    String distributionId,
    String countryId,
    Map<String, Object?> header,
    DownloadProgress? onProgress,
    String? hubFingerprint,
  ) async {
    final headers = {'x-country-id': countryId};
    final (row, manifest) =
        (hubFingerprint == null ? await _resume(distributionId) : null) ??
        await _fresh(distributionId, headers, header, hubFingerprint);
    headers['x-country-id'] = row.countryId ?? countryId;

    try {
      onProgress?.call(
        await _chunkCount(manifest.packageId),
        manifest.chunkCount,
      );
      for (var i = 0; i < manifest.chunkCount; i++) {
        if (await _haveGoodChunk(manifest, i)) continue;
        await _fetchChunk(manifest, i, headers);
        onProgress?.call(
          await _chunkCount(manifest.packageId),
          manifest.chunkCount,
        );
      }
    } on ApiError catch (e) {
      // The server no longer has this package (it is older than 24 hours or was never this phone's): start over next time.
      if (e.code == 'package_expired' || e.code == 'package_not_found') {
        await _discard(row.packageId);
      }
      rethrow;
    }

    await _activate(row.packageId, manifest);
    // The package is Ready from here on. Whatever the complete call answers is not a failure of the download: the marker
    // stays and it is tried again (every changes tick, every start).
    await _tryComplete(row.packageId, manifest.packageId, headers);
  }

  /// Tells the server the package is complete. True once it is acknowledged (or given up on). Never throws: offline and
  /// refusals leave `completedAt` null so the next try goes on.
  ///
  /// A package the server says is expired or gone cannot be completed, ever; retrying would repeat the same refusal
  /// for a package that is "Out of date" anyway, so that answer ends the retries (the phone downloads a new package).
  Future<bool> _tryComplete(
    String packageId,
    String serverPackageId,
    Map<String, String> headers,
  ) async {
    _unreachable = false;
    try {
      // The ordinary short online timeout: it is only a yes, and it is tried again, so it must not hold the pull for a minute.
      await api.post(
        '/api/field/packages/$serverPackageId/complete',
        headers: headers,
      );
    } on ApiUnreachable {
      _unreachable = true;
      return false;
    } on ApiError catch (e) {
      if (e.code != 'package_expired' && e.code != 'package_not_found') {
        return false;
      }
    } on Object {
      return false;
    }
    await (db.update(db.distributions)
          ..where((t) => t.packageId.equals(packageId)))
        .write(DistributionsCompanion(completedAt: Value(_clock())));
    return true;
  }

  /// The last [_tryComplete] got no answer at all (so the rest of a round would get none either).
  bool _unreachable = false;

  /// Retries `complete` for every activated package the server has not acknowledged yet. Safe to call at any time; one
  /// that cannot be reached stops the round.
  Future<void> completePending(String countryId) async {
    final rows = await (db.select(
      db.distributions,
    )..where((t) => t.activatedAt.isNotNull() & t.completedAt.isNull())).get();
    for (final row in rows) {
      final m = PackageManifest.tryParse(jsonDecode(row.manifestJson));
      if (m == null) continue;
      await _tryComplete(row.packageId, m.packageId, {
        'x-country-id': row.countryId ?? countryId,
      });
      if (_unreachable) break;
    }
  }

  /// A verified package of this distribution that was cut short, to go on with.
  Future<(DistributionRow, PackageManifest)?> _resume(
    String distributionId,
  ) async {
    final rows = await (db.select(
      db.distributions,
    )..where((t) => t.activatedAt.isNull())).get();
    (DistributionRow, PackageManifest)? found;
    for (final row in rows) {
      final manifest = PackageManifest.tryParse(jsonDecode(row.manifestJson));
      if (manifest == null || manifest.distributionId != distributionId) {
        continue;
      }
      if (!ManifestVerifier.verify(manifest, publicKey)) {
        await _discard(row.packageId);
        continue;
      }
      if (found != null) await _discard(found.$1.packageId);
      found = (row, manifest);
    }
    return found;
  }

  Future<(DistributionRow, PackageManifest)> _fresh(
    String distributionId,
    Map<String, String> headers,
    Map<String, Object?> header,
    String? hubFingerprint,
  ) async {
    final body = await api.post(
      '/api/field/distributions/$distributionId/package',
      body: {'hubFingerprint': ?hubFingerprint},
      headers: headers,
      timeout: chunkTimeout,
    );
    final manifest = PackageManifest.tryParse(body);
    if (manifest == null ||
        manifest.distributionId != distributionId ||
        manifest.chunkSha256.length != manifest.chunkCount ||
        !ManifestVerifier.verify(manifest, publicKey)) {
      throw const ManifestNotVerified();
    }
    await db
        .into(db.distributions)
        .insert(
          DistributionsCompanion.insert(
            packageId: manifest.packageId,
            countryId: Value(headers['x-country-id']!),
            headerJson: jsonEncode(header),
            manifestJson: jsonEncode(manifest.toJson()),
          ),
          mode: InsertMode.insertOrReplace,
        );
    final row = await (db.select(
      db.distributions,
    )..where((t) => t.packageId.equals(manifest.packageId))).getSingle();
    return (row, manifest);
  }

  String _sha256(List<int> bytes) => crypto.sha256.convert(bytes).toString();

  Future<int> _chunkCount(String packageId) async {
    final n = db.chunks.index.count();
    final q = db.selectOnly(db.chunks)
      ..addColumns([n])
      ..where(db.chunks.packageId.equals(packageId));
    return (await q.getSingle()).read(n) ?? 0;
  }

  Future<bool> _haveGoodChunk(PackageManifest m, int index) async {
    final row =
        await (db.select(db.chunks)..where(
              (t) => t.packageId.equals(m.packageId) & t.index.equals(index),
            ))
            .getSingleOrNull();
    if (row == null) return false;
    return _sha256(row.body) == m.chunkSha256[index].toLowerCase();
  }

  Future<void> _fetchChunk(
    PackageManifest m,
    int index,
    Map<String, String> headers,
  ) async {
    for (var attempt = 0; attempt <= hashRetries; attempt++) {
      // The bytes exactly as served: they are hashed here and stored as they are, never decoded and encoded again.
      final bytes = await api.getBytes(
        '/api/field/packages/${m.packageId}/chunks/$index',
        headers: headers,
        timeout: chunkTimeout,
      );
      final sha = _sha256(bytes);
      if (sha != m.chunkSha256[index].toLowerCase()) continue;
      await db
          .into(db.chunks)
          .insert(
            ChunksCompanion.insert(
              packageId: m.packageId,
              index: index,
              sha256: sha,
              body: bytes,
            ),
            mode: InsertMode.insertOrReplace,
          );
      return;
    }
    throw ChunkCorrupt(index);
  }

  Future<void> _discard(String packageId) => db.transaction(() async {
    await (db.delete(
      db.chunks,
    )..where((t) => t.packageId.equals(packageId))).go();
    await (db.delete(
      db.distributions,
    )..where((t) => t.packageId.equals(packageId))).go();
  });

  /// Unpacks every chunk into recipients, token hashes and people and marks the package active, all in one
  /// transaction: either the whole package is usable or none of it is. The distribution's earlier package goes in the
  /// same step.
  Future<void> _activate(String packageId, PackageManifest m) async {
    final chunkRows =
        await (db.select(db.chunks)
              ..where((t) => t.packageId.equals(packageId))
              ..orderBy([(t) => OrderingTerm.asc(t.index)]))
            .get();
    if (chunkRows.length != m.chunkCount) {
      await _discard(packageId);
      throw const ChunkCorrupt(0);
    }

    final recipients = <Map<String, dynamic>>[];
    final hubStaff = <String, String>{};
    final supervisors = <String, String>{};
    final hubApprovals = <Map<String, String>>[];
    Map<String, String>? hub;
    String? hubState;
    String? assistanceProgramId;
    var heldReview = false;
    var attachments = false;
    Map<String, bool>? policy;
    for (final c in chunkRows) {
      try {
        final chunk = jsonDecode(utf8.decode(c.body)) as Map<String, dynamic>;
        if (chunk['attachments'] == true) {
          if (c.index != 0) throw const FormatException();
          attachments = true;
        }
        if (chunk['heldReview'] == true) {
          if (c.index != 0) throw const FormatException();
          heldReview = true;
        }
        if (chunk.containsKey('assistanceProgramId')) {
          if (c.index != 0) throw const FormatException();
          assistanceProgramId = chunk['assistanceProgramId'] as String;
        }
        if (chunk.containsKey('fieldPolicy')) {
          if (c.index != 0) throw const FormatException();
          final value = chunk['fieldPolicy'] as Map;
          policy = {
            'hubRequired': value['hubRequired'] as bool,
            'supervisorPinRequired': value['supervisorPinRequired'] as bool,
          };
        }
        if (chunk.containsKey('hub')) {
          final value = chunk['hub'] as Map;
          final pin = value['fingerprint'] as String;
          if (c.index != 0 || !RegExp(r'^[a-f0-9]{64}$').hasMatch(pin)) {
            throw const FormatException();
          }
          hub = {'deviceId': value['deviceId'] as String, 'fingerprint': pin};
        }
        if (chunk.containsKey('hubState')) {
          if (c.index != 0) throw const FormatException();
          hubState = chunk['hubState'] as String;
        }
        if (chunk.containsKey('hubApprovals')) {
          if (c.index != 0) throw const FormatException();
          for (final approval in chunk['hubApprovals'] as List) {
            hubApprovals.add({
              'deviceId': approval['deviceId'] as String,
              'supervisorId': approval['supervisorId'] as String,
            });
          }
        }
        for (final key in ['hubStaff', 'supervisors']) {
          if (!chunk.containsKey(key)) continue;
          final roster = key == 'hubStaff' ? hubStaff : supervisors;
          if (c.index != 0) throw const FormatException();
          for (final member in chunk[key] as List) {
            final id = member['id'] as String;
            if (roster.containsKey(id)) throw const FormatException();
            roster[id] = member['name'] as String;
          }
        }
        for (final r in chunk['recipients'] as List) {
          final recipient = r as Map<String, dynamic>;
          // Touch what is read below now, so a malformed chunk fails before anything is written.
          recipient['id'] as String;
          recipient['stationId'] as String;
          recipients.add(recipient);
        }
      } on Object {
        // A chunk that hashes right but cannot be read will never get better: drop the package so the next download starts
        // clean, instead of resuming into the same chunks forever.
        await _discard(packageId);
        throw ChunkCorrupt(c.index);
      }
    }

    await db.transaction(() async {
      await _deleteDistributionData(m.distributionId, except: packageId);
      for (final r in recipients) {
        final id = r['id'] as String;
        await db
            .into(db.recipients)
            .insert(
              RecipientsCompanion.insert(
                id: id,
                packageId: packageId,
                stationId: r['stationId'] as String,
                dataJson: jsonEncode(r),
              ),
              mode: InsertMode.insertOrReplace,
            );
        for (final t in (r['tokenHashes'] as List? ?? const [])) {
          final token = t as Map<String, dynamic>;
          await db
              .into(db.tokenHashes)
              .insert(
                TokenHashesCompanion.insert(
                  hash: (token['hash'] as String).toLowerCase(),
                  recipientId: id,
                  kind: token['kind'] as String,
                  revoked: Value(token['revoked'] == true),
                  distributionId:
                      token['distributionId'] as String? ?? m.distributionId,
                ),
                mode: InsertMode.insertOrReplace,
              );
        }
        for (final p in (r['people'] as List? ?? const [])) {
          final person = p as Map<String, dynamic>;
          final thumb = person['thumbnail'] as String?;
          await db
              .into(db.people)
              .insert(
                PeopleCompanion.insert(
                  id: person['id'] as String,
                  recipientId: id,
                  name: person['name'] as String,
                  thumbnail: Value(
                    thumb == null
                        ? null
                        : Uint8List.fromList(base64.decode(thumb)),
                  ),
                ),
                mode: InsertMode.insertOrReplace,
              );
        }
      }
      // The raw chunks are no longer needed once they are unpacked.
      await (db.delete(
        db.chunks,
      )..where((t) => t.packageId.equals(packageId))).go();
      await (db.update(
        db.distributions,
      )..where((t) => t.packageId.equals(packageId))).write(
        DistributionsCompanion(
          activatedAt: Value(_clock()),
          manifestJson: Value(
            jsonEncode({
              ...m.toJson(),
              if (supervisors.isNotEmpty) 'supervisors': supervisors,
              if (hubApprovals.isNotEmpty) 'hubApprovals': hubApprovals,
              if (hubStaff.isNotEmpty) 'hubStaff': hubStaff,
              'hub': ?hub,
              'hubState': ?hubState,
              'fieldPolicy': ?policy,
              if (attachments) 'attachments': true,
              if (heldReview) 'heldReview': true,
              'assistanceProgramId': ?assistanceProgramId,
            }),
          ),
        ),
      );
    });
  }

  /// Removes the earlier packages of [distributionId] (all of them, or all but [except]) with everything unpacked from them.
  Future<void> _deleteDistributionData(
    String distributionId, {
    String? except,
  }) => deleteDistributionData(db, distributionId, except: except);
}

/// Deletes every downloaded distribution (all packages, recipients, token hashes, people, chunks). The queue and the files are
/// never touched.
Future<void> deleteAllDistributionData(AppDatabase db) async {
  final ids = <String>{};
  for (final row in await db.select(db.distributions).get()) {
    final manifest = PackageManifest.tryParse(jsonDecode(row.manifestJson));
    if (manifest != null) ids.add(manifest.distributionId);
  }
  for (final id in ids) {
    await deleteDistributionData(db, id);
  }
  // rows whose manifest could not be read go too
  await db.transaction(() async {
    await db.delete(db.tokenHashes).go();
    await db.delete(db.people).go();
    await db.delete(db.recipients).go();
    await db.delete(db.chunks).go();
    await db.delete(db.distributions).go();
  });
}

/// Deletes the packages of [distributionId] (all, or all but [except]): recipients, their token hashes and people,
/// chunks and the package row. The queue of handovers and the files are never touched.
Future<void> deleteDistributionData(
  AppDatabase db,
  String distributionId, {
  String? except,
}) async {
  if (except == null) {
    // The whole distribution goes, and what this phone remembered of its hub with it.
    await db.setHubUsed(distributionId, used: false);
    await db.clearHubBypass(distributionId);
  }
  final packages = <String>[];
  for (final row in await db.select(db.distributions).get()) {
    final manifest = PackageManifest.tryParse(jsonDecode(row.manifestJson));
    if (manifest?.distributionId == distributionId && row.packageId != except) {
      packages.add(row.packageId);
    }
  }
  if (packages.isEmpty) return;
  final recipientIds = db.selectOnly(db.recipients)
    ..addColumns([db.recipients.id])
    ..where(db.recipients.packageId.isIn(packages));
  await (db.delete(
    db.tokenHashes,
  )..where((t) => t.recipientId.isInQuery(recipientIds))).go();
  await (db.delete(
    db.people,
  )..where((t) => t.recipientId.isInQuery(recipientIds))).go();
  await (db.delete(
    db.recipients,
  )..where((t) => t.packageId.isIn(packages))).go();
  await (db.delete(db.chunks)..where((t) => t.packageId.isIn(packages))).go();
  await (db.delete(
    db.distributions,
  )..where((t) => t.packageId.isIn(packages))).go();
}
