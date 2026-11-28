#!/usr/bin/env bash
# Build Android (APK/AAB) hoac iOS. CHUA CHAY THU trong moi truong hien tai (khong co Android SDK / Xcode).
# Dung: scripts/build-mobile.sh android|ios https://host/api/v1
set -euo pipefail
target="${1:?android|ios}"; api="${2:?API base url}"
cd "$(dirname "$0")/../frontend"
flutter pub get
flutter test
case "$target" in
  android)
    flutter build apk --release --dart-define=API_BASE_URL="$api"
    flutter build appbundle --release --dart-define=API_BASE_URL="$api"
    echo "Can keystore that de ky ban phat hanh (android/key.properties, KHONG commit)." ;;
  ios)
    flutter build ipa --release --dart-define=API_BASE_URL="$api"
    echo "Can Apple Developer account, certificate va provisioning profile de ky/TestFlight." ;;
  *) echo "target khong hop le"; exit 1 ;;
esac
