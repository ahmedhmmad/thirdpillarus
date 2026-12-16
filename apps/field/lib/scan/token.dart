import 'dart:convert';

import 'package:crypto/crypto.dart' as crypto;

/// SHA-256 of the token's UTF-8 bytes as lowercase hex: what the API keeps for a digital id (`tokens.service.ts`).
String hashToken(String token) =>
    crypto.sha256.convert(utf8.encode(token)).toString();

/// Accepts the raw token (what a card's QR holds) or a URL whose last path segment is the token.
String extractToken(String raw) {
  final s = raw.trim();
  if (!RegExp(r'^https?://', caseSensitive: false).hasMatch(s)) return s;
  final path = s
      .replaceFirst(RegExp(r'^https?://[^/]*', caseSensitive: false), '')
      .split(RegExp(r'[?#]'))
      .first;
  final segs = path.split('/').where((p) => p.isNotEmpty).toList();
  return segs.isEmpty ? s : segs.last;
}
