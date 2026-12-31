import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:bms_field/app.dart';
import 'package:bms_field/data/db.dart';
import 'package:bms_field/intake/form.dart' show nameParts;
import 'package:bms_field/screens/intake/intake_flow.dart';
import 'package:bms_field/screens/intake/intake_home_screen.dart';
import 'package:bms_field/screens/intake/steps/sign_screen.dart';
import 'package:crypto/crypto.dart' as crypto;
import 'package:drift/drift.dart' show driftRuntimeOptions;
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import '../support/intake_support.dart';
import '../support/intake_ui.dart';
import '../support/queue_support.dart' show json;
import '../support/scan_harness.dart';

/// What the real API answered (written by `apps/api/src/modules/field/intake-journey.e2e.test.ts`), and what this app sent
/// (written here, and sent to the real API by that test). Together they hold both halves to one contract.
final _answers = File('test/journey/recorded_intake_answers.json');
final _sent = File('test/journey/recorded_intake_sent.json');

/// Run with `RECORD_INTAKE_JOURNEY=1` to write [_sent] again after a change of what the phone sends; then run the API test.
final _record = Platform.environment['RECORD_INTAKE_JOURNEY'] == '1';

Map<String, dynamic> _read(File f) =>
    jsonDecode(f.readAsStringSync()) as Map<String, dynamic>;

final _uuid = RegExp(
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}',
);

/// [record] without what is different in every run: the ids the phone draws (not those in [keep]), and the picture and strokes of
/// the signature, which each platform draws a little differently.
Object? _comparable(Map<String, dynamic> record, Set<String> keep) {
  final copy = jsonDecode(jsonEncode(record)) as Map<String, dynamic>;
  final requests = (copy['requests'] as List).cast<Map<String, dynamic>>();
  final sync = requests.firstWhere((r) => r['path'] == '/api/field/sync');
  final intake =
      (((sync['body'] as Map)['items'] as List).single as Map)['intake'] as Map;
  final people = [
    for (final m
        in ((intake['payload'] as Map)['units'] as List).single['members']
            as List)
      (m as Map)['key'] as String,
  ];
  final drawn = {
    for (final f in intake['files'] as List)
      if (const {
        'consent_signature',
        'consent_strokes',
      }.contains((f as Map)['kind'])) ...[
        f['sha256'],
        f['size'],
      ],
  };
  Object? plain(Object? v) => switch (v) {
    Map() => {for (final e in v.entries) e.key: plain(e.value)},
    List() => [for (final x in v) plain(x)],
    _ => drawn.contains(v) ? 'of the signature' : v,
  };
  copy.remove('files');
  var text = jsonEncode(plain(copy));
  for (final (i, key) in people.indexed) {
    text = text.replaceAll('"$key"', '"person $i"');
  }
  final ids = <String, String>{};
  text = text.replaceAllMapped(_uuid, (m) {
    final id = m[0]!;
    return keep.contains(id) ? id : ids[id] ??= 'id ${ids.length}';
  });
  return jsonDecode(text);
}

/// Plan Task 15: load the form, go offline, register a family with signatures and photos, lock the app, finish, go online: all of it
/// is sent, and no answer is left on the phone.
void main() {
  setUpAll(() => driftRuntimeOptions.dontWarnAboutMultipleDatabases = true);

  screenTest('a family registered offline is sent and leaves nothing behind', (
    tester,
  ) async {
    final recorded = {
      // The very first recording: the API has not heard from the phone yet.
      if (_record) ...{
        'sync': {
          'items': [
            {'status': 'accepted'},
          ],
        },
        'presign': {'expiresAt': '2026-12-20T09:05:00.000Z'},
        'complete': {'ok': true},
      },
      ..._read(_answers),
    };
    final kit = recorded['kit'] as Map<String, dynamic>;
    final country = kit['countryId'] as String;
    final types = {
      for (final d in kit['documentTypes'] as List)
        (d as Map)['nameEn'] as String: d['id'] as String,
    };
    final h = ScanHarness(
      now: DateTime.parse(kit['issuedAt'] as String)
          .add(const Duration(minutes: 1)),
    );
    addTearDown(h.close);
    h.handler = (r) async {
      Object? body = const <String, Object?>{};
      var status = 200;
      switch (r.url.path) {
        case '/api/field/intake/kit':
          body = kit;
        case '/api/field/sync':
          status = 201;
          final id =
              (jsonDecode(r.body) as Map)['items'][0]['intake']['id'] as String;
          final answer = recorded['sync'] as Map<String, dynamic>;
          body = {
            'items': [
              {...((answer['items'] as List).single as Map), 'id': id},
            ],
          };
        case '/api/field/intake/files/presign':
          status = 201;
          body = {
            ...recorded['presign'] as Map<String, dynamic>,
            'url':
                'https://files.example.test/${(jsonDecode(r.body) as Map)['fileId']}',
          };
        case '/api/field/intake/files/complete':
          body = recorded['complete'];
      }
      return http.Response(jsonEncode(body), status, headers: json);
    };

    // A tall phone: most of each page is in view.
    tester.view.physicalSize = const Size(400, 1600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);

    await tester.runAsync(() async {
      await signInToRegister(
        h.db,
        country: country,
        countries: [country],
        contact: h.now,
      );
      await h.services.lock.unlock(reason: 'x');
    });

    Future<void> pill(String path, String id) async {
      final target = find.descendant(
        of: find.byKey(Key('answer-$path')),
        matching: find.byKey(Key('pill-$id')),
      );
      await until(tester, find.byKey(Key('answer-$path')));
      await tester.ensureVisible(target);
      await tester.pump();
      await tester.tap(target);
      await real(tester);
    }

    Future<void> select(String path, String id) => choose(tester, path, id);

    var at = '';

    /// Whose page is open: that of the person at [at].
    Future<String> person() async {
      await until(tester, find.byKey(Key('answer-$at.nameEnParts.first')));
      final card = find.byWidgetPredicate(
        (w) => switch (w.key) {
          ValueKey(value: final String key) => key.startsWith('person-'),
          _ => false,
        },
      );
      return (tester.widget(card).key! as ValueKey<String>).value.substring(
        'person-'.length,
      );
    }

    Future<void> next() async {
      await tapKey(tester, 'intake-next');
      await real(tester);
    }

    Uint8List photo(int n) => Uint8List.fromList([...tinyPng, n]);

    // Online: the form is loaded.
    await tester.pumpWidget(BmsFieldApp(services: h.services));
    await real(tester, 10);
    await tapKey(tester, 'open-intake');
    await until(tester, find.byKey(const Key('intake-new')));
    await real(tester, 10);
    expect(find.byType(IntakeHomeScreen), findsOneWidget);

    expect(
      h.requests
          .where((r) => r.url.path == '/api/field/intake/kit')
          .map((r) => (r.method, r.headers['x-country-id']))
          .toSet(),
      {('GET', country)},
    );

    // Offline: the family is registered.
    h.offline = true;
    h.services.connection.report(false);
    await tapKey(tester, 'intake-new');
    await tapKey(tester, 'type-two_parents');
    await enter(tester, 'answers.family.adultsInHome', '٢');
    await enter(tester, 'answers.family.otherFamilies', '0');
    await next();

    Future<void> name(String field, String whole) async {
      for (final (i, word) in whole.split(' ').indexed) {
        await enter(tester, '$at.$field.${nameParts[i]}', word);
      }
    }

    at = 'units.0.members.0';
    final father = await person();
    await name('nameArParts', 'سامي أحمد تجربة');
    await name('nameEnParts', 'Sami Ahmad Journeytest');
    await enterDate(tester, '$at.dob', '١٩٨٥', '٤', '٥');
    await enter(tester, '$at.idNumber', '٤٠١-٢٣٤-٥٦٧');
    await enter(tester, '$at.phone', '٠٥٩١٢٣٤٥٦٧');
    await pill('$at.muslim', 'yes');
    await pill('$at.sayyid', 'no');
    await pill('$at.hasWealth', 'yes');
    await enter(tester, '$at.wealth.monthlyIncome', '٧٥٠٫٥');
    await enter(tester, '$at.wealth.cash', '0');
    await enter(tester, '$at.wealth.debts', '1200');
    await next();

    at = 'units.0.members.1';
    final mother = await person();
    expect(mother, isNot(father));
    await name('nameArParts', 'هدى محمود تجربة');
    await name('nameEnParts', 'Huda Mahmoud Journeytest');
    await enterDate(tester, '$at.dob', '1988', '9', '30');
    await enter(tester, '$at.idNumber', '402345678');
    await enter(tester, '$at.phone', '0592345678');
    await select('$at.maritalStatus', 'married');
    await pill('$at.muslim', 'yes');
    await pill('$at.sayyid', 'unsure');
    await pill('$at.hasWealth', 'no');
    await next();

    await enter(tester, 'address.governorate', 'Journey Governorate');
    await enter(tester, 'address.area', 'Journey Area');
    await enter(tester, 'answers.family.buildingName', 'Journey Street');
    await enter(tester, 'answers.family.buildingNumber', '5');
    await enter(tester, 'answers.family.apartment', '7');
    await select('housing', 'renting');
    await enter(tester, 'answers.family.rent', '٣٥٠');
    await enterDate(tester, 'answers.family.rentingSince', '2024', '3', '1');
    await next();

    await enter(tester, 'answers.family.ownChildren', '1');
    await enter(tester, 'answers.family.otherChildren', '0');
    await tapKey(tester, 'add-child');
    at = 'units.0.members.2';
    final child = await person();
    await name('nameArParts', 'نور سامي تجربة');
    await name('nameEnParts', 'Nour Sami Journeytest');
    await enterDate(tester, '$at.dob', '2018', '2', '3');
    await select('$at.relationToHead', 'daughter');
    await select('$at.schooling', 'in_school');
    await select('answers.people.$child.grade', 'g3');
    await pill('$at.muslim', 'yes');
    await pill('$at.hasWealth', 'no');
    await next();

    await pill('answers.family.medicalNeed', 'yes');
    await tapKey(tester, 'needs-$child');
    await enter(tester, 'medical.persons.0.condition', 'Journey condition');
    await select('medical.persons.0.urgency', 'urgent');
    await tapKey(tester, 'medical.persons.0.answers.conditions-chronic');
    await pill('medical.persons.0.answers.treatment', 'yes');
    await enter(tester, 'medical.persons.0.answers.doctor', 'Journey clinic');
    await next();

    await pill('answers.family.aidReceived', 'yes');
    const aid = 'answers.aid.0';
    await enter(tester, '$aid.organisation', 'Journey charity');
    await select('$aid.aidType', 'food');
    await pill('$aid.frequency', 'monthly');
    await enter(tester, '$aid.amount', '120');
    await enterDate(tester, '$aid.receivedOn', '2026', '11', '2');
    await next();

    // Of every document a photo, or why there is none now.
    for (final (i, paper) in [
      '$father-idDocument',
      '$child-birthCertificate',
    ].indexed) {
      h.photoCamera.next = photo(i);
      await tapKey(tester, 'photo-$paper');
      await real(tester);
    }
    for (final (paper, reason) in [
      ('$father-photo', 'other'),
      ('$mother-photo', 'other'),
      ('$mother-idDocument', 'lost'),
      ('$child-photo', 'other'),
      ('$child-idDocument', 'never_had'),
    ]) {
      await tapKey(tester, 'missing-$paper');
      await tapKey(tester, 'option-$reason');
    }
    await next();

    await enter(tester, 'caseWorkerNotes', 'Journey note\nsecond line');
    await next();

    await tapKey(tester, 'wakalah-ack');
    await tapKey(tester, 'privacy-ack');
    await next();

    // The father signs for himself and for the child.
    await tapKey(tester, 'agrees-$father');
    await tapKey(tester, 'agrees-$child');
    await tapKey(tester, 'wakalah-$father');
    await tapKey(tester, 'scope-$father-rent');
    await tapKey(tester, 'scope-$father-other');
    await enter(
      tester,
      'consent.perPerson.0.wakalah.otherProject',
      'Journey project',
    );
    await tapKey(tester, 'wakalah-$child');
    await tapKey(tester, 'scope-$child-school');
    await enterDate(
      tester,
      'consent.perPerson.0.wakalah.validUntil',
      '2090',
      '12',
      '31',
    );
    await tapKey(tester, 'whatsapp-$father');
    await pill('consent.perPerson.0.wakalah.consentMethod', 'signature');
    await tapKey(tester, 'sign');
    expect(find.byType(SignScreen), findsOneWidget);
    await tester.drag(
      find.byKey(const Key('signature-pad')),
      const Offset(80, 30),
    );
    await tester.pump();
    await tapKey(tester, 'sign-save');
    await until(tester, find.byKey(const Key('signed')));
    expect(find.byKey(const Key('signed')), findsOneWidget);
    await next();

    // The mother gives her thumbprint.
    await tapKey(tester, 'agrees-$mother');
    await tapKey(tester, 'wakalah-$mother');
    await tapKey(tester, 'scope-$mother-rent');
    await pill('consent.perPerson.1.wakalah.consentMethod', 'thumbprint');
    h.photoCamera.next = photo(9);
    await tapKey(tester, 'thumbprint');
    await until(tester, find.byKey(const Key('signed')));
    expect(find.byKey(const Key('signed')), findsOneWidget);
    await next();
    await until(tester, find.byKey(const Key('all-done')));
    expect(find.byKey(const Key('all-done')), findsOneWidget);

    // The app locks; behind it the registration is as it was.
    h.services.lock.lock();
    await real(tester, 10);
    expect(find.byType(IntakeFlowScreen), findsNothing);
    await tester.runAsync(() => h.services.lock.unlock(reason: 'x'));
    await real(tester, 10);
    final open = find.byWidgetPredicate(
      (w) => switch (w.key) {
        ValueKey(value: final String key) => key.startsWith('open-'),
        _ => false,
      },
    );
    await until(tester, open);
    await tester.tap(open);
    await until(tester, find.byKey(const Key('all-done')));
    expect(find.byKey(const Key('all-done')), findsOneWidget);
    await tapKey(tester, 'intake-finish');
    await until(tester, find.byKey(const Key('finish-saved')));
    expect(find.byKey(const Key('finish-saved')), findsOneWidget);
    final before = (await tester.runAsync(() => dumpDatabase(h.db)))!;
    const answers = [
      'أحمد',
      'تجربة',
      'Journeytest',
      '401234567',
      '٤٠١-٢٣٤-٥٦٧',
      '401-234-567',
      '402345678',
      '0591234567',
      '750.5',
      'Journey',
    ];
    expect(before, contains('Journeytest'));
    expect(before, contains('Journey condition'));

    // Online again: the registration goes, and then its files.
    h.requests.clear();
    h.offline = false;
    h.services.connection.report(true);
    for (var i = 0; i < 100; i++) {
      await real(tester);
      final done = h.requests.where(
        (r) => r.url.path == '/api/field/intake/files/complete',
      );
      if (done.length == 5) break;
    }
    await real(tester, 20);
    expect(find.byKey(const Key('finish-sent')), findsOneWidget);

    final after = (await tester.runAsync(() async {
      expect(await h.db.select(h.db.intakeDrafts).get(), isEmpty);
      final row = await h.db.select(h.db.queueItems).getSingle();
      expect(row.status, QueueStatus.sent);
      expect(
        (jsonDecode(row.payloadJson) as Map).keys,
        isNot(contains('label')),
      );
      expect(
        (await h.db.select(h.db.files).get()).map((f) => f.status).toSet(),
        {FileStatus.uploaded},
      );
      return dumpDatabase(h.db);
    }))!;
    for (final a in answers) {
      expect(after, isNot(contains(a)), reason: a);
    }
    final left = Directory('${h.filesRoot.path}/receipts');
    expect(
      left.existsSync()
          ? left.listSync(recursive: true).whereType<File>()
          : const <File>[],
      isEmpty,
    );

    // What was sent, for the API's own journey test.
    final requests = <Map<String, dynamic>>[];
    final files = <String, String>{};
    for (final r in h.requests) {
      final storage = r.url.host == 'files.example.test';
      if (!storage &&
          r.url.path != '/api/field/sync' &&
          !r.url.path.startsWith('/api/field/intake/')) {
        continue;
      }
      if (storage) {
        final id = r.url.pathSegments.single;
        files[id] = base64.encode(r.bodyBytes);
        expect(
          r.headers.keys.map((k) => k.toLowerCase()),
          isNot(contains('authorization')),
        );
      }
      requests.add({
        'method': r.method,
        'path': storage ? '(storage)/${r.url.pathSegments.single}' : r.url.path,
        'contentType': r.headers['Content-Type'] ?? r.headers['content-type'],
        'country': r.headers['x-country-id'],
        'body': storage || r.method == 'GET' ? null : jsonDecode(r.body),
      });
    }
    final declared =
        ((requests.firstWhere((r) => r['path'] == '/api/field/sync')['body']
                        as Map)['items']
                    as List)
                .single['intake']['files']
            as List;
    expect(declared, hasLength(5));
    for (final f in declared) {
      final bytes = base64.decode(files[f['id']]!);
      expect(crypto.sha256.convert(bytes).toString(), f['sha256']);
      expect(bytes, hasLength(f['size'] as int));
    }
    final sent = <String, dynamic>{
      'note': 'Written by apps/field/test/journey/intake_journey_test.dart (RECORD_INTAKE_JOURNEY=1). Test data. The API journey test sends it to the real API.',
      'requests': requests,
      'files': files,
    };
    if (_record) {
      _sent.writeAsStringSync(
        '${const JsonEncoder.withIndent('  ').convert(sent)}\n',
      );
    }
    final keep = {country, ...types.values};
    expect(
      _comparable(sent, keep),
      _comparable(_read(_sent), keep),
      reason: 'the phone sends something else than was recorded: record it again and run the API journey test',
    );

    await tester.pumpWidget(const SizedBox());
    h.services.stopSync();
    h.services.queue.cancelRetry();
    await real(tester);
  });
}
