import java.net.URI
import java.util.Locale
import org.gradle.api.GradleException

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.kotlin.compose)
}

fun validateBuildDefaultServerUrl(raw: String?): String {
    val original = raw.orEmpty()
    if (original.any { it.code < 0x20 || it.code == 0x7F || it.isISOControl() }) {
        throw GradleException("BOOTLEAGUE_DEFAULT_SERVER_URL contiene caracteres de control no permitidos.")
    }
    val trimmed = original.trim()
    if (trimmed.isEmpty()) return ""
    val uri = try {
        URI(trimmed)
    } catch (_: Exception) {
        throw GradleException("BOOTLEAGUE_DEFAULT_SERVER_URL no es una URL válida.")
    }
    val scheme = uri.scheme?.lowercase(Locale.ROOT)
    if (scheme != "http" && scheme != "https") {
        throw GradleException("BOOTLEAGUE_DEFAULT_SERVER_URL debe empezar por https:// (o http:// solo en localhost).")
    }
    if (uri.rawUserInfo != null) {
        throw GradleException("BOOTLEAGUE_DEFAULT_SERVER_URL no puede incluir usuario ni contraseña (userinfo).")
    }
    if (uri.rawQuery != null || uri.rawFragment != null) {
        throw GradleException("BOOTLEAGUE_DEFAULT_SERVER_URL no puede incluir parámetros de consulta ni fragmentos.")
    }
    val host = uri.host?.trim()?.lowercase(Locale.ROOT)
    if (host.isNullOrBlank()) {
        throw GradleException("BOOTLEAGUE_DEFAULT_SERVER_URL no incluye un host válido.")
    }
    if (uri.port != -1 && uri.port !in 1..65535) {
        throw GradleException("BOOTLEAGUE_DEFAULT_SERVER_URL contiene un puerto no válido.")
    }
    val strippedHost = host.removePrefix("[").removeSuffix("]").substringBefore("%").trimEnd('.')
    val isLoopback = strippedHost == "localhost" ||
        strippedHost == "127.0.0.1" ||
        strippedHost == "::1" ||
        strippedHost == "0:0:0:0:0:0:0:1"
    if (scheme == "http" && !isLoopback) {
        throw GradleException("BOOTLEAGUE_DEFAULT_SERVER_URL solo permite HTTP en loopback (localhost/127.0.0.1/::1); usa https://.")
    }
    val defaultPort = if (scheme == "https") 443 else 80
    val portPart = if (uri.port > 0 && uri.port != defaultPort) ":${uri.port}" else ""
    val path = uri.rawPath?.trimEnd('/') ?: ""
    return "$scheme://$host$portPart$path"
}

fun escapeJavaStringLiteral(value: String): String = value
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")
    .replace("\n", "")
    .replace("\r", "")

android {
    namespace = "es.bootleague.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "es.bootleague.tv"
        minSdk = 26
        targetSdk = 35
        versionCode = 11
        versionName = "0.4.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        val validatedDefaultServerUrl = validateBuildDefaultServerUrl(
            System.getenv("BOOTLEAGUE_DEFAULT_SERVER_URL"),
        )
        val escapedDefaultServerUrl = escapeJavaStringLiteral(validatedDefaultServerUrl)
        buildConfigField("String", "DEFAULT_SERVER_URL", "\"$escapedDefaultServerUrl\"")
    }

    signingConfigs {
        create("release") {
            val keystorePath = System.getenv("BOOTLEAGUE_KEYSTORE_PATH")
            if (!keystorePath.isNullOrBlank()) {
                storeFile = file(keystorePath)
                storePassword = System.getenv("BOOTLEAGUE_STORE_PASSWORD")
                keyAlias = System.getenv("BOOTLEAGUE_KEY_ALIAS")
                keyPassword = System.getenv("BOOTLEAGUE_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            val keystorePath = System.getenv("BOOTLEAGUE_KEYSTORE_PATH")
            if (!keystorePath.isNullOrBlank()) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all {
            it.systemProperty(
                "robolectric.dependency.repo.url",
                System.getProperty("robolectric.dependency.repo.url")
                    ?: "https://maven-central.storage-download.googleapis.com/maven2",
            )
        }
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.activity.ktx)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.tv.material)
    implementation(libs.androidx.tv.foundation)
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.exoplayer.hls)
    implementation(libs.media3.ui)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.kotlinx.serialization.json)

    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation("androidx.test:core:1.6.1")
    testImplementation("org.robolectric:robolectric:4.14.1")

    debugImplementation(libs.androidx.compose.ui.tooling.preview)
}

val verifyDefaultServerUrlValidator by tasks.registering {
    group = "verification"
    description = "Verifica en compilación que BOOTLEAGUE_DEFAULT_SERVER_URL rechaza credenciales, HTTP no loopback y URLs malformadas."
    doLast {
        check(validateBuildDefaultServerUrl(null) == "")
        check(validateBuildDefaultServerUrl("") == "")
        check(validateBuildDefaultServerUrl("   ") == "")
        check(validateBuildDefaultServerUrl("  https://TV.EXAMPLE.COM:8443/  ") == "https://tv.example.com:8443")
        check(validateBuildDefaultServerUrl("https://TV.EXAMPLE.COM:8443/") == "https://tv.example.com:8443")
        check(validateBuildDefaultServerUrl("https://tv.example.com:443/") == "https://tv.example.com")
        check(validateBuildDefaultServerUrl("http://127.0.0.1:8080/") == "http://127.0.0.1:8080")
        check(validateBuildDefaultServerUrl("http://localhost:8080") == "http://localhost:8080")
        check(validateBuildDefaultServerUrl("http://[::1]:8080") == "http://[::1]:8080")

        val rejectedCases = listOf(
            "\nhttps://tv.example.com",
            "https://tv.example.com\r",
            "\thttps://tv.example.com",
            "https://tv.example.com\t",
            "https://tv.example.com\n",
            "\u0000https://tv.example.com",
            "https://tv.example.com\u0000",
            "https://tv.example.com\u007F",
            "https://tv.ex\nample.com",
            "\n",
            "\t",
            "https://usuario:secreto@tv.example.com",
            "https://usuario@tv.example.com",
            "http://tv.example.com",
            "http://192.168.1.10:8080",
            "http://10.0.0.5:8080",
            "http://100.64.0.2:8080",
            "http://pc.casa.tail1234.ts.net:8080",
            "https://tv.example.com?token=abc",
            "https://tv.example.com#frag",
            "ftp://tv.example.com",
            ":::malformed:::",
        )
        for (bad in rejectedCases) {
            var threw = false
            try {
                validateBuildDefaultServerUrl(bad)
            } catch (_: GradleException) {
                threw = true
            }
            if (!threw) {
                throw GradleException("validateBuildDefaultServerUrl debía rechazar: $bad")
            }
        }
    }
}

tasks.matching { it.name == "testDebugUnitTest" || it.name == "check" }.configureEach {
    dependsOn(verifyDefaultServerUrlValidator)
}