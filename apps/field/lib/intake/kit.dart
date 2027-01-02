import 'dart:convert';

import 'package:drift/drift.dart';
import 'package:flutter/foundation.dart';

import '../api/client.dart';
import '../api/errors.dart';
import '../auth/session.dart';
import '../data/db.dart';
import '../security/wiper.dart';
import '../sync/queue_entry.dart';
import 'questions.dart';

/// One text in both languages of the app.
class BothLanguages {
  const BothLanguages(this.en, this.ar);
  BothLanguages._read(Map<String, dynamic> j)
    : this(j['textEn'] as String, j['textAr'] as String);

  final String en;
  final String ar;

  String of(String languageCode) => languageCode == 'ar' ? ar : en;
}

/// A document the family can show; none of them is medical.
class IntakeDocumentType {
  const IntakeDocumentType({
    required this.id,
    required this.name,
    this.fields = const [],
  });
  final String id;
  final BothLanguages name;

  /// The documents of the question list it is for ([IntakeQuestion.field]).
  final List<String> fields;
}

/// What the phone needs to register families in one country without internet: `IntakeKit` of the shared code.
class IntakeKit {
  /// Throws when [json] is not a kit.
  factory IntakeKit.parse(
    Map<String, dynamic> json, {
    required DateTime fetchedAt,
  }) {
    final wakalah = json['wakalah'] as Map<String, dynamic>;
    final approvedAt = wakalah['approvedAt'] as String?;
    final notice = json['privacyNotice'] as Map<String, dynamic>;
    final messaging = json['messaging'] as Map<String, dynamic>;
    final form = json['form'] as Map<String, dynamic>;
    return IntakeKit._(
      fetchedAt: fetchedAt,
      issuedAt: DateTime.parse(json['issuedAt'] as String),
      countryId: json['countryId'] as String,
      countryCode: json['countryCode'] as String,
      phoneCode: json['phoneCode'] as String,
      currency: json['currency'] as String,
      holdsMedical: json['holdsMedical'] as bool,
      staffIntakeOpen: json['staffIntakeOpen'] as bool? ?? true,
      gazaArrival: json['gazaArrival'] as bool?,
      displacedHousing: json['displacedHousing'] as bool? ?? true,
      form: form,
      formVersion: form['version'] as int?,
      questions: form['questions'] as Map<String, dynamic>,
      wakalahText: BothLanguages(
        (wakalah['textEn'] as Map)['statement'] as String,
        (wakalah['textAr'] as Map)['statement'] as String,
      ),
      wakalahApprovedAt: approvedAt == null ? null : DateTime.parse(approvedAt),
      privacyNotice: BothLanguages._read(notice),
      whatsapp: BothLanguages._read(
        messaging['whatsapp'] as Map<String, dynamic>,
      ),
      sms: BothLanguages._read(messaging['sms'] as Map<String, dynamic>),
      versions: {
        'wakalah': wakalah['label'] as String,
        'privacy': notice['version'] as String,
        'messaging': messaging['version'] as String,
      },
      documentTypes: [
        for (final t in json['documentTypes'] as List)
          IntakeDocumentType(
            id: (t as Map)['id'] as String,
            name: BothLanguages(t['nameEn'] as String, t['nameAr'] as String),
            fields: [...?(t['fields'] as List?)?.cast<String>()],
          ),
      ],
      outdated: (json['documentTypes'] as List).any(
        (t) => (t as Map)['fields'] == null,
      ),
    );
  }

  const IntakeKit._({
    required this.fetchedAt,
    required this.issuedAt,
    required this.countryId,
    required this.countryCode,
    required this.phoneCode,
    required this.currency,
    required this.holdsMedical,
    required this.staffIntakeOpen,
    required this.gazaArrival,
    required this.displacedHousing,
    required this.form,
    required this.formVersion,
    required this.questions,
    required this.wakalahText,
    required this.wakalahApprovedAt,
    required this.privacyNotice,
    required this.whatsapp,
    required this.sms,
    required this.versions,
    required this.documentTypes,
    required this.outdated,
  });

  /// The server's clock when it gave the kit, and this phone's clock when it arrived.
  final DateTime issuedAt;
  final DateTime fetchedAt;

  final String countryId;
  final String countryCode;

  /// The country's calling code ("+970").
  final String phoneCode;
  final String currency;

  /// The person signed in may write medical answers.
  final bool holdsMedical;

  /// New registrations may be started. One that was started can always be finished and sent.
  final bool staffIntakeOpen;

  /// Whether the form asks who came from Gaza; null (a kit from before the setting): Egypt only.
  final bool? gazaArrival;

  /// Whether "displaced, shelter or tent" can be chosen.
  final bool displacedHousing;

  /// `{version, questions}`, as a new draft keeps it.
  final Map<String, dynamic> form;
  final int? formVersion;
  final Map<String, dynamic> questions;

  final BothLanguages wakalahText;

  /// Null: no reviewer approved this text. It is in use, but the screen may not call it approved.
  final DateTime? wakalahApprovedAt;
  final BothLanguages privacyNotice;
  final BothLanguages whatsapp;
  final BothLanguages sms;

  /// `wakalah`, `privacy` and `messaging`: what consent taken with this kit was given on.
  final Map<String, String> versions;
  final List<IntakeDocumentType> documentTypes;

  /// Saved before the document types said which question they are for: no photo can be matched to a question until a new kit is here,
  /// so it is asked for at once.
  final bool outdated;

  /// The type a photo of the document [q] gets, or null: none is set up, and only why there is no document can be answered.
  IntakeDocumentType? typeFor(IntakeQuestion q) {
    IntakeDocumentType? withField(String? field) =>
        documentTypes.where((t) => t.fields.contains(field)).firstOrNull;
    return withField(q.field) ?? withField(otherDocuments);
  }

  List<String> fieldsOf(String? typeId) =>
      documentTypes.where((t) => t.id == typeId).firstOrNull?.fields ??
      const [];
}

enum KitRefresh {
  /// The server gave a new kit.
  fresh,

  /// Asked less than [IntakeKitStore.interval] ago: not asked again.
  unchanged,

  /// No answer, or none that can be read. What is on the phone stays.
  offline,

  /// The country is locked: everything of it was sent if it could be, and then deleted.
  lockdown,

  /// The server said no; [IntakeKitStore.refusal] says why.
  refused,
}

/// The registration kits on this phone, one per country.
class IntakeKitStore {
  IntakeKitStore({
    required this.db,
    required this.api,
    required this.wiper,
    this.beforeLockdownWipe,
    DateTime Function()? clock,
  }) : _clock = clock ?? DateTime.now;

  /// Consent may be taken, and a registration started, with a kit at most this old: the same limit as the offline sign-in.
  static const maxAge = offlineSessionLimit;

  /// How often the server is asked, unless something forces it.
  static const interval = Duration(minutes: 10);

  final AppDatabase db;
  final ApiClient api;
  final Wiper wiper;

  /// Sends what the phone still holds, once, before a locked country's registrations are deleted.
  final Future<void> Function()? beforeLockdownWipe;
  final DateTime Function() _clock;

  /// Goes up when a kit arrived or was taken away, so screens read it again.
  final revision = ValueNotifier<int>(0);

  final _asked = <String, DateTime>{};
  final _refusals = <String, ApiError>{};
  final _running = <String, Future<KitRefresh>>{};

  /// The kit of [countryId] for the person signed in, or null.
  Future<IntakeKit?> current(String countryId) async {
    final session = await db.currentSession();
    final row = await (db.select(
      db.intakeKits,
    )..where((t) => t.countryId.equals(countryId))).getSingleOrNull();
    if (row == null || row.ownerUserId != session?.userId) return null;
    try {
      return IntakeKit.parse(
        jsonDecode(row.kitJson) as Map<String, dynamic>,
        fetchedAt: row.fetchedAt,
      );
    } on Object {
      return null; // written by another version of the app: the next refresh replaces it
    }
  }

  /// Why the server gave no kit for [countryId] the last time it was asked, or null.
  ApiError? refusal(String countryId) => _refusals[countryId];

  /// Whether a registration may be started, and consent taken, with [kit]. The phone's clock counts from when the kit arrived,
  /// the server's from when it was given: a phone clock set back (also to before the kit) makes no kit last longer.
  bool usable(IntakeKit kit, DateTime now) {
    final byPhone = now.difference(kit.fetchedAt);
    final server = api.serverDate;
    return !byPhone.isNegative &&
        byPhone <= maxAge &&
        (server == null || server.difference(kit.issuedAt) <= maxAge);
  }

  /// Asks the server for the kit of [countryId], at most every [interval] unless [force].
  Future<KitRefresh> refresh(String countryId, {bool force = false}) async {
    final running = _running[countryId];
    if (running != null) {
      final result = await running;
      if (!force || result != KitRefresh.unchanged) return result;
      return refresh(countryId, force: true);
    }
    final work = _refresh(countryId, force: force);
    _running[countryId] = work;
    try {
      return await work;
    } finally {
      _running.remove(countryId);
    }
  }

  /// The kits of every country with something of a registration on this phone, and of the one the person works in. False when the
  /// server could not be reached; an answer about one country that cannot be read does not hold back the others.
  Future<bool> refreshAll({bool force = false}) async {
    for (final country in await _countries()) {
      final result = await refresh(country, force: force);
      if (result == KitRefresh.offline && _unreachable) return false;
    }
    return true;
  }

  /// The sign-in of [token] is over and a country of its person is locked: asks for each country, and only an answer that says it
  /// is locked changes anything.
  Future<void> refreshLocked(String token) async {
    for (final country in await _countries()) {
      try {
        final body = await _ask(country, bearer: token);
        if (body['wipe'] == 'lockdown') await _lockdown(country);
      } on ApiUnreachable {
        return;
      } on ApiError catch (e) {
        if (e.code == _locked) await _lockdown(country);
      } on Object {
        continue;
      }
    }
  }

  /// Whether the medical answers of this draft were deleted because the person may no longer write them, once: then it is told.
  Future<bool> takeMedicalNotice(String draftId) async =>
      await (db.delete(
        db.meta,
      )..where((t) => t.key.equals(medicalNoticeKey(draftId)))).go() >
      0;

  Future<Set<String>> _countries() async {
    final row = await db.currentSession();
    final session = row == null ? null : Session.fromRow(row);
    final here = session?.countryId;
    return {
      if (here != null && session!.mayRegister(here)) here,
      for (final k in await db.select(db.intakeKits).get()) k.countryId,
      for (final d in await db.select(db.intakeDrafts).get()) d.countryId,
      for (final e in await _queued()) ?e.countryId,
    };
  }

  /// The finished registrations of the queue, but not the notes about deleted ones.
  Future<List<QueueEntry>> _queued() async => [
    for (final r in await db.select(db.queueItems).get())
      if (QueueEntry.fromRow(r) case final e
          when e.isIntake && e.status != QueueStatus.lost)
        e,
  ];

  Future<Map<String, dynamic>> _ask(String countryId, {String? bearer}) async =>
      await api.get(
        '/api/field/intake/kit',
        bearer: bearer,
        headers: {'x-country-id': countryId},
        timeout: ApiClient.backgroundTimeout,
        quiet: bearer != null,
        saysOffline: false,
      ) as Map<String, dynamic>;

  Future<KitRefresh> _refresh(String countryId, {required bool force}) async {
    final session = await db.currentSession();
    if (session == null) return KitRefresh.offline;
    final now = _clock();
    final saved = await current(countryId);
    final last =
        _asked[countryId] ??
        (saved?.outdated ?? false ? null : saved?.fetchedAt);
    final since = last == null ? null : now.difference(last);
    if (!force && since != null && !since.isNegative && since < interval) {
      return KitRefresh.unchanged;
    }
    _unreachable = false;
    try {
      final body = await _ask(countryId);
      _refusals.remove(countryId);
      if (body['wipe'] == 'lockdown') {
        _asked[countryId] = now;
        _refusals[countryId] = ApiError(
          code: _locked,
          status: 423,
          params: {'countryName': await _codeOf(countryId)},
        );
        await _lockdown(countryId);
        return KitRefresh.lockdown;
      }
      final kit = IntakeKit.parse(body, fetchedAt: _clock());
      if (kit.countryId != countryId) return KitRefresh.offline;
      _asked[countryId] = now;
      await _store(kit, body, session.userId);
      revision.value++;
      return KitRefresh.fresh;
    } on ApiUnreachable {
      _unreachable = true;
      return KitRefresh.offline;
    } on ApiError catch (e) {
      if (e.status >= 500 || e.status == 408 || e.status == 429) {
        return KitRefresh.offline;
      }
      _asked[countryId] = now;
      _refusals[countryId] = e;
      // Said to a person who has a role there but may not register: the country is as locked as for those who may.
      if (e.code == _locked) {
        await _lockdown(countryId);
        return KitRefresh.lockdown;
      }
      // The permission or the role is gone: without the form nothing can be registered, and the drafts stay closed until it is
      // given back or their 14 days end. Any other refusal is about the phone or the app and says nothing about the person.
      if (_notAllowed.contains(e.code)) {
        await (db.delete(db.intakeKits)..where(
              (t) =>
                  t.countryId.equals(countryId) &
                  t.ownerUserId.equals(session.userId),
            ))
            .go();
      }
      revision.value++;
      return KitRefresh.refused;
    } on FormatException {
      return KitRefresh.offline;
    } on TypeError {
      return KitRefresh.offline; // not a kit: a proxy page, or a newer server
    }
  }

  static const _notAllowed = {'permission_denied', 'country_not_allowed'};
  static const _locked = 'country_locked';

  /// The last request got no answer at all.
  bool _unreachable = false;

  /// The short code of a country, as far as this phone knows it.
  Future<String> _codeOf(String countryId) async {
    final session = await db.currentSession();
    if (session?.countryId == countryId) return session?.countryCode ?? '';
    return (await current(countryId))?.countryCode ?? '';
  }

  Future<void> _store(
    IntakeKit kit,
    Map<String, dynamic> json,
    String userId,
  ) => db.transaction(() async {
    // Somebody else signed in while the server was answering: this kit is not theirs.
    if ((await db.currentSession())?.userId != userId) return;
    await db
        .into(db.intakeKits)
        .insertOnConflictUpdate(
          IntakeKitsCompanion.insert(
            countryId: kit.countryId,
            ownerUserId: userId,
            kitJson: jsonEncode(json),
            issuedAt: kit.issuedAt,
            fetchedAt: kit.fetchedAt,
          ),
        );
    if (!kit.holdsMedical) await _deleteMedical(kit.countryId, userId);
  });

  /// The person may no longer write medical answers: those of their unfinished registrations go, and each says so when it is
  /// opened (see [takeMedicalNotice]).
  Future<void> _deleteMedical(String countryId, String userId) async {
    final drafts =
        await (db.select(db.intakeDrafts)..where(
              (t) =>
                  t.countryId.equals(countryId) &
                  t.ownerUserId.equals(userId) &
                  t.finishedAt.isNull(),
            ))
            .get();
    for (final d in drafts) {
      final answers = jsonDecode(d.answersJson) as Map<String, dynamic>;
      final medical = answers['medical'];
      if (medical is! Map || medical.isEmpty) continue;
      await (db.update(db.intakeDrafts)..where((t) => t.id.equals(d.id))).write(
        IntakeDraftsCompanion(
          answersJson: Value(jsonEncode({...answers, 'medical': const {}})),
        ),
      );
      await db
          .into(db.meta)
          .insertOnConflictUpdate(
            MetaCompanion.insert(key: medicalNoticeKey(d.id), value: '1'),
          );
    }
  }

  Future<void> _lockdown(String countryId) async {
    if ((await _queued()).any((e) => e.countryId == countryId)) {
      try {
        await beforeLockdownWipe?.call();
      } on Object {
        // What was not sent is reported below as deleted; the wipe goes ahead.
      }
    }
    try {
      await wiper.intakes(countryId: countryId);
    } on Object {
      _asked.remove(
        countryId,
      ); // what could not be deleted is tried again with the next check
    }
    revision.value++;
  }
}
