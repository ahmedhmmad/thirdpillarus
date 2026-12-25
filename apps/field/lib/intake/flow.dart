import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../app.dart';
import '../auth/session.dart';
import 'checks.dart';
import 'draft_store.dart';
import 'form.dart';
import 'intake_files.dart';
import 'kit.dart';
import 'payload.dart';
import 'signers.dart';

/// The groups of questions, in the order they are asked. Some have one page per person.
enum IntakeStep {
  familyType('family_type'),
  adults('adult'),
  address('address'),
  children('children'),
  medical('medical'),
  documents('documents'),
  notes('notes'),
  consent('consent'),
  finish('finish');

  const IntakeStep(this.id);
  final String id;

  /// The group of a page: `adult:<person>`, `child:<person>` and `signer:<person>` are one person's.
  static IntakeStep of(String page) => switch (page.split(':').first) {
    'child' => children,
    'signer' => consent,
    final id => values.firstWhere((s) => s.id == id, orElse: () => familyType),
  };
}

/// What the person at the form must be told, whatever page is open.
enum IntakeNotice {
  /// The people in [IntakeFlow.takeNotices] sign again: what they agreed to has changed.
  signatureCleared,

  /// The people in [IntakeFlow.takeNotices] agree again: the words said in front of witnesses were those of another signer.
  verbalCleared,

  /// The wakalah text changed: every consent is taken again.
  textChanged,

  /// The privacy notice or the text about messages did.
  otherTextChanged,

  /// It changed, and this phone does not have the new one yet.
  newTextNeeded,
  medicalDeleted,

  /// The form is too old to take consent with.
  kitOld,
}

/// Something that is not filled in yet, and the page where it is.
class IntakeGap {
  const IntakeGap(this.page, {this.problem, this.person, this.kind});
  final String page;
  final IntakeProblem? problem;
  final IntakePerson? person;
  final IntakeGapKind? kind;
}

enum IntakeGapKind { notRead, notAgreed, notSigned }

/// One open registration: its answers, the page it is at, and what is saved of it. Every change is on the phone half a second later
/// and before anything else happens to the registration, so nothing is lost when the app is locked or killed.
class IntakeFlow extends ChangeNotifier {
  IntakeFlow._(this.services, this.session, IntakeDraft draft, this.kit)
    : id = draft.id,
      form = draft.form,
      files = draft.files,
      questions = draft.questions,
      signedAt = draft.signedAt,
      versions = draft.consentVersions,
      page = draft.step {
    if (!pages.contains(page)) page = pages.first;
    services.intakeKits.revision.addListener(_kitChanged);
    services.intakeFiles.revision.addListener(_filesChanged);
  }

  /// Opens the registration [id] of the person signed in. Null: it is finished or gone, or the phone has no form for its country.
  static Future<IntakeFlow?> open(
    AppServices services,
    Session session,
    String id,
  ) async {
    final draft = await services.intakeDrafts.open(id, session.userId);
    if (draft == null) return null;
    final kit = await services.intakeKits.current(draft.countryId);
    if (kit == null) return null;
    final flow = IntakeFlow._(services, session, draft, kit);
    await flow._medicalNotice();
    // The text may have changed while it was closed.
    if (flow._mustRetake) await flow._retake(IntakeNotice.textChanged);
    await flow.checkSignatures();
    return flow;
  }

  static const saveAfter = Duration(milliseconds: 500);

  final AppServices services;
  final Session session;
  final String id;
  final IntakeForm form;
  final Map<String, dynamic> questions;

  /// The newest one on the phone.
  IntakeKit kit;
  List<IntakeFileRef> files;

  /// When the last consent was given, and on which texts.
  DateTime? signedAt;
  Map<String, String>? versions;

  String page;

  /// What is wrong on the open page: path in the payload -> key of the text. Empty until the person wants to go on.
  Map<String, String> errors = const {};
  bool _checked = false;

  /// Goes up when the person is shown [errors]: the screen then goes to the first.
  int shown = 0;

  /// It was finished here, or it is gone: nothing can be changed any more.
  bool finished = false;
  bool gone = false;
  bool saveFailed = false;

  bool _dirty = false;

  /// The form whose texts were on the screen when somebody agreed to them, until that is saved. A newer one may arrive meanwhile.
  IntakeKit? _agreedOn;
  bool _disposed = false;
  Timer? _timer;
  Future<void> _last = Future.value();
  final _notices = <(IntakeNotice, List<String>)>[];

  bool get unsaved => _dirty;

  bool get hasNotices => _notices.isNotEmpty;

  /// The notices not told yet, with the keys of the people they are about.
  List<(IntakeNotice, List<String>)> takeNotices() {
    final out = [..._notices];
    _notices.clear();
    return out;
  }

  @override
  void dispose() {
    unawaited(flush());
    _disposed = true;
    services.intakeKits.revision.removeListener(_kitChanged);
    services.intakeFiles.revision.removeListener(_filesChanged);
    super.dispose();
  }

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  void _tell(IntakeNotice notice, [List<String> people = const []]) {
    if (!_notices.any((n) => n.$1 == notice)) _notices.add((notice, people));
  }

  // ---- pages

  bool get _childless =>
      form.familyType == 'no_children' || form.familyType == 'elderly';

  List<IntakeStep> get steps => [
    for (final s in IntakeStep.values)
      if (!(s == IntakeStep.children && _childless) &&
          !(s == IntakeStep.medical && !kit.holdsMedical))
        s,
  ];

  /// All pages of this family, in order.
  List<String> get pages => [
    for (final s in steps)
      ...switch (s) {
        IntakeStep.adults => [for (final a in form.adults) 'adult:${a.key}'],
        IntakeStep.children => [
          s.id,
          for (final c in form.children) 'child:${c.key}',
        ],
        IntakeStep.consent => [
          s.id,
          for (final p in signers) 'signer:${p.key}',
        ],
        _ => [s.id],
      },
  ];

  IntakeStep get step => IntakeStep.of(page);

  /// Whose page is open, or null.
  IntakePerson? get person => personOf(page.split(':').elementAtOrNull(1));

  IntakePerson? personOf(String? key) =>
      form.people.where((p) => p.key == key).firstOrNull;

  int indexOf(IntakePerson p) => form.people.indexWhere((x) => x.key == p.key);

  /// The day that decides who is a minor: that of the consent, as the server counts it.
  DateTime get _day => signedAt ?? services.clock();

  /// Person -> who signs for them; empty while a date of birth is missing.
  Map<String, String> get signerOf => signersOf(form, _day);

  /// Those who sign, in the order of the form.
  List<IntakePerson> get signers {
    final keys = signerOf.values.toSet();
    return [
      for (final p in form.people)
        if (keys.contains(p.key)) p,
    ];
  }

  /// The signer and the minors they sign for.
  List<IntakePerson> coveredBy(IntakePerson signer) {
    final of = signerOf;
    return [
      signer,
      for (final p in form.people)
        if (p.key != signer.key && of[p.key] == signer.key) p,
    ];
  }

  /// Goes to [to], which is saved with the answers. [explain]: with what is wrong there.
  Future<void> go(String to, {bool explain = false}) async {
    page = pages.contains(to) ? to : pages.first;
    _checked = explain;
    errors = explain ? _errorsHere() : const {};
    if (errors.isNotEmpty) shown++;
    _dirty = true;
    _changed();
    await checkSignatures();
    await flush();
  }

  /// The next page, or false with [errors]: something here must be corrected first.
  Future<bool> next() async {
    if (!check()) return false;
    final all = pages;
    final i = all.indexOf(page);
    if (i + 1 < all.length) await go(all[i + 1]);
    return true;
  }

  /// Whether the open page has nothing to correct; its problems are shown from now on, until they are gone.
  bool check() {
    _checked = true;
    errors = _errorsHere();
    if (errors.isNotEmpty) shown++;
    _changed();
    return errors.isEmpty;
  }

  /// The page before, always allowed. False: this is the first.
  Future<bool> back() async {
    final i = pages.indexOf(page);
    if (i <= 0) return false;
    await go(pages[i - 1]);
    return true;
  }

  // ---- answers

  /// Applies [change] to the answers and saves them soon.
  void edit(void Function(IntakeForm f) change) {
    if (finished || gone) return;
    change(form);
    _dirty = true;
    if (_checked) errors = _errorsHere();
    _timer?.cancel();
    _timer = Timer(saveAfter, () => unawaited(flush()));
    _changed();
  }

  /// Consent may be given now: the form is young enough, and everybody agrees to the same text.
  bool get mayConsent => services.intakeKits.usable(kit, services.clock());

  /// Somebody at the form agrees to something, or does not. False, with a notice: [mayConsent] is false or the text changed.
  ///
  /// [typed]: a text that is still being typed. A signature given for the old one is deleted when the page is left.
  Future<bool> consent(
    void Function(IntakeForm f) change, {
    bool typed = false,
  }) async {
    if (!mayConsent) {
      _tell(IntakeNotice.kitOld);
      _changed();
      return false;
    }
    if (versions case final given? when !mapEquals(given, kit.versions)) {
      await _retake(_changeFrom(given));
      return false;
    }
    _agreedOn = kit;
    edit((f) {
      change(f);
      final signers = signerOf;
      for (final MapEntry(:key, value: w) in f.wakalah.entries) {
        if (!w.on) {
          w.signer = '';
        } else if (w.signer.isEmpty) {
          w.signer = signers[key] ?? '';
        }
      }
    });
    if (!typed) await checkSignatures();
    return true;
  }

  /// Saves what is not saved. When it returns, everything typed before is on the phone, unless [saveFailed].
  Future<void> flush() => _inTurn(_save);

  Future<void> _inTurn(Future<void> Function() work) {
    final run = _last.then((_) => work());
    _last = run.catchError((Object _) {});
    return run;
  }

  Future<void> _save() async {
    if ((!_dirty && _agreedOn == null) || finished || gone) return;
    _timer?.cancel();
    final hadMedical = form.medical.isNotEmpty;
    final agreedOn = _agreedOn;
    _agreedOn = null;
    _dirty = false;
    try {
      if (!await services.intakeDrafts.save(id, form, step: page)) {
        gone = true;
        return;
      }
      // The files of whoever was taken off the form are gone with them.
      files = [
        for (final f in files)
          if (personOf(f.personKey) != null) f,
      ];
      if (hadMedical && form.medical.isEmpty) await _medicalNotice();
      if (agreedOn != null) {
        await services.intakeDrafts.consented(id, agreedOn);
        signedAt = services.clock();
        versions = agreedOn.versions;
      }
      saveFailed = false;
    } on IntakeKitTooOld {
      _tell(IntakeNotice.kitOld);
    } on DraftNotReady {
      _tell(IntakeNotice.textChanged);
    } on IntakeDraftClosed {
      gone = true;
    } on Object {
      // Storage is full, or the database cannot be written: everything stays on the screen and is tried again.
      _dirty = true;
      _agreedOn ??= agreedOn;
      saveFailed = true;
    } finally {
      _changed();
    }
  }

  Future<void> _medicalNotice() async {
    if (await services.intakeKits.takeMedicalNotice(id)) {
      _tell(IntakeNotice.medicalDeleted);
    }
  }

  // ---- photos and signatures

  /// Keeps a signature: the picture and its strokes. False: consent cannot be taken now (see [consent]), or what [signer] signed was
  /// replaced meanwhile and they were asked to agree again.
  Future<bool> sign(String signer, Uint8List png, Uint8List strokes) async {
    const kind = 'consent_signature';
    if (!_awaits(signer, kind)) return false;
    if (!await consent((_) {}, typed: true)) return false;
    await flush();
    await services.intakeFiles.add(id, signer, kind, png);
    await services.intakeFiles.add(id, signer, 'consent_strokes', strokes);
    final kept = await _stillAwaits(signer, kind);
    await reloadFiles();
    return kept;
  }

  /// Whether [signer] gives a wakalah with evidence of this [kind]. A changed text takes that back (see [_retake]).
  bool _awaits(String signer, String kind) =>
      evidenceNeeded(form, signerOf).contains((signer, kind));

  /// The text may have changed while the signature or thumbprint was being given: it was given for the old one, and goes.
  Future<bool> _stillAwaits(String signer, String kind) async {
    if (_awaits(signer, kind)) return true;
    await services.intakeDrafts.clearConsent(id, signers: {signer});
    return false;
  }

  /// Opens the camera, with everything saved before it: Android may end the app meanwhile. Null: the person backed out.
  Future<IntakeFileRef?> photo(
    String person,
    String kind, {
    String? documentTypeId,
  }) async {
    if (kind != 'document' && !await consent((_) {}, typed: true)) return null;
    final readOn = kit;
    await flush();
    final ref = await services.intakeCamera.take(
      id,
      person,
      kind,
      documentTypeId: documentTypeId,
    );
    if (ref != null && ref.isConsent) {
      if (!await _stillAwaits(person, kind)) {
        await reloadFiles();
        return null;
      }
      _agreedOn = readOn;
      await flush();
    }
    await reloadFiles();
    return ref;
  }

  Future<void> removeFile(String fileId) async {
    await flush();
    await services.intakeFiles.remove(fileId);
    await reloadFiles();
  }

  void _filesChanged() => unawaited(reloadFiles());

  Future<void> reloadFiles() async {
    final draft = await services.intakeDrafts.open(id, session.userId);
    if (draft == null) return;
    files = draft.files;
    _changed();
  }

  /// The signature or thumbprint of [signer] for exactly what they agree to now, or null.
  IntakeFileRef? evidenceOf(String signer) {
    final terms = wakalahTerms(form, signerOf)[signer];
    final kind = evidenceNeeded(
      form,
      signerOf,
    ).where((e) => e.$1 == signer).firstOrNull?.$2;
    return files
        .where(
          (f) => f.personKey == signer && f.kind == kind && f.terms == terms,
        )
        .firstOrNull;
  }

  /// Deletes the signatures that were given for something else than what is on the form now, and says whose they were. What was
  /// said in front of witnesses for a person somebody else signs for now is taken back too.
  Future<void> checkSignatures() async {
    final signers = signerOf;
    if (signers.isEmpty || finished || gone) return;
    final spoken = _moveWakalahs(signers);
    if (spoken.isNotEmpty) {
      _dirty = true;
      _tell(IntakeNotice.verbalCleared, spoken);
      _changed();
      await flush();
    }
    final terms = wakalahTerms(form, signers);
    final stale = {
      for (final f in files)
        if (f.isConsent && f.terms != terms[f.personKey]) f.personKey,
    };
    if (stale.isEmpty) return;
    files = [
      for (final f in files)
        if (!f.isConsent || !stale.contains(f.personKey)) f,
    ];
    final left = [
      for (final p in form.people)
        if (stale.contains(p.key)) p.key,
    ];
    if (left.isNotEmpty) _tell(IntakeNotice.signatureCleared, left);
    _changed();
    await flush();
    await services.intakeDrafts.clearConsent(id, signers: stale);
  }

  /// Each wakalah whose signer is another person now goes to that person, who has one way of agreeing to all they sign for. If
  /// theirs differ then, or are words in front of witnesses, they say again how they agree. Returns the keys of those.
  List<String> _moveWakalahs(Map<String, String> signers) {
    final moved = <String>{};
    for (final MapEntry(:key, value: w) in form.wakalah.entries) {
      final now = signers[key];
      if (!w.on || w.signer.isEmpty || now == null || w.signer == now) continue;
      w.signer = now;
      moved.add(now);
    }
    return [
      for (final p in form.people)
        if (moved.contains(p.key) && _askAgainHow(p.key, signers)) p.key,
    ];
  }

  bool _askAgainHow(String signer, Map<String, String> signers) {
    final given = [
      for (final MapEntry(:key, value: w) in form.wakalah.entries)
        if (w.on && signers[key] == signer) w,
    ];
    final ways = {for (final w in given) w.consentMethod};
    if (ways.length < 2 && !ways.contains('verbal_witness')) return false;
    given.forEach(_forgetHow);
    return true;
  }

  static void _forgetHow(IntakeWakalah w) => w
    ..consentMethod = ''
    ..witnessName = ''
    ..witnessName2 = '';

  // ---- the wakalah text

  /// Consent was given on another text than the one in use now.
  bool get _otherText =>
      versions != null && versions!['wakalah'] != kit.versions['wakalah'];

  /// The text was already out of use when consent was given on it.
  bool get _mustRetake {
    final signed = signedAt;
    final approved = kit.wakalahApprovedAt;
    return _otherText &&
        signed != null &&
        (approved == null || !approved.isAfter(signed));
  }

  /// The version the people on the form agreed to while it was in use, when a newer one is in use now.
  String? get standingVersion =>
      _otherText && !_mustRetake ? versions!['wakalah'] : null;

  /// What to say when the texts of [before] are not those in use now.
  IntakeNotice _changeFrom(Map<String, String> before) =>
      before['wakalah'] == kit.versions['wakalah']
      ? IntakeNotice.otherTextChanged
      : IntakeNotice.textChanged;

  /// Everybody agrees again, on the texts in use now. All other answers stay.
  Future<void> _retake(IntakeNotice why) async {
    form
      ..wakalahAck = false
      ..privacyAck = false;
    form.wakalah.values.forEach(_forgetHow);
    // The boxes for messages were ticked for the words beside them.
    if (versions case final given?
        when given['messaging'] != kit.versions['messaging']) {
      form.messaging = {};
    }
    files = [
      for (final f in files)
        if (!f.isConsent) f,
    ];
    signedAt = null;
    versions = null;
    _agreedOn = null;
    _dirty = true;
    _tell(why);
    if (pages.indexOf(page) > pages.indexOf('consent')) page = 'consent';
    _checked = false;
    errors = const {};
    _changed();
    await flush();
    await _inTurn(() async {
      await services.intakeDrafts.clearConsent(id);
      // A save that was under way may have brought them back.
      signedAt = null;
      versions = null;
    });
  }

  /// The server refused the consent because the text had changed ([refused] is the version it was given on).
  Future<void> retakeAfterRefusal(String? refused) async {
    page = 'consent';
    await _refreshKit();
    if (gone) return;
    await _retake(
      kit.versions['wakalah'] == refused
          ? IntakeNotice.newTextNeeded
          : IntakeNotice.textChanged,
    );
  }

  void _kitChanged() => unawaited(kitArrived());

  /// Reads the form of the phone again: it was refreshed, or the person may not register here any more.
  Future<void> kitArrived() async {
    final now = await services.intakeKits.current(kit.countryId);
    if (finished || gone) return;
    if (now == null) {
      await flush();
      gone = true;
      _changed();
      return;
    }
    final before = kit.versions;
    kit = now;
    if (!kit.holdsMedical) {
      if (form.medical.isNotEmpty) _tell(IntakeNotice.medicalDeleted);
      form.medical = {};
      await _medicalNotice();
      if (!pages.contains(page)) page = 'documents';
    }
    if (_mustRetake) {
      await _retake(IntakeNotice.textChanged);
    } else if (versions == null &&
        step == IntakeStep.consent &&
        !mapEquals(before, kit.versions)) {
      // It changed on the screen, perhaps while it was being read aloud.
      _tell(_changeFrom(before));
    }
    _changed();
  }

  Future<KitRefresh> _refreshKit() async {
    var result = KitRefresh.offline;
    if (services.connection.online != false) {
      result = await services.intakeKits
          .refresh(kit.countryId, force: true)
          .timeout(
            const Duration(seconds: 10),
            onTimeout: () => KitRefresh.offline,
          );
    }
    await kitArrived();
    return result;
  }

  // ---- finishing

  /// Everything that keeps the registration from being finished, in the order of the pages.
  List<IntakeGap> get gaps {
    final needed = evidenceNeeded(form, signerOf);
    final out = [
      for (final p in intakeProblems(form, _context(form)))
        if (!const {
          'intake.err.wakalahAck',
          'intake.err.privacyAck',
        }.contains(p.key))
          IntakeGap(pageOf(p), problem: p),
      if (!form.wakalahAck || !form.privacyAck)
        const IntakeGap('consent', kind: IntakeGapKind.notRead),
      for (final p in form.people)
        if (form.unticked.contains(p.key))
          IntakeGap(
            'signer:${signerOf[p.key] ?? p.key}',
            person: p,
            kind: IntakeGapKind.notAgreed,
          ),
      for (final p in form.people)
        if (needed.any((n) => n.$1 == p.key) && evidenceOf(p.key) == null)
          IntakeGap(
            'signer:${p.key}',
            person: p,
            kind: IntakeGapKind.notSigned,
          ),
    ];
    final order = pages;
    return out
      ..sort((a, b) => order.indexOf(a.page).compareTo(order.indexOf(b.page)));
  }

  /// Puts the registration in the queue, with the newest form the phone can get. False: something is missing, or the texts
  /// changed; the page says what.
  Future<bool> finish() async {
    await flush();
    if (saveFailed || gone) return false;
    await _refreshKit();
    if (gone || step != IntakeStep.finish || gaps.isNotEmpty) return false;
    try {
      await services.intakeDrafts.finish(id, kit);
    } on DraftNotReady catch (e) {
      if (e.textChanged) await _retake(IntakeNotice.textChanged);
      if (e.consentMissing && gaps.isEmpty) {
        // Every box is ticked, but nobody said so on a text of this phone.
        await _retake(IntakeNotice.textChanged);
      }
      return false;
    } on IntakeDraftClosed {
      gone = true;
      _changed();
      return false;
    }
    finished = true;
    _changed();
    return true;
  }

  // ---- checks

  IntakeContext _context(IntakeForm f) => IntakeContext(
    today: _day,
    phoneCode: kit.phoneCode,
    currency: kit.currency,
    includeMedical: kit.holdsMedical,
    questions: questions,
    versions: versions ?? kit.versions,
  );

  /// A question of the form settings: whether it must be answered.
  bool asks(String question, {required bool usually}) =>
      switch ((questions[question] as Map?)?['required']) {
        final bool b => b,
        _ => usually,
      };

  /// Its own words in the language, or null.
  String? wordsOf(String question, String languageCode) {
    final q = questions[question] as Map?;
    final text = q?[languageCode == 'ar' ? 'labelAr' : 'labelEn'];
    return text is String && text.trim().isNotEmpty ? text.trim() : null;
  }

  Map<String, String> _errorsHere() {
    final out = <String, String>{};
    for (final p in problemsOn(page)) {
      out.putIfAbsent(p.path.join('.'), () => p.key);
    }
    return out;
  }

  /// The problems of one page. Somebody else's page that is still empty must not hide them, so it counts as answered here.
  List<IntakeProblem> problemsOn(String page) {
    final probe = IntakeForm.fromJson(
      jsonDecode(jsonEncode(form.toJson())) as Map<String, dynamic>,
    );
    final here = personOf(page.split(':').elementAtOrNull(1))?.key;
    final step = IntakeStep.of(page);
    final signs = step == IntakeStep.consent;
    for (final p in probe.people) {
      if (p.key == here && !signs) continue;
      if (!isRealDay(p.dob)) p.dob = '1990-01-01';
      if (p.gender.isEmpty) p.gender = 'male';
      if (p.muslim.isEmpty) p.muslim = 'yes';
      if (p.sayyid.isEmpty) p.sayyid = 'no';
      if (p.nameAr.trim().isEmpty && p.nameEn.trim().isEmpty) p.nameEn = '-';
    }
    if (step != IntakeStep.children && probe.fatherSayyid.isEmpty) {
      probe.fatherSayyid = 'no';
    }
    if (step != IntakeStep.address && probe.housing.isEmpty) {
      probe.housing = 'other';
    }
    if (step != IntakeStep.familyType && probe.familyType.isEmpty) {
      probe.familyType = 'no_children';
    }
    final mine = here == null || !signs
        ? const <String>{}
        : {for (final p in coveredBy(personOf(here)!)) p.key};
    probe.wakalah.removeWhere((key, _) => !mine.contains(key));

    final found = [
      for (final p in intakeProblems(probe, _context(probe)))
        if (pageOf(p) == page) _asShown(p),
    ];
    final person = personOf(here);
    if (person != null &&
        !signs &&
        person.nameAr.trim().isEmpty &&
        person.nameEn.trim().isEmpty) {
      // The shared checks speak of the name only once every choice is made.
      final name = IntakeProblem([
        ..._member(indexOf(person)),
        'nameAr',
      ], 'intake.err.name');
      if (!found.any((p) => '$p' == '$name')) found.insert(0, name);
    }
    return found;
  }

  static List<Object> _member(int i) => ['units', 0, 'members', i];

  /// A child's Sayyid answer is the father's, so that is the answer to correct.
  IntakeProblem _asShown(IntakeProblem p) {
    if (!_isChildSayyid(p)) return p;
    return _fatherIsApplicant
        ? IntakeProblem([..._member(0), 'sayyid'], p.key)
        : IntakeProblem(const ['fatherSayyid'], p.key);
  }

  bool get _fatherIsApplicant =>
      form.familyType == 'two_parents' || form.familyType == 'single_father';

  bool _isChildSayyid(IntakeProblem p) => switch (p.path) {
    ['units', 0, 'members', final int i, 'sayyid'] => i >= form.adults.length,
    ['fatherDetails', 'sayyid'] => true,
    _ => false,
  };

  /// Where a problem of the payload is corrected.
  String pageOf(IntakeProblem p) {
    if (_isChildSayyid(p)) {
      return _fatherIsApplicant && p.path.first == 'units'
          ? 'adult:${form.adults.first.key}'
          : 'children';
    }
    String personPage(Object? index) {
      final person = index is int ? form.people.elementAtOrNull(index) : null;
      if (person == null) return 'family_type';
      return '${(index! as int) < form.adults.length ? 'adult' : 'child'}:${person.key}';
    }

    switch (p.path) {
      case ['familyType', ...]:
        return 'family_type';
      case ['units', 0, 'members', final i, ...]:
        return personPage(i);
      case ['units', ...]:
        if (p.key == 'intake.err.childRequired') return 'children';
        if (p.key == 'intake.err.invalid') {
          final attached = form.people
              .where((x) => x.attachedTo.isNotEmpty)
              .firstOrNull;
          if (attached != null) return personPage(indexOf(attached));
        }
        return personPage(form.adults.length - 1);
      case ['address' || 'housing', ...]:
        return 'address';
      case ['children', final int i, ...]:
        return personPage(form.adults.length + i);
      case ['fatherDetails' || 'caretaker', ...]:
        return 'children';
      case ['medical', ...]:
        return 'medical';
      case ['missingDocuments', ...]:
        return 'documents';
      case ['caseWorkerNotes', ...]:
        return 'notes';
      case ['consent', 'perPerson', final int i, ...]:
        final key = form.people.elementAtOrNull(i)?.key;
        final signer = signerOf[key];
        return signer == null ? 'consent' : 'signer:$signer';
      default:
        return 'consent';
    }
  }

  /// Opens the page a refusal of the server is about, and says there what was refused.
  Future<void> openRefused(String? code, Map<String, Object?> params) async {
    switch (code) {
      case 'intake_answers_invalid':
        final problem = serverProblem('${params['problem'] ?? ''}');
        final to = problem == null ? 'finish' : pageOf(problem);
        await go(to, explain: true);
        // The phone found nothing wrong there: the server's own objection is shown.
        if (problem != null && errors.isEmpty) {
          errors = {_asShown(problem).path.join('.'): 'intake.err.invalid'};
          shown++;
          _changed();
        }
      case 'wakalah_wording_changed':
        await retakeAfterRefusal(params['sent'] as String?);
      case 'intake_evidence_missing' || 'consent_missing':
        await go('consent');
      case 'invalid_id_number':
        final person = form.people
            .where((p) => p.idNumber.trim().isNotEmpty)
            .firstOrNull;
        await go(
          person == null
              ? pages.last
              : pageOf(IntakeProblem(_member(indexOf(person)), '')),
          explain: true,
        );
      case 'invalid_document_type':
        await go('documents');
      default:
        await go('finish');
    }
  }

  /// `units.0.members.1.dob: code` as the server names a problem.
  static IntakeProblem? serverProblem(String text) {
    final at = text.split(':').first.trim();
    if (!RegExp(r'^[A-Za-z0-9.]+$').hasMatch(at)) return null;
    return IntakeProblem([
      for (final part in at.split('.')) int.tryParse(part) ?? part,
    ], 'intake.err.invalid');
  }
}
