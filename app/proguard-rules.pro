# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Keep Kotlin and Coroutines classes
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod
-keepclassmembers class * {
    @com.squareup.moshi.* <fields>;
    @com.squareup.moshi.* <methods>;
}

# Keep Data Models and Retrofit interfaces
-keep class com.example.data.model.** { *; }
-keep interface com.example.data.remote.BigiGptApiService { *; }
-keep class com.example.data.remote.** { *; }

# Moshi rules
-keep class com.squareup.moshi.** { *; }
-keep interface com.squareup.moshi.** { *; }
-dontwarn com.squareup.moshi.**

# Retrofit rules
-keep class retrofit2.** { *; }
-keepclasseswithmembers class * {
    @retrofit2.http.* <methods>;
}
-dontwarn retrofit2.**

# OkHttp rules
-dontwarn okhttp3.**
-dontwarn okio.**

# Myket In-App Billing AIDL and Billing Manager
-keep class ir.mservices.market.** { *; }
-keep interface ir.mservices.market.** { *; }
-keep class com.android.vending.billing.** { *; }
-keep interface com.android.vending.billing.** { *; }
-keep class com.example.billing.** { *; }
