import 'package:drift/drift.dart';

/// Where a queued handover stands. Stored as its name.
enum QueueStatus { waiting, sent, rejected }

/// One downloaded distribution package: its header and manifest JSON and how far the pull got.
@DataClassName('DistributionRow')
class Distributions extends Table {
  TextColumn get packageId => text()();
  TextColumn get headerJson => text()();
  TextColumn get manifestJson => text()();
  DateTimeColumn get activatedAt => dateTime().nullable()();

  /// When the server acknowledged `complete` for this package (or it was given up on). Null on an activated package
  /// means the server has not heard yet, and the call is retried.
  DateTimeColumn get completedAt => dateTime().nullable()();
  DateTimeColumn get lastPulledAt => dateTime().nullable()();
  TextColumn get cursor => text().nullable()();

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
  DateTimeColumn get createdAt => dateTime().withDefault(currentDateAndTime)();
}

/// Signature and thumbprint files kept in app storage until they are uploaded.
@DataClassName('StoredFile')
class Files extends Table {
  IntColumn get id => integer().autoIncrement()();
  TextColumn get collectionId => text()();
  TextColumn get kind => text()();
  TextColumn get path => text()();
  TextColumn get sha256 => text()();
  IntColumn get size => integer()();
  TextColumn get status => text()();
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

  /// The country whose distributions the app lists (the first one this user may run distributions in).
  TextColumn get countryId => text().nullable()();

  @override
  Set<Column> get primaryKey => {userId};
}
