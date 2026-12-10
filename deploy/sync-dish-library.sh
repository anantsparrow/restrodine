#!/bin/sh
# Copies the shared dish photo library to this machine (DISH_LIBRARY_DIR). Files already here are skipped, so
# running it again after new photos are made only fetches the new ones. manifest.json goes last, so the API never
# lists a photo before its file is on disk.
#   sh deploy/sync-dish-library.sh [dest]      (default /srv/restrodine-dish-library/v1)
set -eu
SRC="${DISH_LIBRARY_SRC:-https://cdn.simuphish.services/restrodine/dish-library/v1}"
DEST="${1:-/srv/restrodine-dish-library/v1}"
mkdir -p "$DEST"
find "$DEST" -name '*.part' -delete
curl -fsS "$SRC/manifest.json" -o "$DEST/.manifest.new"
python3 - "$DEST/.manifest.new" <<'PY' > "$DEST/.files"
import json, sys
m = json.load(open(sys.argv[1])); base = m["base"].rstrip("/")
for d in m["dishes"].values():
    for im in d["images"]:
        for u in (im["url"], im["thumb"]):
            print(u[len(base) + 1:])
PY
cd "$DEST"
while read -r rel; do [ -s "$rel" ] || echo "$rel"; done < .files | \
  xargs -P 16 -I{} sh -c 'mkdir -p "$(dirname "$1")" && curl -fsS --retry 3 "$2/$1" -o "$1.part" && mv "$1.part" "$1"' _ {} "$SRC"
missing=$(while read -r rel; do [ -s "$rel" ] || echo "$rel"; done < .files | wc -l | tr -d ' ')
[ "$missing" = 0 ] || { echo "dish library: $missing files failed to download; manifest not updated" >&2; exit 1; }
mv .manifest.new manifest.json && rm -f .files
echo "dish library: $(find . -name '*.webp' | wc -l | tr -d ' ') photos in $DEST"
