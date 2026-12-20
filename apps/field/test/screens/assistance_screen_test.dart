import 'package:bms_field/screens/assistance_screen.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'assistance amounts preserve currency precision and the minor-unit cap',
    () {
      expect(validFieldAmount('12.500', 'JOD'), isTrue);
      expect(validFieldAmount('12.500', 'ILS'), isFalse);
      expect(validFieldAmount('10000000000.000', 'JOD'), isTrue);
      for (final value in ['0', '0.00', '-1', '1e2', '10000000000.001']) {
        expect(validFieldAmount(value, 'JOD'), isFalse);
      }
    },
  );
}
