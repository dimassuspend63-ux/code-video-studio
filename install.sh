#!/data/data/com.termux/files/usr/bin/bash
set -e

CYAN='\033[1;36m'
VIOLET='\033[1;35m'
GREEN='\033[1;32m'
DIM='\033[0;90m'
RESET='\033[0m'

echo ""
echo -e "${CYAN}╭─────────────────────────────────────────╮${RESET}"
echo -e "${CYAN}│  ◆ CODE → VIDEO v4.4.1 · DMsDev Studio    │${RESET}"
echo -e "${CYAN}│    Auto Installer Termux (Android)      │${RESET}"
echo -e "${CYAN}╰─────────────────────────────────────────╯${RESET}"
echo ""

echo -e "${VIOLET}[1/5]${RESET} Update & upgrade Termux..."
pkg update -y && pkg upgrade -y

echo -e "${VIOLET}[2/5]${RESET} Install paket (nodejs, ffmpeg, git, unzip, curl)..."
pkg install -y nodejs ffmpeg git unzip curl

echo -e "${VIOLET}[3/5]${RESET} Cek izin penyimpanan HP..."
if [ ! -r /sdcard/Download ]; then
  echo -e "${DIM}Izinkan akses penyimpanan di pop-up Android yang muncul...${RESET}"
  termux-setup-storage || true
  sleep 2
fi

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
echo -e "${VIOLET}[4/5]${RESET} Menyiapkan folder kerja di ${APP_DIR}..."
mkdir -p "$APP_DIR/outputs" "$APP_DIR/tmp" "$APP_DIR/models"

echo -e "${VIOLET}[5/5]${RESET} Membuat shortcut Termux:Widget..."
mkdir -p "$HOME/.shortcuts/tasks"

cat << SHORTCUT_EOF > "$HOME/.shortcuts/CodeVideo.sh"
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock 2>/dev/null || true
cd "$APP_DIR" || exit 1
(sleep 1.2 && am start -a android.intent.action.VIEW -d http://localhost:3000 --es com.android.browser.application_id com.termux >/dev/null 2>&1) &
node server.js
exit 0
SHORTCUT_EOF

cat << 'STOP_EOF' > "$HOME/.shortcuts/tasks/StopCodeVideo.sh"
#!/data/data/com.termux/files/usr/bin/bash
pkill -f "node server.js" 2>/dev/null || true
termux-wake-unlock 2>/dev/null || true
exit 0
STOP_EOF

chmod +x "$HOME/.shortcuts/CodeVideo.sh" "$HOME/.shortcuts/tasks/StopCodeVideo.sh" "$APP_DIR/install.sh"

echo ""
echo -e "${GREEN}✓ Instalasi selesai!${RESET}"
echo -e "  • Jalankan manual : ${CYAN}cd \"$APP_DIR\" && node server.js${RESET}"
echo -e "  • Buka di browser : ${CYAN}http://localhost:3000${RESET}"
echo -e "  • Pakai Widget    : tambahkan widget ${CYAN}CodeVideo.sh${RESET} & ${CYAN}StopCodeVideo.sh${RESET}"
echo -e "${DIM}  Tip: Simpan sebagai aplikasi lewat menu Chrome → Tambahkan ke layar utama.${RESET}"
echo ""
