import 'package:flutter/services.dart';

/// A date inside a sentence keeps its order (2026-12-21) also between Arabic words, which would turn it round.
String isolatedDate(String date) => '\u2066$date\u2069';

/// A name inside a sentence of the other script keeps its full stop and its place.
String isolatedName(String name) => '\u2068$name\u2069';

/// Arabic keyboards may type Arabic-Indic (٠-٩) or Persian (۰-۹) digits and the Arabic decimal sign (٫). They become
/// 0-9 and a point, so they are never refused, and numbers show in Latin digits. Put it before a filter for digits.
class LatinDigits extends TextInputFormatter {
  const LatinDigits();

  static String convert(String text) => String.fromCharCodes([
    for (final c in text.codeUnits)
      switch (c) {
        >= 0x0660 && <= 0x0669 => c - 0x0660 + 0x30,
        >= 0x06F0 && <= 0x06F9 => c - 0x06F0 + 0x30,
        0x066B => 0x2E,
        _ => c,
      },
  ]);

  // Every character keeps its length, so the cursor stays where it is.
  @override
  TextEditingValue formatEditUpdate(
    TextEditingValue oldValue,
    TextEditingValue newValue,
  ) => newValue.copyWith(text: convert(newValue.text));
}
