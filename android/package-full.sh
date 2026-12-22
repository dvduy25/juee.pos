#!/usr/bin/env bash
# Reuse only the verified ARM64 engine and compatibility libraries. Always rebuild the app.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${JUEE_VERSION:?Missing release version}" "${JUEE_VERSION_CODE:?Missing Android version code}"
[[ "$JUEE_VERSION_CODE" -gt 11 ]]
stage="$(mktemp -d "${TMPDIR:-/tmp}/juee-engine-XXXXXXXX")"
trap 'rm -rf "$stage"' EXIT
base="${JUEE_ENGINE_APK:-$stage/base.apk}"
if [[ -z "${JUEE_ENGINE_APK:-}" ]]; then
  curl --fail --location --silent --show-error --retry 3 --max-time 600 --proto '=https' \
    'https://github.com/dvduy25/juee.pos/releases/download/android-v0.3.7/JUEE-POS-Android-Full.apk' -o "$base"
fi
expected=fb975b229a4ecd58788c916e4bdc94820c5d2d61cfc85867d8e9c6ab2010af70
[[ "$(shasum -a 256 "$base" | cut -d' ' -f1)" == "$expected" ]] || { echo 'Sai mã kiểm tra bộ máy Android.' >&2; exit 1; }
unzip -q "$base" 'lib/arm64-v8a/*' 'assets/juee-runtime-links.txt' 'assets/licenses/*' 'assets/juee-runtime.zip' -d "$stage"
mv "$stage/assets/licenses" "$stage/notices"
unzip -q "$stage/assets/juee-runtime.zip" 'node_modules/@img/sharp-wasm32/*' 'node_modules/@emnapi/runtime/*' -d "$stage/mobile"
node -e 'const fs=require("node:fs");
  const m=JSON.parse(fs.readFileSync("frontend/.next/server/app/index.meta","utf8"));
  if(m.status!==307||m.headers?.location!=="/dashboard")throw Error("Rebuild the offline frontend");
  if(require(process.argv[1]).version!==require("./backend/package.json").dependencies.sharp)throw Error("Upgrade the Android sharp runtime");' \
  "$stage/mobile/node_modules/@img/sharp-wasm32/package.json"
mkdir -p "$stage/mobile/node_modules/@node-rs/argon2-android-arm64"
cp "$stage/lib/arm64-v8a/libjuee_argon2.so" "$stage/mobile/node_modules/@node-rs/argon2-android-arm64/argon2.android-arm64.node"
node android/pack-runtime.mjs "$PWD" "$stage" "$stage/mobile" "$stage/bundle"
JUEE_ANDROID_FULL_BUNDLE="$stage/bundle" JUEE_ANDROID_UNSIGNED=1 bash android/build.sh
