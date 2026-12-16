import 'package:flutter/material.dart';

/// Colour tokens, copied from apps/web/src/styles/tokens.css (one constant per token used).
class AppColors {
  const AppColors._();

  // Brand
  static const navy = Color(0xFF02155A); // --c-navy
  static const cream = Color(0xFFFDF5E8); // --c-cream
  static const gold = Color(0xFFEFD3B0); // --c-gold
  static const brass = Color(0xFF8A5A1F); // --c-brass

  // Text
  static const ink = Color(0xFF1A1F36); // --c-ink
  static const ink2 = Color(0xFF2B3150); // --c-ink-2
  static const slate = Color(0xFF4A5068); // --c-slate
  static const slate2 = Color(0xFF5A6070); // --c-slate-2

  // Surfaces and lines
  static const page = Color(0xFFF7F3EC); // --c-page
  static const surface = Color(0xFFFFFFFF); // --c-surface
  static const tile = Color(0xFFFBF7F0); // --c-tile
  static const tileLine = Color(0xFFEEE5D6); // --c-tile-line
  static const line = Color(0xFFE6DED0); // --c-line
  static const lineSoft = Color(0xFFF1EADF); // --c-line-soft
  static const controlLine = Color(0xFF958A76); // --c-control-line
  static const divider = Color(0xFFD9CFBD); // --c-divider
  static const red = Color(0xFF7A2414); // --c-red

  // Tones
  static const infoBg = Color(0xFFE3E8F7); // --tone-info-bg
  static const infoFg = Color(0xFF02155A); // --tone-info-fg
  static const warnBg = Color(0xFFFBEBD3); // --tone-warn-bg
  static const warnFg = Color(0xFF6E4209); // --tone-warn-fg
  static const warnLine = Color(0xFFF0D3A6); // --tone-warn-line
  static const dangerBg = Color(0xFFFBE3DE); // --tone-danger-bg
  static const dangerFg = Color(0xFF7A2414); // --tone-danger-fg
  static const dangerLine = Color(0xFFF0C2B8); // --tone-danger-line
  static const successBg = Color(0xFFE4E9E1); // --tone-success-bg
  static const successFg = Color(0xFF2F4A3A); // --tone-success-fg
  static const successStrongBg = Color(0xFFE6F2EC); // --tone-success-strong-bg
  static const successStrongFg = Color(0xFF1F5A3D); // --tone-success-strong-fg
  static const successStrongLine = Color(
    0xFF1F6E4A,
  ); // --tone-success-strong-line
  static const neutralBg = Color(0xFFECECEC); // --tone-neutral-bg
  static const neutralFg = Color(0xFF474B57); // --tone-neutral-fg

  static const focusRing = Color(0xFF1A1F36); // --focus-ring
}

/// Font families, as loaded by apps/web/src/styles/fonts.css.
class AppFonts {
  const AppFonts._();

  static const arabic = 'IBM Plex Sans Arabic';
  static const latinBody = 'Source Sans 3';
  static const latinHead = 'League Spartan';
  static const label = 'Oswald';
}

class AppTheme {
  const AppTheme._();

  /// The light theme. Arabic uses IBM Plex Sans Arabic (Latin digits and letters fall back to
  /// Source Sans 3, which the Arabic subset does not contain); English uses Source Sans 3 with
  /// League Spartan headings.
  static ThemeData light({String languageCode = 'en'}) {
    final arabic = languageCode == 'ar';
    final body = arabic ? AppFonts.arabic : AppFonts.latinBody;
    final head = arabic ? AppFonts.arabic : AppFonts.latinHead;
    final fallback = arabic
        ? const [AppFonts.latinBody]
        : const [AppFonts.arabic];

    TextStyle style(String family, double size, FontWeight weight) => TextStyle(
      fontFamily: family,
      fontFamilyFallback: fallback,
      fontSize: size,
      fontWeight: weight,
      color: AppColors.ink,
    );

    final scheme =
        ColorScheme.fromSeed(
          seedColor: AppColors.navy,
          brightness: Brightness.light,
        ).copyWith(
          primary: AppColors.navy,
          onPrimary: AppColors.cream,
          secondary: AppColors.brass,
          onSecondary: AppColors.surface,
          error: AppColors.red,
          surface: AppColors.surface,
          onSurface: AppColors.ink,
          outline: AppColors.controlLine,
          outlineVariant: AppColors.line,
        );

    return ThemeData(
      useMaterial3: true,
      colorScheme: scheme,
      scaffoldBackgroundColor: AppColors.page,
      fontFamily: body,
      fontFamilyFallback: fallback,
      textTheme: TextTheme(
        headlineLarge: style(head, 28, FontWeight.w800),
        headlineMedium: style(head, 20, FontWeight.w700),
        titleMedium: style(head, 16, FontWeight.w700),
        bodyLarge: style(body, 16, FontWeight.w400),
        bodyMedium: style(body, 15, FontWeight.w400),
        labelLarge: style(body, 14, FontWeight.w600),
        bodySmall: style(body, 13, FontWeight.w400),
      ),
      dividerColor: AppColors.divider,
    );
  }
}
