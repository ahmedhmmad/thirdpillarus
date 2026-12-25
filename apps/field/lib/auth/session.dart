import 'dart:convert';

import '../data/db.dart';

/// Plan call 13: offline, the app opens for at most this long after the last online contact.
const offlineSessionLimit = Duration(hours: 72);

/// The server's absolute session lifetime (as on the web), which a bearer token follows.
const serverSessionLifetime = Duration(hours: 12);

/// A country where the signed-in person may run distributions or register families.
class CountryOption {
  const CountryOption({required this.id, required this.code});

  final String id;
  final String code;

  Map<String, String> toJson() => {'id': id, 'code': code};

  static List<CountryOption> listFromJson(String text) {
    if (text.isEmpty) return const [];
    try {
      return [
        for (final c in jsonDecode(text) as List)
          CountryOption(
            id: (c as Map)['id'] as String,
            code: c['code'] as String,
          ),
      ];
    } on Object {
      return const [];
    }
  }

  static String listToJson(List<CountryOption> options) => options.length < 2
      ? ''
      : jsonEncode([for (final o in options) o.toJson()]);
}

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
    this.countries = const [],
    this.intakeCountryIds = const [],
    this.distributionCountryIds,
  });

  factory Session.fromRow(SessionRow r) => Session(
    userId: r.userId,
    name: r.name,
    token: r.token,
    lastOnlineContact: r.lastOnlineContact,
    countryId: r.countryId,
    countryCode: r.countryCode,
    leadCountryIds: _ids(r.leadCountryIds),
    countries: CountryOption.listFromJson(r.countriesJson),
    intakeCountryIds: _ids(r.intakeCountryIds),
    distributionCountryIds: switch (r.distributionCountryIds) {
      null => null,
      final ids => _ids(ids),
    },
  );

  static List<String> _ids(String joined) =>
      joined.isEmpty ? const [] : joined.split(',');

  final String userId;
  final String name;
  final String token;
  final DateTime? lastOnlineContact;

  /// The country they work in; null when this user may neither run distributions nor register families anywhere.
  final String? countryId;

  /// The short code of [countryId] ("GZ"), when the server told it.
  final String? countryCode;

  /// The countries in which this user is a Country Manager: whose saved handovers they may send for their owners.
  final List<String> leadCountryIds;

  /// The countries this person may choose between (empty or one: no choice to make).
  final List<CountryOption> countries;

  /// Where this person may register families.
  final List<String> intakeCountryIds;

  /// Where this person may run distributions; null when the sign-in was made by an earlier version, which did not say.
  final List<String>? distributionCountryIds;

  bool mayRegister(String countryId) => intakeCountryIds.contains(countryId);
  bool mayDistribute(String countryId) =>
      distributionCountryIds?.contains(countryId) ?? true;

  /// Call 13: the app opens offline (with the phone's own unlock) at most 72 hours after the last online contact, and only
  /// with something to work on: until [distributionEnd] (the end of the last downloaded distribution's day plus its late
  /// window), or all of the 72 hours when the registration form is on the phone ([hasKit]). A clock behind the last contact
  /// counts as too long.
  bool canOpenOffline(
    DateTime now, {
    required DateTime? distributionEnd,
    bool hasKit = false,
  }) {
    final contact = lastOnlineContact;
    if (contact == null) return false;
    final since = now.difference(contact);
    if (since.isNegative || since > offlineSessionLimit) return false;
    return hasKit || (distributionEnd != null && !now.isAfter(distributionEnd));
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
