import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;

import '../util/uuid.dart';
import 'errors.dart';

/// What the last response said about the app or the device as a whole. The screen at the root reacts to it.
enum ApiStatus { ok, updateRequired, unauthorized, deviceRevoked, deviceWipe }

class ApiSignals extends ChangeNotifier {
  ApiStatus _status = ApiStatus.ok;
  String? _minVersion;

  ApiStatus get status => _status;

  /// The version the server asks for, when [status] is [ApiStatus.updateRequired].
  String? get minVersion => _minVersion;

  void report(ApiError e) {
    final next = switch ((e.status, e.code)) {
      (426, _) => ApiStatus.updateRequired,
      (401, _) => ApiStatus.unauthorized,
      (_, 'device_revoked') => ApiStatus.deviceRevoked,
      (_, 'device_wipe') => ApiStatus.deviceWipe,
      _ => null,
    };
    if (next == null) return;
    _status = next;
    _minVersion = next == ApiStatus.updateRequired
        ? '${e.params['minVersion'] ?? ''}'
        : null;
    notifyListeners();
  }

  void clear() {
    if (_status == ApiStatus.ok) return;
    _status = ApiStatus.ok;
    _minVersion = null;
    notifyListeners();
  }
}

/// Talks to the BMS API. Every request carries `Authorization: Bearer`, `X-Device-Id` and `X-App-Version`; every POST
/// an `Idempotency-Key` too. A refusal is an [ApiError]; no answer is [ApiUnreachable].
class ApiClient {
  ApiClient({
    required this.baseUrl,
    required http.Client httpClient,
    required this._deviceId,
    required this.appVersion,
    required this._token,
    this.signals,
    this.timeout = const Duration(milliseconds: 3000),
    String Function()? newKey,
  }) : _http = httpClient,
       _newKey = newKey ?? uuidV4;

  final String baseUrl;
  final String appVersion;
  final ApiSignals? signals;

  /// The server's clock as of the last answer (its `Date` header, which every response carries), or null before any. The
  /// phone's own clock may be wrong; the 14-day wipe also goes by this (plan call 17).
  DateTime? get serverDate => _serverDate;
  DateTime? _serverDate;

  /// How long a call nobody is waiting at the screen for may take: the sync of the queue, the receipt files, the changes feed, the
  /// distribution list and completing a package. A phone on a poor line needs far longer than the 3 s of a scan or a confirm.
  static const backgroundTimeout = Duration(seconds: 30);

  /// Told after every HTTP exchange whether the server could be reached: false when there was no answer, true for any answer that
  /// is not a 5xx (a proxy's or the server's own failure says nothing about the phone's connection being good). A call with
  /// `saysOffline: false` never tells a false: a large registration that times out must not put the handovers offline.
  void Function(bool reachable)? onReachable;

  /// How long an online call may take. 3000 ms until `GET /api/field/config` says otherwise (plan call 14).
  Duration timeout;

  final http.Client _http;
  final Future<String> Function() _deviceId;

  /// This phone's id (the `X-Device-Id` of every request; `deviceId` of an offline collection).
  Future<String> deviceId() => _deviceId();
  final Future<String?> Function() _token;
  final String Function() _newKey;

  /// [auth] false sends no Authorization header. [bearer] replaces the stored token (sign-in, before the session is stored); [timeout] replaces [this.timeout].
  /// [quiet]: a refusal is only thrown, the [signals] are not told.
  Future<Object?> get(
    String path, {
    String? bearer,
    bool auth = true,
    Duration? timeout,
    Map<String, String>? headers,
    bool quiet = false,
    bool saysOffline = true,
  }) => _send(
    'GET',
    path,
    bearer: bearer,
    auth: auth,
    timeout: timeout,
    headers: headers,
    quiet: quiet,
    saysOffline: saysOffline,
  );

  /// A GET whose body is returned exactly as the server sent it, never decoded: the package chunks are hashed over
  /// these bytes. A refusal is an [ApiError] as everywhere else.
  Future<Uint8List> getBytes(
    String path, {
    Duration? timeout,
    Map<String, String>? headers,
  }) async {
    final response = await _perform(
      'GET',
      path,
      timeout: timeout,
      headers: headers,
    );
    _throwIfRefused(response);
    return response.bodyBytes;
  }

  /// A POST with a fresh `Idempotency-Key`; pass [idempotencyKey] to send the same one again when retrying.
  Future<Object?> post(
    String path, {
    Object? body,
    String? bearer,
    bool auth = true,
    String? idempotencyKey,
    Duration? timeout,
    Map<String, String>? headers,
    bool saysOffline = true,
  }) => _send(
    'POST',
    path,
    body: body,
    bearer: bearer,
    auth: auth,
    idempotencyKey: idempotencyKey ?? _newKey(),
    timeout: timeout,
    headers: headers,
    saysOffline: saysOffline,
  );

  /// PUTs [bytes] to a presigned storage [url] (a receipt file, call 8). Nothing of the API is sent along: no token, no
  /// device id. No answer is [ApiUnreachable]; any other status than 2xx is an [ApiError] (`http_<status>`).
  Future<void> putBytes(
    String url,
    Uint8List bytes, {
    required String contentType,
    Duration timeout = const Duration(seconds: 60),
  }) async {
    final request = http.Request('PUT', Uri.parse(url))
      ..headers['Content-Type'] = contentType
      ..bodyBytes = bytes;
    final http.Response response;
    try {
      response = await (() async {
        return http.Response.fromStream(await _http.send(request));
      })().timeout(timeout);
    } on TimeoutException {
      throw const ApiUnreachable('timeout');
    } on SocketException catch (e) {
      throw ApiUnreachable(e.message);
    } on http.ClientException catch (e) {
      throw ApiUnreachable(e.message);
    } on TlsException catch (e) {
      throw ApiUnreachable(e.message);
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw ApiError(
        code: 'http_${response.statusCode}',
        status: response.statusCode,
      );
    }
  }

  Future<http.Response> _perform(
    String method,
    String path, {
    Object? body,
    String? bearer,
    bool auth = true,
    String? idempotencyKey,
    Duration? timeout,
    Map<String, String>? headers,
    bool saysOffline = true,
  }) async {
    void reachable(bool yes) {
      if (yes || saysOffline) onReachable?.call(yes);
    }

    // auth: false sends no Authorization at all, not even the stored token (sign-in exchange).
    final token = auth ? (bearer ?? await _token()) : null;
    final request = http.Request(method, Uri.parse('$baseUrl$path'))
      ..headers.addAll({
        'Accept': 'application/json',
        if (token != null) 'Authorization': 'Bearer $token',
        'X-Device-Id': await _deviceId(),
        'X-App-Version': appVersion,
        'Idempotency-Key': ?idempotencyKey,
        ...?headers,
      });
    if (method == 'POST') {
      request.headers['Content-Type'] = 'application/json; charset=utf-8';
      request.body = jsonEncode(body ?? const {});
    }

    final http.Response response;
    try {
      response = await (() async {
        return http.Response.fromStream(await _http.send(request));
      })().timeout(timeout ?? this.timeout);
    } on TimeoutException {
      reachable(false);
      throw const ApiUnreachable('timeout');
    } on SocketException catch (e) {
      reachable(false);
      throw ApiUnreachable(e.message);
    } on http.ClientException catch (e) {
      reachable(false);
      throw ApiUnreachable(e.message);
    } on TlsException catch (e) {
      // Whoever answered is not the server (a login page on the Wi-Fi), or this phone's clock is far off: no answer.
      reachable(false);
      throw ApiUnreachable(e.message);
    }
    reachable(response.statusCode < 500);
    _noteServerDate(response, request.url.path);
    return response;
  }

  /// Keeps the `Date` of a genuine API answer only: an /api path, a JSON body, and either a 2xx or the API's own error shape.
  /// A captive portal or a proxy page (or a wrong date it may carry) must not move the server date, since the 14-day wipe
  /// goes by it.
  void _noteServerDate(http.Response response, String path) {
    final text = response.headers['date'];
    if (text == null) return;
    if (!path.startsWith('/api/')) return;
    final type = response.headers['content-type'] ?? '';
    if (!type.toLowerCase().contains('application/json')) return;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      try {
        final body = jsonDecode(utf8.decode(response.bodyBytes));
        if (body is! Map || body['error'] is! String) return;
      } on Object {
        return;
      }
    }
    try {
      _serverDate = HttpDate.parse(text).toUtc();
    } on Object {
      // A header that is not a date says nothing; the last one stands.
    }
  }

  void _throwIfRefused(http.Response response, {bool quiet = false}) {
    if (response.statusCode >= 200 && response.statusCode < 300) return;
    Object? parsed;
    try {
      parsed = response.body.isEmpty
          ? null
          : jsonDecode(utf8.decode(response.bodyBytes));
    } on FormatException {
      parsed = null;
    }
    final error = ApiError.fromBody(response.statusCode, parsed);
    if (!quiet) signals?.report(error);
    throw error;
  }

  Future<Object?> _send(
    String method,
    String path, {
    Object? body,
    String? bearer,
    bool auth = true,
    String? idempotencyKey,
    Duration? timeout,
    Map<String, String>? headers,
    bool quiet = false,
    bool saysOffline = true,
  }) async {
    final response = await _perform(
      method,
      path,
      body: body,
      bearer: bearer,
      auth: auth,
      idempotencyKey: idempotencyKey,
      timeout: timeout,
      headers: headers,
      saysOffline: saysOffline,
    );
    _throwIfRefused(response, quiet: quiet);
    Object? parsed;
    try {
      parsed = response.body.isEmpty
          ? null
          : jsonDecode(utf8.decode(response.bodyBytes));
    } on FormatException {
      parsed = null;
    }
    return parsed;
  }
}
