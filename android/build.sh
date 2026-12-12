#!/usr/bin/env bash
set -euo pipefail

project="$(cd "$(dirname "$0")" && pwd)"
sdk="${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK directory}"
jdk="${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
tools="$sdk/build-tools/35.0.0"
platform="$sdk/platforms/android-35/android.jar"
signing="$project/signing"
dist="$project/dist"
stage="$(mktemp -d "${TMPDIR:-/tmp}/juee-apk-XXXXXX")"
trap 'rm -rf "$stage"' EXIT
umask 077
mkdir -p "$signing" "$dist" "$stage/classes" "$stage/dex" "$stage/res/mipmap"
if [[ ! -s "$signing/password" ]]; then
  openssl rand -hex 24 > "$signing/password"
fi
export JUEE_ANDROID_KEY_PASSWORD
JUEE_ANDROID_KEY_PASSWORD="$(cat "$signing/password")"
if [[ ! -s "$signing/release.p12" ]]; then
  "$jdk/bin/keytool" -genkeypair -keystore "$signing/release.p12" -storetype PKCS12 -storepass:env JUEE_ANDROID_KEY_PASSWORD \
    -keyalg RSA -keysize 3072 -validity 10000 -alias juee-pos -dname 'CN=JUEE POS' >/dev/null
fi
sips -z 192 192 "$project/../website/src/assets/mark.png" --out "$stage/res/mipmap/mark.png" >/dev/null
"$tools/aapt2" compile --dir "$stage/res" -o "$stage/resources.zip"
"$tools/aapt2" link --manifest "$project/AndroidManifest.xml" -I "$platform" --min-sdk-version 26 \
  --target-sdk-version 35 --auto-add-overlay -o "$stage/base.apk" "$stage/resources.zip"
"$jdk/bin/javac" --release 8 -encoding UTF-8 -classpath "$platform" -d "$stage/classes" "$project/src/vn/juee/pos/"*.java
export PATH="$jdk/bin:$PATH"
"$tools/d8" --min-api 26 --lib "$platform" --output "$stage/dex" "$stage/classes/vn/juee/pos/"*.class
zip -q -j "$stage/base.apk" "$stage/dex/classes.dex"
"$tools/zipalign" -f 4 "$stage/base.apk" "$stage/aligned.apk"
"$tools/apksigner" sign --ks "$signing/release.p12" --ks-pass env:JUEE_ANDROID_KEY_PASSWORD \
  --out "$stage/signed.apk" "$stage/aligned.apk"
"$tools/apksigner" verify --verbose "$stage/signed.apk"
mv "$stage/signed.apk" "$dist/JUEE-POS-Android.apk"
chmod 644 "$dist/JUEE-POS-Android.apk"
