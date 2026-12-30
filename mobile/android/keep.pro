-keep class org.focus.mobile.** extends android.app.Activity { *; }
-keep class org.focus.mobile.** extends android.app.Service { *; }
-keep class org.focus.mobile.ApkProvider extends android.content.ContentProvider { *; }

# Compile-only annotations and the unused WebViewAssetLoader builder.
-dontwarn androidx.annotation.**
-dontwarn androidx.core.util.Pair

# JSch reflects on algorithms, key readers and package-private auth constructors.
-keep,allowoptimization class com.jcraft.jsch.** { <init>(); }
# Desktop-only adapters. Focus uses direct TCP sockets and public-key authentication.
-dontwarn org.newsclub.net.unix.**
-dontwarn com.sun.jna.**
-dontwarn org.apache.logging.log4j.**
-dontwarn org.slf4j.**
-dontwarn org.ietf.jgss.**
