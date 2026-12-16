import 'package:intl/intl.dart';

/// Numbers always use Latin digits, in English and in Arabic (the web does the same).
String formatNumber(num value) => NumberFormat('#,##0.##', 'en').format(value);

/// HH:mm in the phone's own time zone (the app does not know the country's), from an ISO date-time. Empty when it is
/// not a date-time. Latin digits in both languages.
String formatClock(String? iso) {
  final d = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  if (d == null) return '';
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(d.hour)}:${two(d.minute)}';
}
