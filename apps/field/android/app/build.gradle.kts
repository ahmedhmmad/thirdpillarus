import java.util.Properties

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// The upload key of a release: from the environment (scripts/field-release-apk.ps1 asks for the password and never writes it to
// disk), or from the ignored file android/key.properties. The environment is used only when it names all four values.
val uploadEnvironment = mapOf(
    "storeFile" to "BMS_UPLOAD_STORE_FILE",
    "storePassword" to "BMS_UPLOAD_STORE_PASSWORD",
    "keyAlias" to "BMS_UPLOAD_KEY_ALIAS",
    "keyPassword" to "BMS_UPLOAD_KEY_PASSWORD",
).mapValues { providers.environmentVariable(it.value).orNull }
val uploadProperties = Properties()
val uploadPropertiesFile = rootProject.file("key.properties")
if (uploadEnvironment.values.none { it.isNullOrBlank() }) {
    uploadEnvironment.forEach { (name, value) -> uploadProperties.setProperty(name, value) }
} else if (uploadPropertiesFile.isFile) {
    uploadPropertiesFile.inputStream().use { uploadProperties.load(it) }
}
val signingReady = listOf("storeFile", "storePassword", "keyAlias", "keyPassword")
    .all { !uploadProperties.getProperty(it).isNullOrBlank() }

// Check only when building a release. IDE sync and debug builds need no upload key.
val validateFieldReleaseSigning = tasks.register("validateFieldReleaseSigning") {
    doLast {
        check(signingReady) {
            "This release has no signing key, so it was not built. The holder of the upload key builds it with " +
                "scripts/field-release-apk.ps1 (docs/runbooks/field-app-release.md). For testing, build with --debug."
        }
    }
}
tasks.matching { it.name == "preReleaseBuild" }.configureEach {
    dependsOn(validateFieldReleaseSigning)
}

android {
    namespace = "us.thirdpillar.field"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // Release builds are the production app; every other build is the test app (staging) and adds ".test" below. Two packages,
        // so both fit on one phone. Test apps up to build 9 still have the production id: docs/runbooks/field-app-release.md.
        // The production id is permanent once an APK has been handed out. Keep both equal to FIELD_APP_ID in infra/lib/config.ts
        // and to AppAuthFlow.redirectUrl.
        applicationId = "us.thirdpillar.field"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = 26
        // flutter_appauth (Task 11) catches the sign-in redirect <application id>://auth.
        manifestPlaceholders["appAuthRedirectScheme"] = "us.thirdpillar.field"
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (signingReady) {
            create("release") {
                storeFile = rootProject.file(uploadProperties.getProperty("storeFile"))
                storePassword = uploadProperties.getProperty("storePassword")
                keyAlias = uploadProperties.getProperty("keyAlias")
                keyPassword = uploadProperties.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        release {
            signingConfig = signingConfigs.findByName("release")
        }
        // debug, and the profile build that Flutter adds
        matching { it.name != "release" }.configureEach {
            applicationIdSuffix = ".test"
            manifestPlaceholders["appAuthRedirectScheme"] = "us.thirdpillar.field.test"
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    // Generate an independent self-signed EC certificate for each local distribution hub.
    implementation("com.squareup.okhttp3:okhttp-tls:4.12.0")
}
