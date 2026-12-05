#!/data/data/com.termux/files/usr/bin/bash
# Sets up the subtitle helper inside Termux on an Android TV box or phone,
# so the box reads the English track of what it plays by itself (no computer
# needed, also away from home). See README, "Sync to the played file".
#
# Needs, next to this script: embedded-helper.mjs, mkv-subs.mjs,
# ass-dialogue.mjs, and helper.env (copy helper.env.example and fill it in;
# on a box set HELPER_LAN=off).
#
# Storage: Termux, Node.js and ffmpeg take about 660 MB (ffmpeg reads MKV and
# MP4). Short on space: set HELPER_READER=js in helper.env and NO_FFMPEG=1
# when running this script - the JavaScript reader (mkv-subs.mjs, MKV only)
# then replaces ffmpeg, about 165 MB in all.
set -euo pipefail
export PREFIX=/data/data/com.termux/files/usr
export HOME=/data/data/com.termux/files/home
export PATH="$PREFIX/bin:$PATH"
SRC="$(cd "$(dirname "$0")" && pwd)"
APP="$HOME/stremio-helper"

# The base system that ships inside the Termux app can be older than the
# packages: upgrade it first, or node fails to start ("cannot locate symbol").
yes | pkg update -y >/dev/null 2>&1 || true
DEBIAN_FRONTEND=noninteractive apt-get full-upgrade -y --no-install-recommends -o Dpkg::Options::=--force-confnew >/dev/null
DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends nodejs-lts >/dev/null
if [ -z "${NO_FFMPEG:-}" ]; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg >/dev/null
  ffmpeg -version | head -1
fi
apt-get clean
node --version

mkdir -p "$APP" "$HOME/.termux/boot"
chmod 700 "$APP"
cp "$SRC/embedded-helper.mjs" "$SRC/mkv-subs.mjs" "$SRC/ass-dialogue.mjs" "$APP/"
cp "$SRC/helper.env" "$APP/.env"
chmod 600 "$APP/.env"

# Termux:Boot runs this at every boot (open the Termux:Boot app once after
# installing it). The wake lock keeps Android from stopping the helper.
cat > "$HOME/.termux/boot/start-stremio-helper.sh" <<'BOOT'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
cd "$HOME/stremio-helper" || exit 1
pkill -f embedded-helper.mjs 2>/dev/null
nohup node --env-file=.env embedded-helper.mjs >> helper.log 2>&1 &
BOOT
chmod 700 "$HOME/.termux/boot/start-stremio-helper.sh"
sh "$HOME/.termux/boot/start-stremio-helper.sh"
echo "helper installed and started; log: $APP/helper.log"
