/// `GET /api/field/config`.
class FieldConfig {
  const FieldConfig({
    required this.onlineTimeoutMs,
    required this.minAppVersion,
    required this.packageMaxAgeHours,
    required this.changesIntervalSeconds,
  });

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

  Duration get onlineTimeout => Duration(milliseconds: onlineTimeoutMs);
}
