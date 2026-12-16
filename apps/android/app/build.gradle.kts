// Restrodine for Android. The app is a thin Kotlin shell around the same pieces as the Windows app:
//   - libnode.so (nodejs-mobile) runs runtime/main.mjs: the router, the screens and the local database,
//   - librdengine.so is the Go engine (server/cmd/restrodine-desktop built for android/arm64), started as a
//     program from the app's native library folder,
//   - Kotlin adds what only Android can do: the WebView, Bluetooth and USB printing, staying alive.
// The bundle (runtime + screens) and the native libraries are put in place by scripts/stage.mjs before
// Gradle runs; see README.md.
plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val appVersion = (System.getenv("RD_ANDROID_VERSION") ?: "0.1.0")
val appVersionCode = (System.getenv("RD_ANDROID_VERSION_CODE") ?: "1").toInt()

android {
    namespace = "net.restrodine.app"
    compileSdk = 35
    ndkVersion = "27.2.12479018"

    defaultConfig {
        applicationId = "net.restrodine.app"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = appVersion
        ndk { abiFilters += listOf("arm64-v8a") }
        externalNativeBuild {
            cmake {
                cppFlags += listOf("-std=c++17")
                // libnode.so (nodejs-mobile) needs libc++_shared.so. The default (c++_static) leaves it out of
                // the APK, and the app closes the moment it starts on every phone (0.1.0 to 0.1.3).
                arguments += listOf("-DANDROID_STL=c++_shared")
            }
        }
    }

    signingConfigs {
        create("release") {
            val ks = System.getenv("RD_KEYSTORE_FILE")
            if (ks != null) {
                storeFile = file(ks)
                storePassword = System.getenv("RD_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("RD_KEY_ALIAS")
                keyPassword = System.getenv("RD_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (System.getenv("RD_KEYSTORE_FILE") != null) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    externalNativeBuild { cmake { path = file("src/main/cpp/CMakeLists.txt") } }

    // libnode.so (nodejs-mobile) is packaged through CMake's imported library; the engine from src/main/jniLibs.

    // The engine is started as a program, so native libraries must be unpacked on install.
    packaging { jniLibs { useLegacyPackaging = true } }

    // The bundle is one zip: never compress it twice.
    androidResources { noCompress += listOf("zip") }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { buildConfig = true }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.nanohttpd:nanohttpd:2.3.1")
}
