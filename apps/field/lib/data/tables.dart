import 'package:drift/drift.dart';

/// Where a queued handover stands. Stored as its name.
enum QueueStatus {
  waiting,
  sent,
  rejected,

  /// Deleted from this phone before it could be sent (its distribution was wiped by the 14-day rule or a lockdown). Only
  /// the facts needed to say so are kept; the server never received it.
  lost,
}

/// Where a receipt file stands on its way to the server (see [Files]). Stored as its name.
enum FileStatus {
  /// Written before the handover was posted, and the outcome is not recorded (the phone got no answer on a held-trust
  /// distribution, or the app stopped, or the bookkeeping failed). The server may or may not hold the handover. The
  /// uploader resolves it: presign; success means the server has it (upload, now `ready`); 409 `file_not_expected` means
  /// it does not (delete the row and the file, unless the handover is still in [Attempts]: then it is asked again later).
  /// A retry with the same UUID resolves it too.
  unconfirmed,

  /// Its handover is still in the queue: the server has not heard of the file, so it cannot be presigned yet.
  pendingHandover,

  /// The server has the handover (posted online, or the queue sent it): presign, PUT, complete.
  ready,

  /// The server accepted it (`complete` answered, or 409 `file_already_uploaded`).
  uploaded,

  /// The server answered 403 or another refusal about who is sending (`queue_owner_only`, `permission_denied`): not asked
  /// again until something that can change the answer happens (a resend, a sign-in, Send now). The reason is in `lastError`.
  blocked,

  /// The server refused it for good; the bytes are kept for a person to look at.
  rejected,
}

/// One downloaded distribution package: its header and manifest JSON and how far the pull got.
@DataClassName('DistributionRow')
class Distributions extends Table {
  TextColumn get countryId => text().nullable()();
  TextColumn get packageId => text()();
  TextColumn get headerJson => text()();
  TextColumn get manifestJson => text()();
  DateTimeColumn get activatedAt => dateTime().nullable()();

  /// When the server acknowledged `complete` for this package (or it was given up on). Null on an activated package
  /// means the server has not heard yet, and the call is retried.
  DateTimeColumn get completedAt => dateTime().nullable()();
  DateTimeColumn get lastPulledAt => dateTime().nullable()();
  TextColumn get cursor => text().nullable()();

  /// The reversals the last changes answer listed and this phone dealt with, comma separated: `recipient:reversal`, or only
  /// the recipient from a server without reversal ids and from earlier versions of the app. The server repeats its newest
  /// reversals in every answer, so only one that was not in the last answer is news.
  TextColumn get reversedSeen => text().withDefault(const Constant(''))();

  @override
  Set<Column> get primaryKey => {packageId};
}

/// The package body in pieces, each checked against its sha256 before use.
@DataClassName('ChunkRow')
class Chunks extends Table {
  TextColumn get packageId => text()();
  IntColumn get index => integer()();
  TextColumn get sha256 => text()();
  BlobColumn get body => blob()();

  @override
  Set<Column> get primaryKey => {packageId, index};
}

/// Recipients unpacked from the chunks, looked up by id and by station.
@DataClassName('RecipientRow')
@TableIndex(name: 'recipients_by_station', columns: {#stationId})
class Recipients extends Table {
  TextColumn get id => text()();
  TextColumn get packageId => text()();
  TextColumn get stationId => text()();
  TextColumn get dataJson => text()();

  @override
  Set<Column> get primaryKey => {id};
}

@DataClassName('TokenHashRow')
@TableIndex(name: 'token_hashes_by_recipient', columns: {#recipientId})
class TokenHashes extends Table {
  @override
  String get tableName => 'token_hashes';

  TextColumn get hash => text()();
  TextColumn get recipientId => text()();
  TextColumn get kind => text()();
  BoolColumn get revoked => boolean().withDefault(const Constant(false))();
  TextColumn get distributionId => text()();

  @override // a family token can be in more than one downloaded distribution, once per recipient
  Set<Column> get primaryKey => {hash, recipientId};
}

/// People of a recipient household, with the small photo used to check who is at the table.
@DataClassName('PersonRow')
@TableIndex(name: 'people_by_recipient', columns: {#recipientId})
class People extends Table {
  TextColumn get id => text()();
  TextColumn get recipientId => text()();
  TextColumn get name => text()();
  BlobColumn get thumbnail => blob().nullable()();

  @override // a person can be in the household of recipients of more than one downloaded distribution
  Set<Column> get primaryKey => {id, recipientId};
}

/// Handovers and denials waiting to reach the server, kept per signed-in user.
@DataClassName('QueueRow')
class QueueItems extends Table {
  @override
  String get tableName => 'queue';

  IntColumn get id => integer().autoIncrement()();
  TextColumn get payloadJson => text()();
  TextColumn get status =>
      textEnum<QueueStatus>().withDefault(Constant(QueueStatus.waiting.name))();
  IntColumn get attempts => integer().withDefault(const Constant(0))();
  TextColumn get ownerUserId => text()();

  /// What the server answered for this item (`{result, error, params, flags}`), kept so the queue screen can say why an
  /// item was rejected or that it was sent for review. Null while it waits.
  TextColumn get resultJson => text().nullable()();
  DateTimeColumn get createdAt => dateTime().withDefault(currentDateAndTime)();
}

/// A handover whose outcome this phone does not know yet, one row per collection UUID, written before the first request.
///
/// Saving the same family again (same person, same distribution) resumes it: same UUID, same [bodyJson], same files, so
/// one handover never becomes two records. A definite answer removes the row.
@DataClassName('AttemptRow')
class Attempts extends Table {
  @override
  String get tableName => 'handover_attempts';

  TextColumn get collectionId => text()();
  TextColumn get distributionId => text()();
  TextColumn get recipientId => text()();
  TextColumn get ownerUserId => text()();
  TextColumn get countryId => text()();

  /// The exact `CollectionInput` with `mode: 'offline'`; the online request sends the same with `mode: 'online'`.
  TextColumn get bodyJson => text()();
  TextColumn get stationName => text().nullable()();
  TextColumn get staffName => text().nullable()();

  /// It was sent to the server (or to the distribution's hub phone), which has not said no since: that side may hold it.
  BoolColumn get toServer => boolean().withDefault(const Constant(false))();
  BoolColumn get toHub => boolean().withDefault(const Constant(false))();

  /// Staff got a definite no, but the other side may still hold the handover. It is not resumed any more; the row only
  /// keeps the receipt files until the server says whether it needs them.
  BoolColumn get answered => boolean().withDefault(const Constant(false))();
  DateTimeColumn get createdAt => dateTime()();

  @override
  Set<Column> get primaryKey => {collectionId};
}

/// Signature, stroke and thumbprint files of a handover, kept in the app's private storage until they are uploaded.
///
/// One row per file a handover declared (`collection.files` of the queue item or of the online POST). The uploader
/// (Task 16) takes rows whose [status] is `ready` and, for each: presign `{collectionId, kind, sha256, size,
/// contentType}`, PUT the bytes, complete `{collectionId, kind}`. A cut upload starts again from the presign (files are
/// at most 2 MB, call 8). A queue item that reaches `sent` turns the `pendingHandover` rows with its collection id to
/// `ready`.
@DataClassName('StoredFile')
class Files extends Table {
  IntColumn get id => integer().autoIncrement()();

  /// The handover's UUID (`collection.id`).
  TextColumn get collectionId => text()();

  /// `signature` (PNG), `signature_strokes` (JSON) or `thumbprint` (JPEG); the content type follows from it. A file of a
  /// registration: `intake:<file id>`, with the registration's id as [collectionId] (see `IntakeFileStore`).
  TextColumn get kind => text()();

  /// Relative to the app's private files directory (`receipts/<collectionId>/<kind>.<ext>.sealed`), never an absolute path.
  TextColumn get path => text()();
  TextColumn get sha256 => text()();
  IntColumn get size => integer()();
  TextColumn get status => textEnum<FileStatus>()();

  /// The signed-in user who made the handover; only they (or a Country Manager) may upload it (queue_owner_only).
  TextColumn get ownerUserId => text().withDefault(const Constant(''))();
  IntColumn get attempts => integer().withDefault(const Constant(0))();

  /// The country of the handover (a Country Manager of it may upload these files for the owner). Empty on rows made before
  /// version 5: only the owner uploads those.
  TextColumn get countryId => text().withDefault(const Constant(''))();

  /// The distribution this handover belongs to, so wiping the distribution can delete its files. Empty on rows made before
  /// version 6 (found through the queue row of the handover, when there is one).
  TextColumn get distributionId => text().withDefault(const Constant(''))();

  /// The code of the server's last refusal of this file (`file_mismatch`...), for the queue screen. Null otherwise.
  TextColumn get lastError => text().nullable()();
}

/// What the phone needs to register families in one country without internet (`GET /api/field/intake/kit`), one row per country.
/// It belongs to the person signed in: another person's sign-in deletes it.
@DataClassName('IntakeKitRow')
class IntakeKits extends Table {
  @override
  String get tableName => 'intake_kits';

  TextColumn get countryId => text()();
  TextColumn get ownerUserId => text()();
  TextColumn get kitJson => text()();

  /// The server's clock when it gave the kit, and this phone's clock when it arrived (see `IntakeKitStore.usable`).
  DateTimeColumn get issuedAt => dateTime()();
  DateTimeColumn get fetchedAt => dateTime()();

  @override
  Set<Column> get primaryKey => {countryId};
}

/// A family registration on this phone: unfinished ([finishedAt] null), or finished and waiting in the queue under the same
/// [id]. Deleted when the server has accepted it. It holds full ID numbers and medical answers: never log a row.
@DataClassName('IntakeDraftRow')
class IntakeDrafts extends Table {
  @override
  String get tableName => 'intake_drafts';

  /// A UUID: the id of the submission on the server too, so sending it twice never makes two families.
  TextColumn get id => text()();
  TextColumn get ownerUserId => text()();
  TextColumn get ownerName => text()();
  TextColumn get countryId => text()();
  TextColumn get countryCode => text()();

  /// The kit's `form` at the start: a registration keeps the questions it was started with.
  TextColumn get formJson => text()();
  TextColumn get answersJson => text()();
  TextColumn get step => text()();

  /// The name of the head, for the list of drafts.
  TextColumn get label => text()();

  /// The wakalah, privacy and messaging versions that were on the screen when consent was given.
  TextColumn get consentJson => text().nullable()();
  DateTimeColumn get signedAt => dateTime().nullable()();
  DateTimeColumn get createdAt => dateTime()();
  DateTimeColumn get updatedAt => dateTime()();
  DateTimeColumn get finishedAt => dateTime().nullable()();

  @override
  Set<Column> get primaryKey => {id};
}

/// The one signed-in field user; the token and the last time the server was reached keep the offline session alive.
@DataClassName('SessionRow')
class Sessions extends Table {
  @override
  String get tableName => 'session';

  TextColumn get userId => text()();
  TextColumn get name => text()();
  TextColumn get token => text()();
  DateTimeColumn get lastOnlineContact => dateTime().nullable()();

  /// The country the person works in: they may run distributions or register families there.
  TextColumn get countryId => text().nullable()();

  /// The short code of that country ("GZ"), as `/api/me` names it; what the queue screen calls the country.
  TextColumn get countryCode => text().nullable()();

  /// The countries (ids, comma separated) in which this user is a Country Manager (holds `approve_overrides`), so the
  /// queue knows whose saved handovers this user may send (call 10).
  TextColumn get leadCountryIds => text().withDefault(const Constant(''))();

  /// Every country where this user may run distributions or register families, as JSON `[{"id":..,"code":..}]`, kept only when
  /// there is more than one (the person chooses between them, and may switch without signing out). Empty otherwise.
  TextColumn get countriesJson => text().withDefault(const Constant(''))();

  /// The countries (ids, comma separated) in which this user may register families.
  TextColumn get intakeCountryIds => text().withDefault(const Constant(''))();

  /// Those in which they may run distributions. Null on a session made before version 10: not known, so every country the
  /// session lists counts, as it did then.
  TextColumn get distributionCountryIds => text().nullable()();

  @override
  Set<Column> get primaryKey => {userId};
}

/// Small facts the phone remembers by name (see [AppDatabase.lastUserId]).
@DataClassName('MetaRow')
class Meta extends Table {
  @override
  String get tableName => 'meta';

  TextColumn get key => text()();
  TextColumn get value => text()();

  @override
  Set<Column> get primaryKey => {key};
}
