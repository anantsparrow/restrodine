#!/bin/bash
# Builds nodejs-mobile v18.20.4 for Android arm64 WITH full ICU (Intl), the same way upstream CI does.
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq python3 gcc g++ make git curl unzip ca-certificates xz-utils >/dev/null
cd /work
[ -d ndk ] || { curl -fsSL -o ndk.zip https://dl.google.com/android/repository/android-ndk-r24-linux.zip && unzip -q ndk.zip && mv android-ndk-r24 ndk && rm ndk.zip; }
[ -d src ] || git clone -q --depth 1 --branch v18.20.4 https://github.com/nodejs-mobile/nodejs-mobile.git src
cd src
# The one change from upstream: full ICU instead of none.
sed -i 's/--with-intl=none/--with-intl=full-icu --download=all/' android_configure.py
grep -n "with-intl" android_configure.py
./android-configure /work/ndk 24 arm64
make -j6
mkdir -p /out
cp out/Release/lib.target/libnode.so /out/ 2>/dev/null || cp out/Release/obj.target/libnode.so /out/
ls -la /out
