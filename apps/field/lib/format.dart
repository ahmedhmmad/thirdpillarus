import 'package:intl/intl.dart';

/// Numbers always use Latin digits, in English and in Arabic (the web does the same).
String formatNumber(num value) => NumberFormat('#,##0.##', 'en').format(value);
