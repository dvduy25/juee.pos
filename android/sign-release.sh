#!/usr/bin/env bash
# This step only needs the unsigned package, Android tools and the original signing key.
set -euo pipefail
: "${ANDROID_HOME:?Missing SDK}" "${JUEE_VERSION:?Missing version}" "${JUEE_VERSION_CODE:?Missing version code}"
tools="$ANDROID_HOME/build-tools/35.0.0"
input="${1:?Missing unsigned APK}"
out="${2:?Missing signed APK destination}"
keystore="${JUEE_KEYSTORE:-$(dirname "$0")/signing/release.p12}"
if [[ -z "${JUEE_ANDROID_KEY_PASSWORD:-}" ]]; then
  export JUEE_ANDROID_KEY_PASSWORD
  JUEE_ANDROID_KEY_PASSWORD="$(cat "$(dirname "$0")/signing/password")"
fi
test -s "$keystore"
manifest="$("$tools/aapt2" dump badging "$input" | sed -n '1p')"
[[ "$manifest" == "package: name='vn.juee.pos' versionCode='$JUEE_VERSION_CODE' versionName='$JUEE_VERSION'"* ]] || {
  echo 'Sai tên hoặc phiên bản ứng dụng.' >&2; exit 1;
}
unzip -tq "$input"
for entry in assets/juee-runtime.zip assets/licenses/ENGINE-SOURCES.txt lib/arm64-v8a/{libjuee_native_node,libjuee_mongo,libjuee_qemu,libjuee_argon2}.so; do
  unzip -Z1 "$input" "$entry" >/dev/null
done
"$tools/zipalign" -c 4 "$input"
stage="$(mktemp -d "${TMPDIR:-/tmp}/juee-sign-XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
"$tools/apksigner" sign --ks "$keystore" --ks-pass env:JUEE_ANDROID_KEY_PASSWORD --ks-key-alias juee-pos \
  --out "$stage/full.apk" "$input"
cert="$("$tools/apksigner" verify --print-certs "$stage/full.apk" | sed -n 's/^Signer #1 certificate SHA-256 digest: //p')"
[[ "$cert" == 30c22eebe18b5fe71c1933837fac6dc777ebf1a1f26801f3a1e10a16319e000e ]] || {
  echo 'Chữ ký không khớp bản đã phát hành.' >&2; exit 1;
}
mv "$stage/full.apk" "$out"
