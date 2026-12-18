import 'dart:io';

import 'package:bms_field/format.dart';
import 'package:bms_field/theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// Reads `--name: #RRGGBB;` from the web's token file, the source of truth for colours.
Color webToken(String name) {
  final css = File('../web/src/styles/tokens.css').readAsStringSync();
  final m = RegExp('--$name:\\s*#([0-9A-Fa-f]{6});').firstMatch(css);
  if (m == null) fail('token --$name not found in tokens.css');
  return Color(0xFF000000 | int.parse(m.group(1)!, radix: 16));
}

void main() {
  test('the primary colour is the web navy token', () {
    expect(AppTheme.light().colorScheme.primary, webToken('c-navy'));
    expect(AppColors.navy, webToken('c-navy'));
  });

  test('the field accent gold matches the supplied field design tokens', () {
    expect(AppColors.gold, const Color(0xFFC98A2E));
    expect(webToken('c-gold'), const Color(0xFFC98A2E));
  });

  test('every colour constant equals its web token', () {
    final pairs = <String, Color>{
      'c-navy': AppColors.navy,
      'c-cream': AppColors.cream,
      'c-gold': AppColors.gold,
      'c-brass': AppColors.brass,
      'c-ink': AppColors.ink,
      'c-ink-2': AppColors.ink2,
      'c-slate': AppColors.slate,
      'c-slate-2': AppColors.slate2,
      'c-page': AppColors.page,
      'c-surface': AppColors.surface,
      'c-tile': AppColors.tile,
      'c-tile-line': AppColors.tileLine,
      'c-line': AppColors.line,
      'c-line-soft': AppColors.lineSoft,
      'c-control-line': AppColors.controlLine,
      'c-divider': AppColors.divider,
      'c-red': AppColors.red,
      'tone-info-bg': AppColors.infoBg,
      'tone-info-fg': AppColors.infoFg,
      'tone-warn-bg': AppColors.warnBg,
      'tone-warn-fg': AppColors.warnFg,
      'tone-warn-line': AppColors.warnLine,
      'tone-danger-bg': AppColors.dangerBg,
      'tone-danger-fg': AppColors.dangerFg,
      'tone-danger-line': AppColors.dangerLine,
      'tone-success-bg': AppColors.successBg,
      'tone-success-fg': AppColors.successFg,
      'tone-success-strong-bg': AppColors.successStrongBg,
      'tone-success-strong-fg': AppColors.successStrongFg,
      'tone-success-strong-line': AppColors.successStrongLine,
      'tone-neutral-bg': AppColors.neutralBg,
      'tone-neutral-fg': AppColors.neutralFg,
      'focus-ring': AppColors.focusRing,
    };
    pairs.forEach(
      (token, color) => expect(color, webToken(token), reason: token),
    );
  });

  test('Arabic text uses IBM Plex Sans Arabic, English uses Source Sans 3', () {
    expect(
      AppTheme.light(languageCode: 'ar').textTheme.bodyMedium!.fontFamily,
      'IBM Plex Sans Arabic',
    );
    expect(AppTheme.light().textTheme.bodyMedium!.fontFamily, 'Source Sans 3');
    expect(
      AppTheme.light().textTheme.headlineLarge!.fontFamily,
      'League Spartan',
    );
  });

  test('numbers use Latin digits', () {
    expect(formatNumber(1234), '1,234');
    expect(formatNumber(12.5), '12.5');
  });
}
