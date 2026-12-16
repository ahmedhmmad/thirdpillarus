import 'package:bms_field/scan/name_match.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('normalizing merges the Arabic spelling variants and drops marks', () {
    expect(normalizeName('أَبُو  حَسَن'), normalizeName('ابو حسن'));
    expect(normalizeName('Abu-Hasan'), 'abu hasan');
  });

  test('a name typed in the same script matches', () {
    expect(matchQuery('Abu Hasan', ['Fatima Abu Hasan']), 2);
    expect(matchQuery('أبو حسن', ['فاطمة أبو حسن']), 2);
  });

  test('a name typed in the other script is found by its skeleton', () {
    expect(matchQuery('Abu Hasan', ['فاطمة أبو حسن']), 1);
    expect(matchQuery('ابو حسن', ['Abu Hassan']), 1);
  });

  test('other names do not match, and one letter is too little', () {
    expect(matchQuery('Khoury', ['فاطمة أبو حسن']), 0);
    expect(matchQuery('Rania', ['Fatima Abu Hasan']), 0);
    expect(matchQuery('ب', ['فاطمة أبو حسن']), 0);
  });
}
