#!/usr/bin/env bash
set -euo pipefail

project="$(cd "$(dirname "$0")" && pwd)"
sdk="${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK directory}"
jdk="${JAVA_HOME:?Set JAVA_HOME to JDK 21}"
tools="$sdk/build-tools/35.0.0"
platform="$sdk/platforms/android-${JUEE_ANDROID_PLATFORM:-35}/android.jar"
signing="$project/signing"
dist="${JUEE_ANDROID_OUTPUT_DIR:-$project/dist}"
stage="$(mktemp -d "${TMPDIR:-/tmp}/juee-apk-XXXXXX")"
trap 'rm -rf "$stage"' EXIT
umask 077
mkdir -p "$dist" "$stage/classes" "$stage/dex" "$stage/res/mipmap"
cp -R "$project/res/." "$stage/res/"
(cd "$project/.." && node -e 'require("sharp")("website/src/assets/mark.png").resize(192,192).png().toFile(process.argv[1])' "$stage/res/mipmap/mark.png")
"$tools/aapt2" compile --dir "$stage/res" -o "$stage/resources.zip"
link_options=()
artifact="JUEE-POS-Android.apk"
if [[ -n "${JUEE_ANDROID_FULL_BUNDLE:-}" ]]; then
  bundle="$(cd "$JUEE_ANDROID_FULL_BUNDLE" && pwd)"
  test -s "$bundle/assets/juee-runtime.zip"
  test -s "$bundle/assets/juee-runtime-links.txt"
  for library in libjuee_native_node.so libjuee_qemu.so libjuee_mongo.so libjuee_argon2.so; do
    test -s "$bundle/lib/arm64-v8a/$library"
  done
  version="${JUEE_VERSION:-0.3.7}"
  code="${JUEE_VERSION_CODE:-11}"
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && "$code" =~ ^[1-9][0-9]{0,9}$ && "$code" -le 2100000000 ]] || exit 1
  link_options=(-A "$bundle/assets" --version-code "$code" --version-name "$version" --replace-version)
  artifact="JUEE-POS-Android-Full.apk"
fi
"$tools/aapt2" link --manifest "$project/AndroidManifest.xml" -I "$platform" --min-sdk-version 26 \
  --target-sdk-version 35 --auto-add-overlay "${link_options[@]}" -o "$stage/base.apk" "$stage/resources.zip"
"$jdk/bin/javac" --release 8 -encoding UTF-8 -classpath "$platform" -d "$stage/classes" "$project/src/vn/juee/pos/"*.java
export PATH="$jdk/bin:$PATH"
"$tools/d8" --min-api 26 --lib "$platform" --output "$stage/dex" "$stage/classes/vn/juee/pos/"*.class
zip -q -j "$stage/base.apk" "$stage/dex/classes.dex"
if [[ -n "${JUEE_ANDROID_FULL_BUNDLE:-}" ]]; then
  (cd "$bundle" && zip -q -r -9 "$stage/base.apk" lib/arm64-v8a)
fi
"$tools/zipalign" -f 4 "$stage/base.apk" "$stage/aligned.apk"
if [[ "${JUEE_ANDROID_UNSIGNED:-}" == 1 ]]; then
  mv "$stage/aligned.apk" "$dist/${artifact%.apk}-unsigned.apk"
  exit 0
fi
if [[ ! -s "$signing/password" || ! -s "$signing/release.p12" ]]; then
  echo 'Thiếu khóa ký gốc của JUEE POS. Dừng để tránh tạo APK không cài nâng cấp được.' >&2
  exit 1
fi
export JUEE_ANDROID_KEY_PASSWORD
JUEE_ANDROID_KEY_PASSWORD="$(cat "$signing/password")"
"$tools/apksigner" sign --ks "$signing/release.p12" --ks-pass env:JUEE_ANDROID_KEY_PASSWORD \
  --out "$stage/signed.apk" "$stage/aligned.apk"
"$tools/apksigner" verify --verbose "$stage/signed.apk"
mv "$stage/signed.apk" "$dist/$artifact"
chmod 644 "$dist/$artifact"
