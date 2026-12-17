// Matching a typed name against downloaded names, in Arabic or Latin letters, without a connection.

const _arabicToLatin = <String, String>{
  'ب': 'b',
  'ت': 't',
  'ث': 't',
  'ج': 'j',
  'ح': 'h',
  'خ': 'kh',
  'د': 'd',
  'ذ': 'd',
  'ر': 'r',
  'ز': 'z',
  'س': 's',
  'ش': 'sh',
  'ص': 's',
  'ض': 'd',
  'ط': 't',
  'ظ': 'z',
  'غ': 'g',
  'ف': 'f',
  'ق': 'q',
  'ك': 'k',
  'ل': 'l',
  'م': 'm',
  'ن': 'n',
  'ه': 'h',
};

final _marks = RegExp('[\u064B-\u065F\u0670\u0640]');
final _notWord = RegExp(r'[^\p{L}\p{N}]+', unicode: true);

/// Same script, same word: lower case, no diacritics or tatweel, the alef, yeh and teh-marbuta variants merged,
/// punctuation as single spaces.
String normalizeName(String s) {
  var t = s.toLowerCase().replaceAll(_marks, '');
  t = t
      .replaceAll(RegExp('[أإآٱ]'), 'ا')
      .replaceAll('ى', 'ي')
      .replaceAll('ة', 'ه')
      .replaceAll('ؤ', 'و')
      .replaceAll('ئ', 'ي');
  return t.replaceAll(_notWord, ' ').trim();
}

/// A rough consonant skeleton shared by an Arabic name and its Latin spelling ("Abu Hasan" and "أبو حسن" both give
/// "b hsn"): vowels and the letters that read as vowels go, doubled letters count once. It lets a name typed in the
/// other script be found; it is a fallback after the same-script match, not a transliteration.
String skeleton(String s) {
  final n = normalizeName(s);
  final out = StringBuffer();
  for (final rune in n.runes) {
    final c = String.fromCharCode(rune);
    final a = _arabicToLatin[c];
    if (a != null) {
      out.write(a);
    } else if (c == ' ') {
      out.write(' ');
    } else if (RegExp('[a-z]').hasMatch(c)) {
      out.write(c);
    } else if (RegExp(r'\d').hasMatch(c)) {
      out.write(c);
    }
    // other Arabic letters (alef, waw, yeh, ain, hamza) read as vowels
  }
  var t = out.toString().replaceAll(RegExp('[aeiouyw]'), '');
  t = t
      .replaceAll('ph', 'f')
      .replaceAll('th', 't')
      .replaceAll('dh', 'd')
      .replaceAll('gh', 'g')
      .replaceAll('c', 'k')
      .replaceAll('x', 'ks');
  t = t.replaceAllMapped(RegExp(r'([a-z])\1+'), (m) => m[1]!);
  return t.replaceAll(RegExp(r'\s+'), ' ').trim();
}

final _arabicLetter = RegExp('[\u0600-\u06FF]');
final _latinLetter = RegExp('[a-z]');

/// Whether every word of [query] starts a word of [haystacks] (a same-script match), or, failing that, a word of the
/// skeleton of a name in the other script ([names], by default every haystack). Returns 2 for the first, 1 for the
/// second, 0 for none.
int matchQuery(String query, List<String> haystacks, {List<String>? names}) {
  final words = normalizeName(query).split(' ').where((w) => w.isNotEmpty);
  if (words.isEmpty || words.join().length < 2) return 0;
  bool allStart(Iterable<String> qs, Iterable<String> pool) =>
      qs.every((q) => pool.any((w) => w.startsWith(q)));
  final plain = haystacks
      .expand((h) => normalizeName(h).split(' '))
      .where((w) => w.isNotEmpty);
  if (allStart(words, plain)) return 2;

  final qNorm = normalizeName(query);
  final qArabic = _arabicLetter.hasMatch(qNorm);
  final qLatin = _latinLetter.hasMatch(qNorm);
  if (qArabic == qLatin) return 0; // mixed or neither: no script to cross
  final other = (names ?? haystacks).where((n) {
    final norm = normalizeName(n);
    return qArabic ? _latinLetter.hasMatch(norm) : _arabicLetter.hasMatch(norm);
  });
  final qWords = skeleton(query).split(' ').where((w) => w.isNotEmpty);
  if (qWords.isEmpty || qWords.join().length < 2) return 0;
  final pool = other
      .expand((n) => skeleton(n).split(' '))
      .where((w) => w.isNotEmpty);
  return allStart(qWords, pool) ? 1 : 0;
}
