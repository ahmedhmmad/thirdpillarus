import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../intake/intake_files.dart';
import '../../l10n/app_localizations.dart';
import '../../theme.dart';
import '../../widgets/latin_digits.dart';
import '../../widgets/marks.dart';

/// The parts the registration screens are built from: the cards, inputs, choice cards and pills of Intake.dc.html, in one column as
/// in PublicForm.dc.html. Every target is at least 48 high, every answer has a label for the screen reader.

bool isArabic(BuildContext context) =>
    Localizations.localeOf(context).languageCode == 'ar';

const _radius = BorderRadius.all(Radius.circular(10));

/// Oswald has no Arabic letters, and spaced-out Arabic does not join.
TextStyle eyebrowStyle(BuildContext context, Color color) {
  final arabic = isArabic(context);
  return TextStyle(
    fontFamily: arabic ? AppFonts.arabic : AppFonts.label,
    fontSize: 13,
    fontWeight: arabic ? FontWeight.w600 : FontWeight.w500,
    letterSpacing: arabic ? 0 : 13 * 0.12,
    color: color,
  );
}

String eyebrow(BuildContext context, String text) =>
    isArabic(context) ? text : text.toUpperCase();

/// The navy bar of a registration screen.
class IntakeHeader extends StatelessWidget {
  const IntakeHeader({
    super.key,
    required this.title,
    required this.over,
    required this.onBack,
    required this.backLabel,
  });

  final String title;

  /// The small line above [title].
  final String over;
  final VoidCallback? onBack;
  final String backLabel;

  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    color: AppColors.navy,
    padding: const EdgeInsetsDirectional.fromSTEB(8, 10, 18, 14),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        IconButton(
          key: const Key('intake-close'),
          tooltip: backLabel,
          onPressed: onBack,
          icon: const BackChevron(color: AppColors.cream),
        ),
        Expanded(
          child: Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  eyebrow(context, over),
                  style: eyebrowStyle(context, AppColors.gold),
                ),
                const SizedBox(height: 2),
                Semantics(
                  header: true,
                  child: Text(
                    title,
                    style: Theme.of(context).textTheme.headlineMedium
                        ?.copyWith(color: AppColors.cream),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    ),
  );
}

/// A white card with a heading; [strong] has the navy border of the main applicant, [tile] the cream ground of everybody else.
class IntakeCard extends StatelessWidget {
  const IntakeCard({
    super.key,
    this.title,
    this.trailing,
    required this.children,
    this.strong = false,
    this.tile = false,
  });

  final String? title;
  final Widget? trailing;
  final List<Widget> children;
  final bool strong;
  final bool tile;

  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    padding: const EdgeInsets.all(16),
    decoration: BoxDecoration(
      color: tile ? AppColors.tile : AppColors.surface,
      border: Border.all(
        color: strong
            ? AppColors.navy
            : tile
            ? AppColors.tileLine
            : AppColors.line,
        width: strong ? 2 : 1,
      ),
      borderRadius: BorderRadius.circular(12),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (title != null)
          Row(
            children: [
              Expanded(
                child: Semantics(
                  header: true,
                  child: Text(
                    title!,
                    style: Theme.of(context).textTheme.titleMedium
                        ?.copyWith(color: AppColors.navy, fontSize: 18),
                  ),
                ),
              ),
              ?trailing,
            ],
          ),
        if (title != null && children.isNotEmpty) const SizedBox(height: 12),
        for (final (i, child) in children.indexed) ...[
          if (i > 0) const SizedBox(height: 14),
          child,
        ],
      ],
    ),
  );
}

/// A small grey sentence.
class IntakeHint extends StatelessWidget {
  const IntakeHint(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Text(
    text,
    style: Theme.of(context).textTheme.bodyMedium
        ?.copyWith(color: AppColors.slate, fontSize: 14),
  );
}

/// The main button of a page.
class IntakePrimary extends StatelessWidget {
  const IntakePrimary({
    super.key,
    required this.label,
    required this.onPressed,
  });
  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => FilledButton(
    onPressed: onPressed,
    style: FilledButton.styleFrom(
      minimumSize: const Size(48, 52),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      backgroundColor: AppColors.navy,
      foregroundColor: AppColors.cream,
      disabledBackgroundColor: const Color(0xFFD9D4CA),
      disabledForegroundColor: const Color(0xFF4A4F5C),
      shape: const RoundedRectangleBorder(borderRadius: _radius),
    ),
    child: Text(
      label,
      textAlign: TextAlign.center,
      style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
    ),
  );
}

/// A white button with a navy border; [danger] is the red one, for what cannot be brought back.
class IntakeSecondary extends StatelessWidget {
  const IntakeSecondary({
    super.key,
    required this.label,
    required this.onPressed,
    this.icon,
    this.danger = false,
  });
  final String label;
  final VoidCallback? onPressed;
  final IconData? icon;
  final bool danger;

  @override
  Widget build(BuildContext context) {
    final color = danger ? AppColors.dangerFg : AppColors.navy;
    return OutlinedButton(
      onPressed: onPressed,
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(48, 48),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        backgroundColor: AppColors.surface,
        foregroundColor: color,
        side: BorderSide(color: onPressed == null ? AppColors.divider : color),
        shape: const RoundedRectangleBorder(borderRadius: _radius),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          if (icon != null) ...[Icon(icon, size: 20), const SizedBox(width: 8)],
          Flexible(
            child: Text(
              label,
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ),
    );
  }
}

/// "+ Add ..." in its dashed box.
class IntakeAdd extends StatelessWidget {
  const IntakeAdd({super.key, required this.label, required this.onPressed});
  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => CustomPaint(
    foregroundPainter: _DashPainter(),
    child: TextButton(
      onPressed: onPressed,
      style: TextButton.styleFrom(
        minimumSize: const Size.fromHeight(52),
        backgroundColor: AppColors.surface,
        foregroundColor: AppColors.navy,
        shape: const RoundedRectangleBorder(borderRadius: _radius),
      ),
      child: Text(
        '+ $label',
        textAlign: TextAlign.center,
        style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
      ),
    ),
  );
}

class _DashPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final line = Paint()
      ..color = AppColors.navy
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5;
    final box = _radius.toRRect(Offset.zero & size).deflate(1);
    for (final metric in (Path()..addRRect(box)).computeMetrics()) {
      for (var d = 0.0; d < metric.length; d += 10) {
        canvas.drawPath(metric.extractPath(d, d + 6), line);
      }
    }
  }

  @override
  bool shouldRepaint(_DashPainter old) => false;
}

/// A box to tick with its sentence, the whole row being the target. Ticked, it stands out as in WakalahForm.dc.html.
class IntakeCheck extends StatelessWidget {
  const IntakeCheck({
    super.key,
    required this.value,
    required this.label,
    required this.onChanged,
    this.detail,
    this.framed = true,
    this.onNavy = false,
  });
  final bool value;
  final String label;
  final String? detail;
  final ValueChanged<bool>? onChanged;
  final bool framed;
  final bool onNavy;

  @override
  Widget build(BuildContext context) {
    final on = onChanged != null;
    final box = onNavy ? AppColors.gold : AppColors.navy;
    final ink = onNavy ? AppColors.cream : AppColors.ink;
    return MergeSemantics(
      child: Semantics(
        checked: value,
        enabled: on,
        child: Material(
          color: !framed
              ? Colors.transparent
              : value
              ? const Color(0xFFF2F4FB)
              : AppColors.surface,
          shape: RoundedRectangleBorder(
            borderRadius: _radius,
            side: !framed
                ? BorderSide.none
                : BorderSide(
                    color: value ? AppColors.navy : AppColors.line,
                    width: value ? 1.5 : 1,
                  ),
          ),
          child: InkWell(
            borderRadius: _radius,
            onTap: on ? () => onChanged!(!value) : null,
            child: ConstrainedBox(
              constraints: const BoxConstraints(minHeight: 48),
              child: Padding(
                padding: EdgeInsets.symmetric(
                  vertical: 10,
                  horizontal: framed ? 12 : 0,
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 22,
                      height: 22,
                      margin: const EdgeInsets.only(top: 2),
                      decoration: BoxDecoration(
                        color: value
                            ? box.withValues(alpha: on ? 1 : .5)
                            : AppColors.surface,
                        border: Border.all(
                          color: value ? box : AppColors.controlLine,
                          width: 2,
                        ),
                        borderRadius: BorderRadius.circular(4),
                      ),
                      child: value
                          ? TickMark(
                              color: onNavy ? AppColors.navy : AppColors.cream,
                              size: 18,
                              stroke: 3,
                            )
                          : null,
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            label,
                            style: TextStyle(
                              fontSize: 15,
                              fontWeight: detail == null
                                  ? FontWeight.w600
                                  : FontWeight.w700,
                              color: ink,
                            ),
                          ),
                          if (detail != null)
                            Text(
                              detail!,
                              style: TextStyle(
                                fontSize: 14,
                                color: onNavy ? ink : AppColors.slate,
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// The rounded choices of the mockup: one of a few.
class IntakePills extends StatelessWidget {
  const IntakePills({
    super.key,
    required this.value,
    required this.options,
    required this.onChanged,
  });
  final String value;

  /// What is stored, and how it reads.
  final List<(String, String)> options;
  final ValueChanged<String>? onChanged;

  @override
  Widget build(BuildContext context) => Wrap(
    spacing: 8,
    runSpacing: 8,
    children: [
      for (final (id, text) in options)
        Semantics(
          inMutuallyExclusiveGroup: true,
          selected: value == id,
          button: true,
          child: TextButton(
            key: Key('pill-$id'),
            onPressed: onChanged == null ? null : () => onChanged!(id),
            style: TextButton.styleFrom(
              minimumSize: const Size(56, 48),
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 8),
              backgroundColor: value == id ? AppColors.navy : AppColors.surface,
              foregroundColor: value == id ? AppColors.cream : AppColors.ink,
              disabledForegroundColor: value == id
                  ? AppColors.cream
                  : AppColors.slate2,
              side: BorderSide(
                color: value == id ? AppColors.navy : AppColors.divider,
              ),
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(24),
              ),
            ),
            child: Text(
              text,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 15,
                fontWeight: value == id ? FontWeight.w700 : FontWeight.w600,
              ),
            ),
          ),
        ),
    ],
  );
}

/// The answers of the page that is open, so that the first one to correct can be shown and focused.
class IntakeAnchors {
  final _nodes = <String, FocusNode>{};

  /// Goes to the topmost of the answers in [paths]. False: none of them is on the page.
  bool focusFirst(Iterable<String> paths) {
    FocusNode? first;
    var top = double.infinity;
    for (final path in paths) {
      final box = _nodes[path]?.context?.findRenderObject();
      if (box is! RenderBox || !box.attached) continue;
      final y = box.localToGlobal(Offset.zero).dy;
      if (y < top) (first, top) = (_nodes[path], y);
    }
    if (first == null) return false;
    first.requestFocus();
    Scrollable.ensureVisible(first.context!, alignment: 0.2);
    return true;
  }
}

/// One question: its label (with the red star when it must be answered), the control, and what is wrong with the answer.
class IntakeAnswer extends StatefulWidget {
  const IntakeAnswer({
    super.key,
    required this.path,
    required this.label,
    required this.builder,
    required this.anchors,
    this.error,
    this.required = false,
  });

  /// Where the answer is in the payload, as the problems name it.
  final String path;
  final String label;
  final bool required;
  final String? error;
  final IntakeAnchors anchors;

  /// Builds the control, with [label] for the screen reader and [FocusNode] for [IntakeAnchors].
  final Widget Function(BuildContext context, FocusNode node, bool wrong)
  builder;

  @override
  State<IntakeAnswer> createState() => _IntakeAnswerState();
}

class _IntakeAnswerState extends State<IntakeAnswer> {
  final _node = FocusNode();

  @override
  void initState() {
    super.initState();
    widget.anchors._nodes[widget.path] = _node;
  }

  @override
  void didUpdateWidget(IntakeAnswer old) {
    super.didUpdateWidget(old);
    if (old.path != widget.path) {
      if (old.anchors._nodes[old.path] == _node) {
        old.anchors._nodes.remove(old.path);
      }
      widget.anchors._nodes[widget.path] = _node;
    }
  }

  @override
  void dispose() {
    if (widget.anchors._nodes[widget.path] == _node) {
      widget.anchors._nodes.remove(widget.path);
    }
    _node.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final error = widget.error;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (widget.label.isNotEmpty) ...[
          ExcludeSemantics(
            child: Text.rich(
              TextSpan(
                text: widget.label,
                children: [
                  if (widget.required)
                    const TextSpan(
                      text: ' *',
                      style: TextStyle(color: AppColors.red),
                    ),
                ],
              ),
              style: const TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w600,
                color: AppColors.ink2,
              ),
            ),
          ),
          const SizedBox(height: 6),
        ],
        widget.builder(context, _node, error != null),
        if (error != null) ...[
          const SizedBox(height: 4),
          Semantics(
            liveRegion: true,
            child: Text(
              error,
              key: Key('error-${widget.path}'),
              style: const TextStyle(
                fontSize: 14,
                fontWeight: FontWeight.w600,
                color: AppColors.dangerFg,
              ),
            ),
          ),
        ],
      ],
    );
  }
}

/// For the screen reader: the question and, when it must be answered, that it must.
String spokenLabel(String label, bool required) =>
    required ? '$label *' : label;

InputDecoration _box(bool wrong) {
  OutlineInputBorder line(Color color, double width) => OutlineInputBorder(
    borderRadius: _radius,
    borderSide: BorderSide(color: color, width: width),
  );
  final color = wrong ? AppColors.dangerFg : AppColors.controlLine;
  return InputDecoration(
    isDense: true,
    filled: true,
    fillColor: AppColors.surface,
    contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 14),
    border: line(color, 1),
    enabledBorder: line(color, wrong ? 2 : 1),
    focusedBorder: line(wrong ? AppColors.dangerFg : AppColors.navy, 2),
    counterText: '',
  );
}

enum IntakeInput {
  /// Words in the language of the app.
  words,
  arabic,
  english,

  /// Several lines.
  notes,

  /// These read from left to right, in Latin digits.
  id,
  phone,
  amount,
  count;

  bool get ltr => index >= IntakeInput.id.index;
}

/// A text box over one saved answer. The keyboard learns nothing of what is typed about a family.
class IntakeText extends StatefulWidget {
  const IntakeText({
    super.key,
    required this.value,
    required this.onChanged,
    required this.label,
    this.kind = IntakeInput.words,
    this.node,
    this.wrong = false,
    this.enabled = true,
  });
  final String value;
  final ValueChanged<String> onChanged;
  final String label;
  final IntakeInput kind;
  final FocusNode? node;
  final bool wrong;
  final bool enabled;

  @override
  State<IntakeText> createState() => _IntakeTextState();
}

class _IntakeTextState extends State<IntakeText> {
  late final _text = TextEditingController(text: widget.value);

  @override
  void didUpdateWidget(IntakeText old) {
    super.didUpdateWidget(old);
    // Only when something else than this box changed the answer.
    if (widget.value != _text.text) _text.text = widget.value;
  }

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final kind = widget.kind;
    return MergeSemantics(
      child: Semantics(
        label: widget.label,
        child: TextField(
          controller: _text,
          focusNode: widget.node,
          enabled: widget.enabled,
          onChanged: widget.onChanged,
          minLines: kind == IntakeInput.notes ? 5 : 1,
          maxLines: kind == IntakeInput.notes ? 12 : 1,
          textDirection: kind.ltr || kind == IntakeInput.english
              ? TextDirection.ltr
              : kind == IntakeInput.arabic
              ? TextDirection.rtl
              : null,
          keyboardType: switch (kind) {
            IntakeInput.notes => TextInputType.multiline,
            IntakeInput.phone => TextInputType.phone,
            IntakeInput.amount => const TextInputType.numberWithOptions(
              decimal: true,
            ),
            IntakeInput.count => TextInputType.number,
            _ => TextInputType.text,
          },
          textInputAction: kind == IntakeInput.notes
              ? TextInputAction.newline
              : TextInputAction.next,
          autocorrect: false,
          enableSuggestions: false,
          enableIMEPersonalizedLearning: false,
          inputFormatters: [if (kind.ltr) const LatinDigits()],
          style: const TextStyle(fontSize: 16, color: AppColors.ink),
          decoration: _box(widget.wrong),
        ),
      ),
    );
  }
}

/// A date in three boxes, typed from the family's papers. The answer is `YYYY-MM-DD` in Latin digits; while a box is empty, it is
/// what was typed so far, which no check takes for a date.
class IntakeDate extends StatefulWidget {
  const IntakeDate({
    super.key,
    required this.value,
    required this.onChanged,
    required this.label,
    this.node,
    this.wrong = false,
    this.enabled = true,
  });
  final String value;
  final ValueChanged<String> onChanged;
  final String label;
  final FocusNode? node;
  final bool wrong;
  final bool enabled;

  @override
  State<IntakeDate> createState() => _IntakeDateState();
}

class _IntakeDateState extends State<IntakeDate> {
  late final _parts = [
    for (final part in _split(widget.value)) TextEditingController(text: part),
  ];

  /// Year, month and day.
  static List<String> _split(String value) =>
      [...value.split('-'), '', '', ''].sublist(0, 3);

  String get _value {
    final [year, month, day] = [for (final p in _parts) p.text];
    if (year.isEmpty && month.isEmpty && day.isEmpty) return '';
    if (year.length < 4 || month.isEmpty || day.isEmpty) {
      return '$year-$month-$day';
    }
    return '$year-${month.padLeft(2, '0')}-${day.padLeft(2, '0')}';
  }

  @override
  void didUpdateWidget(IntakeDate old) {
    super.didUpdateWidget(old);
    if (widget.value == _value) return;
    for (final (i, part) in _split(widget.value).indexed) {
      _parts[i].text = part;
    }
  }

  @override
  void dispose() {
    for (final p in _parts) {
      p.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    Widget part(int i, String name, int length) => Expanded(
      flex: length + 1,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ExcludeSemantics(
            child: Text(
              name,
              style: const TextStyle(fontSize: 13, color: AppColors.slate),
            ),
          ),
          const SizedBox(height: 2),
          MergeSemantics(
            child: Semantics(
              label: '${widget.label}: $name',
              child: TextField(
                key: Key(const ['date-year', 'date-month', 'date-day'][i]),
                controller: _parts[i],
                focusNode: i == 2 ? widget.node : null,
                enabled: widget.enabled,
                onChanged: (_) => widget.onChanged(_value),
                keyboardType: TextInputType.number,
                textInputAction: TextInputAction.next,
                textDirection: TextDirection.ltr,
                textAlign: TextAlign.center,
                autocorrect: false,
                enableSuggestions: false,
                enableIMEPersonalizedLearning: false,
                inputFormatters: [
                  const LatinDigits(),
                  FilteringTextInputFormatter.digitsOnly,
                  LengthLimitingTextInputFormatter(length),
                ],
                style: const TextStyle(fontSize: 16, color: AppColors.ink),
                decoration: _box(widget.wrong).copyWith(
                  contentPadding: const EdgeInsets.symmetric(
                    horizontal: 4,
                    vertical: 14,
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        part(2, t.field_intake_day, 2),
        const SizedBox(width: 8),
        part(1, t.field_intake_month, 2),
        const SizedBox(width: 8),
        part(0, t.field_intake_year, 4),
      ],
    );
  }
}

/// One of many: the select of the mockup. It opens the choices in a sheet, where long texts and large letters fit.
class IntakeSelect extends StatelessWidget {
  const IntakeSelect({
    super.key,
    required this.value,
    required this.options,
    required this.onChanged,
    required this.label,
    this.node,
    this.wrong = false,
  });
  final String value;
  final List<(String, String)> options;

  /// Null: the answer is fixed.
  final ValueChanged<String>? onChanged;
  final String label;
  final FocusNode? node;
  final bool wrong;

  Future<void> _open(BuildContext context) async {
    final picked = await pickOne(
      context,
      title: label,
      options: options,
      value: value,
    );
    if (picked != null && picked != value) onChanged!(picked);
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final chosen = options.where((o) => o.$1 == value).firstOrNull?.$2;
    final on = onChanged != null;
    return MergeSemantics(
      child: Semantics(
        label: label,
        button: true,
        enabled: on,
        child: InkWell(
          focusNode: node,
          borderRadius: _radius,
          onTap: on ? () => _open(context) : null,
          child: Container(
            constraints: const BoxConstraints(minHeight: 48),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: on ? AppColors.surface : AppColors.lineSoft,
              border: Border.all(
                color: wrong ? AppColors.dangerFg : AppColors.controlLine,
                width: wrong ? 2 : 1,
              ),
              borderRadius: _radius,
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    chosen ?? t.intake_choose,
                    style: TextStyle(
                      fontSize: 16,
                      color: chosen == null ? AppColors.slate2 : AppColors.ink,
                    ),
                  ),
                ),
                if (on) const DownChevron(),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// A sheet with [options]; null when the person closed it.
Future<String?> pickOne(
  BuildContext context, {
  required String title,
  required List<(String, String)> options,
  String value = '',
}) => showModalBottomSheet<String>(
  context: context,
  useSafeArea: true,
  isScrollControlled: true,
  showDragHandle: true,
  backgroundColor: AppColors.surface,
  builder: (sheet) => SingleChildScrollView(
    padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text(
          title,
          style: Theme.of(sheet).textTheme.titleMedium
              ?.copyWith(color: AppColors.navy, fontSize: 18),
        ),
        const SizedBox(height: 8),
        for (final (id, text) in options)
          Semantics(
            inMutuallyExclusiveGroup: true,
            selected: id == value,
            child: ListTile(
              key: Key('option-$id'),
              contentPadding: const EdgeInsets.symmetric(horizontal: 4),
              title: Text(
                text,
                style: TextStyle(
                  fontSize: 16,
                  fontWeight: id == value ? FontWeight.w700 : FontWeight.w400,
                  color: AppColors.ink,
                ),
              ),
              trailing: id == value
                  ? const TickMark(color: AppColors.navy)
                  : null,
              onTap: () => Navigator.pop(sheet, id),
            ),
          ),
      ],
    ),
  ),
);

/// Asks before something is deleted. The safe answer is the plain one.
Future<bool> askDelete(
  BuildContext context, {
  required String title,
  required String body,
  required String yes,
}) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: AppColors.surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
        title: Text(title),
        titleTextStyle: Theme.of(ctx).textTheme.headlineMedium
            ?.copyWith(color: AppColors.navy),
        content: SingleChildScrollView(child: Text(body)),
        actions: [
          TextButton(
            key: const Key('ask-no'),
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(AppLocalizations.of(ctx).common_cancel),
          ),
          TextButton(
            key: const Key('ask-yes'),
            onPressed: () => Navigator.pop(ctx, true),
            style: TextButton.styleFrom(foregroundColor: AppColors.dangerFg),
            child: Text(yes),
          ),
        ],
      ),
    ) ??
    false;

/// A photo or signature that is saved, opened from its sealed file.
class IntakePreview extends StatefulWidget {
  const IntakePreview({
    super.key,
    required this.files,
    required this.id,
    this.height = 120,
  });
  final IntakeFileStore files;
  final String id;
  final double height;

  @override
  State<IntakePreview> createState() => _IntakePreviewState();
}

class _IntakePreviewState extends State<IntakePreview> {
  late Future<Uint8List?> _bytes = widget.files.read(widget.id);

  @override
  void didUpdateWidget(IntakePreview old) {
    super.didUpdateWidget(old);
    if (old.id != widget.id) _bytes = widget.files.read(widget.id);
  }

  @override
  Widget build(BuildContext context) => FutureBuilder<Uint8List?>(
    future: _bytes,
    builder: (context, state) => Container(
      height: widget.height,
      width: double.infinity,
      decoration: BoxDecoration(
        color: AppColors.surface,
        border: Border.all(color: AppColors.line),
        borderRadius: BorderRadius.circular(8),
      ),
      padding: const EdgeInsets.all(4),
      child: state.data == null
          ? null
          : Image.memory(
              state.data!,
              fit: BoxFit.contain,
              gaplessPlayback: true,
              semanticLabel: AppLocalizations.of(context)
                  .field_intake_photoPreview,
              errorBuilder: (_, _, _) => const SizedBox.shrink(),
            ),
    ),
  );
}
