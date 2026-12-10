plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "vn.vietbank.procurement.vietbank_procurement_360"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "vn.vietbank.procurement.vietbank_procurement_360"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        // flutter_secure_storage (Ghi nhớ mật khẩu, Android Keystore) cần Android 7.0 (API 24) trở lên.
        minSdk = maxOf(flutter.minSdkVersion, 24)
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    // Ky ban phat hanh bang keystore cua Vietbank, doc tu bien moi truong (khong luu mat khau trong repo):
    // VBP_KEYSTORE_FILE, VBP_KEYSTORE_PASSWORD, VBP_KEY_ALIAS, VBP_KEY_PASSWORD.
    // CI: dat keystore (base64) va mat khau trong GitHub Secrets. Thieu bien -> ky bang khoa debug (chi de thu).
    val releaseKeystore = System.getenv("VBP_KEYSTORE_FILE")?.takeIf { it.isNotBlank() && file(it).exists() }
    signingConfigs {
        if (releaseKeystore != null) {
            create("release") {
                storeFile = file(releaseKeystore)
                storePassword = System.getenv("VBP_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("VBP_KEY_ALIAS") ?: "vietbank-procurement"
                keyPassword = System.getenv("VBP_KEY_PASSWORD") ?: System.getenv("VBP_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            signingConfig = if (releaseKeystore != null) signingConfigs.getByName("release")
                            else signingConfigs.getByName("debug")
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
