/// `GET /api/field/config`.
class FieldConfig {
  const FieldConfig({
    required this.onlineTimeoutMs,
    required this.minAppVersion,
    required this.packageMaxAgeHours,
    required this.changesIntervalSeconds,
  });

  /// What the app assumes until the server has been asked: the 3000 ms of plan call 14 and the server's own values.
  const FieldConfig.defaults()
    : onlineTimeoutMs = 3000,
      minAppVersion = '0.0.0',
      packageMaxAgeHours = 24,
      changesIntervalSeconds = 60;

  factory FieldConfig.fromJson(Map<String, dynamic> j) => FieldConfig(
    onlineTimeoutMs: (j['onlineTimeoutMs'] as num).toInt(),
    minAppVersion: j['minAppVersion'] as String,
    packageMaxAgeHours: (j['packageMaxAgeHours'] as num).toInt(),
    changesIntervalSeconds: (j['changesIntervalSeconds'] as num).toInt(),
  );

  final int onlineTimeoutMs;
  final String minAppVersion;
  final int packageMaxAgeHours;
  final int changesIntervalSeconds;

  Duration get packageMaxAge => Duration(hours: packageMaxAgeHours);
  Duration get changesInterval => Duration(seconds: changesIntervalSeconds);

  Duration get onlineTimeout => Duration(milliseconds: onlineTimeoutMs);
}
