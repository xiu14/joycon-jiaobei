import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val versionProps = Properties().apply {
    rootProject.file("version.properties").inputStream().use { load(it) }
}

// CI sets JIAOBEI_KEYSTORE (+ passwords) from Actions Secrets; without it the
// build falls back to the local debug key, which cannot update the installed app.
val releaseKeystore: String? = System.getenv("JIAOBEI_KEYSTORE")?.takeIf { it.isNotBlank() }

android {
    namespace = "party.biatch.jiaobei"
    compileSdk = 36

    defaultConfig {
        applicationId = "party.biatch.jiaobei"
        minSdk = 31 // InputDevice.getSensorManager() / getVibratorManager()
        targetSdk = 36
        versionCode = versionProps.getProperty("versionCode").toInt()
        versionName = versionProps.getProperty("versionName")
    }

    signingConfigs {
        create("release") {
            if (releaseKeystore != null) {
                storeFile = file(releaseKeystore)
                storePassword = System.getenv("JIAOBEI_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("JIAOBEI_KEY_ALIAS")
                keyPassword = System.getenv("JIAOBEI_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName(if (releaseKeystore != null) "release" else "debug")
        }
    }

    // The page lives in the repo's web/ directory and is shared with the browser probe.
    sourceSets {
        getByName("main") {
            assets.srcDir("$rootDir/../web")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core:1.13.1")
    implementation("androidx.webkit:webkit:1.12.1")
}
