import 'dart:convert';

import '../data/db.dart';

/// Plan call 13: offline, the app opens for at most this long after the last online contact.
const offlineSessionLimit = Duration(hours: 72);

/// The server's absolute session lifetime (as on the web), which a bearer token follows.
const serverSessionLifetime = Duration(hours: 12);

/// The signed-in field user and when the server was last reached.
class Session {
  const Session({
    required this.userId,
    required this.name,
    required this.token,
    this.lastOnlineContact,
    this.countryId,
    this.countryCode,
    this.leadCountryIds = const [],
  });

  factory Session.fromRow(SessionRow r) => Session(
    userId: r.userId,
    name: r.name,
    token: r.token,
    lastOnlineContact: r.lastOnlineContact,
    countryId: r.countryId,
    countryCode: r.countryCode,
    leadCountryIds: r.leadCountryIds.isEmpty
        ? const []
        : r.leadCountryIds.split(','),
  );

  final String userId;
  final String name;
  final String token;
  final DateTime? lastOnlineContact;

  /// The country whose distributions are listed; null when this user may run none.
  final String? countryId;

  /// The short code of [countryId] ("GZ"), when the server told it.
  final String? countryCode;

  /// The countries in which this user is a Country Manager: whose saved handovers they may send for their owners.
  final List<String> leadCountryIds;

  /// Call 13: the app opens offline (with the phone's own unlock) until [distributionEnd] (the end of the last
  /// downloaded distribution's day plus its late window) and at most 72 hours after the last online contact. With no
  /// downloaded distribution there is nothing to work on offline. A clock behind the last contact counts as too long.
  bool canOpenOffline(DateTime now, {required DateTime? distributionEnd}) {
    final contact = lastOnlineContact;
    if (contact == null || distributionEnd == null) return false;
    final since = now.difference(contact);
    if (since.isNegative || since > offlineSessionLimit) return false;
    return !now.isAfter(distributionEnd);
  }

  /// True while the server's own session can still be alive, so the app may go on online without signing in again.
  bool withinServerSession(DateTime now) {
    final contact = lastOnlineContact;
    if (contact == null) return false;
    final since = now.difference(contact);
    return !since.isNegative && since <= serverSessionLifetime;
  }
}

/// The end of a distribution's day (local midnight after it), or of its late window when that is later.
/// [date] and [lateUntil] are `YYYY-MM-DD`.
DateTime distributionEnd({required String date, String? lateUntil}) {
  DateTime endOf(String d) {
    final p = DateTime.parse(d);
    return DateTime(p.year, p.month, p.day + 1);
  }

  final day = endOf(date);
  if (lateUntil == null) return day;
  final late = endOf(lateUntil);
  return late.isAfter(day) ? late : day;
}

/// The end of the latest downloaded distribution, or null when none is on the phone.
Future<DateTime?> latestDistributionEnd(AppDatabase db) async {
  DateTime? latest;
  // Only an activated package counts: one that is still downloading is not usable, so it keeps nothing open.
  final rows = await (db.select(
    db.distributions,
  )..where((t) => t.activatedAt.isNotNull())).get();
  for (final row in rows) {
    final header = jsonDecode(row.headerJson) as Map<String, dynamic>;
    final end = distributionEnd(
      date: header['date'] as String,
      lateUntil: header['lateUntil'] as String?,
    );
    if (latest == null || end.isAfter(latest)) latest = end;
  }
  return latest;
}
