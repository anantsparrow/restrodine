# Restrodine for Android

One app for the whole restaurant: owners, managers, cashiers and waiters sign in and see what their role
allows, as on the website. Like the Windows app it keeps its own copy of the restaurant, so billing,
kitchen tickets and the cash register carry on without internet and sync when it is back.

## How it is put together

| Piece | Where | What it does |
| --- | --- | --- |
| Kotlin shell | `app/src/main/java` | WebView on `http://127.0.0.1:47830`, foreground service, Bluetooth and USB printing, in-app browser |
| Node (nodejs-mobile 18) | `runtime/main.mjs` | the router (online: restrodine.net, offline: the engine), the screens (Next.js) |
| Local database | `runtime/db.mjs` | PGlite (Postgres in WebAssembly) on a Unix socket in the app's private folder |
| Engine | `server/cmd/restrodine-desktop` | the same Go engine as Windows, built for android/arm64 as `librdengine.so` |

Nothing leaves the app: Restrodine's own pages (also restrodine.net links) open in the app's screen, other web
pages (payment pages, help) open in the app's own browser screen with a close button. Only links meant for
another app (phone calls, WhatsApp, UPI apps) hand over to that app.

Printers: Bluetooth printers paired in the phone's settings (`bt:<MAC>`), USB printers through an OTG cable
(`usb:<vendor>:<product>`), and network printers (`host:9100`). Other phones and computers of the restaurant
can send their tickets to this phone's printers, like with the Windows app.

## Building

There is no Android SDK on the development Mac: the APK is built by GitHub Actions (`.github/workflows/android.yml`,
run it from the Actions tab with a version name and code, or push a tag `android-v0.1.0`).

Locally, `node scripts/stage.mjs` puts everything in place (`libnode`, `engine`, `web`, `runtime`, `bundle` steps)
and `gradle assembleRelease` builds, with an Android SDK, NDK 27 and JDK 17.

Signing: phones only install an update signed with the same key as the installed app. The release key is
kept off GitHub as well as in the repository secrets `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Never replace it.
