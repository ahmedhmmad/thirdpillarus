import 'package:flutter/material.dart';

import '../l10n/app_localizations.dart';
import 'app_lock.dart';

/// Shows [child] only while the lock is open; locked, it builds nothing of the app, only the unlock prompt.
/// Also reports the app going to the background and coming back so [AppLock] can lock after its timeout.
class AppLockGate extends StatefulWidget {
  const AppLockGate({super.key, required this.lock, required this.child});

  final AppLock lock;
  final Widget child;

  @override
  State<AppLockGate> createState() => _AppLockGateState();
}

class _AppLockGateState extends State<AppLockGate> with WidgetsBindingObserver {
  bool _failed = false;
  bool _busy = false;
  bool _asked = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.lock.addListener(_changed);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.lock.removeListener(_changed);
    super.dispose();
  }

  void _changed() => setState(() {});

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_asked && widget.lock.locked) {
      _asked = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => _unlock());
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused ||
        state == AppLifecycleState.hidden) {
      widget.lock.didEnterBackground();
    } else if (state == AppLifecycleState.resumed) {
      widget.lock.didReturnToForeground();
      if (widget.lock.locked) _unlock();
    }
  }

  Future<void> _unlock() async {
    if (_busy || !mounted) return;
    setState(() => _busy = true);
    final ok = await widget.lock.unlock(
      reason: AppLocalizations.of(context).field_lock_prompt,
    );
    if (!mounted) return;
    setState(() {
      _busy = false;
      _failed = !ok;
    });
  }

  @override
  Widget build(BuildContext context) {
    if (!widget.lock.locked) return widget.child;
    final t = AppLocalizations.of(context);
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.lock_outline, size: 48),
                const SizedBox(height: 16),
                Text(
                  t.field_lock_title,
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                const SizedBox(height: 8),
                Text(t.field_lock_prompt, textAlign: TextAlign.center),
                if (_failed || widget.lock.unavailable) ...[
                  const SizedBox(height: 16),
                  Text(
                    widget.lock.unavailable
                        ? t.field_lock_unavailable
                        : t.field_lock_failed,
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ],
                const SizedBox(height: 24),
                FilledButton(
                  onPressed: _busy ? null : _unlock,
                  child: Text(t.field_lock_unlock),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
