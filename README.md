# Code → Video v4.4.1 · DMsDev Studio

Aplikasi web lokal (**PWA**) untuk **Termux (Android)** yang merender animasi **3D Studio (Three.js)** dan **2D Canvas (JavaScript)** langsung menjadi file **MP4** memakai Node.js + FFmpeg — tanpa perlu PC dan tanpa biaya API.

Dibuat oleh **M. Dimas Abdurahman (`DMsDev`)**.

## Fitur Utama
- **3D Studio (`cinema3d.js`)** — Demo bawaan *Balap Kota Malam* dengan 2 mobil sport 3D prosedural (`type: "car"`), lampu neon hemat GPU, langit kota, partikel, dan auto-recovery jika WebGL di-reset Android.
- **2D Canvas Editor** — Tulis atau pilih template kode animasi JavaScript 2D dengan panel properti dan penyimpanan proyek lokal.
- **Checkpoint & Resume** — Frame render tersimpan di `tmp/` Termux, jadi tetap aman dilanjutkan kalau berpindah aplikasi.
- **Navbar Liquid Glass** — Bisa diklik atau digeser langsung dengan jari, lengkap dengan ikon SVG seragam dan 3 pilihan tema warna (`Cyan/Violet`, `Emerald`, `Crimson`).
- **Preset Render 1-Klik** — `Cepat (540p · 24fps)`, `Shorts HD (720p · 30fps)`, dan `Pro Max (1080p · 30fps)` + kecepatan preview `0.5x / 1x / 2x`.
- **Manajemen Storage di Tab Galeri** — Lihat ukuran `outputs/` & `tmp/` serta bersihkan cache `tmp/` langsung dari aplikasi.
- **100% Tanpa Dependency npm Eksternal** — Hanya butuh Node.js ≥ 18 dan FFmpeg bawaan Termux.

## Cara Install di Termux (Otomatis)

Jalankan perintah ini di Termux (ganti `<USERNAME>` dan `<NAMA_REPO>` dengan URL repo GitHub kamu):

```bash
pkg update -y && pkg install -y git && git clone https://github.com/dimassuspend63-ux/code-video-studio.git ~/code-video && cd ~/code-video && bash install.sh
```

Script `install.sh` otomatis akan:
1. Menjalankan `pkg update -y && pkg upgrade -y`
2. Menginstal `nodejs`, `ffmpeg`, `git`, `unzip`, dan `curl`
3. Meminta izin penyimpanan Android (`termux-setup-storage`)
4. Menyiapkan folder `outputs/`, `tmp/`, dan `models/`
5. Membuat shortcut **Termux:Widget**:
   - `~/.shortcuts/CodeVideo.sh` (menyalakan server & memakai ulang 1 tab Chrome yang sama)
   - `~/.shortcuts/tasks/StopCodeVideo.sh` (menghentikan server dengan bersih)

## Cara Menjalankan
- **Lewat Termux**:
  ```bash
  cd ~/code-video && node server.js
  ```
  Lalu buka `http://localhost:3000` di Chrome.
- **Lewat Termux:Widget**: Tambahkan widget `CodeVideo.sh` (Start) dan `StopCodeVideo.sh` (Stop) ke layar utama HP.

## Cara Update
```bash
cd ~/code-video && git pull
```
File pribadi seperti `outputs/` dan `drive_config.json` tidak akan tertimpa.

## Privasi & `.gitignore`
Repo ini sudah dilengkapi `.gitignore` sehingga:
- Video hasil render di `outputs/` (`.mp4`)
- Cache frame di `tmp/`
- Konfigurasi Google Drive `drive_config.json`
- Aset model lokal `models/*.glb` / `*.hdr`

**tidak akan pernah ikut ter-upload** saat kamu melakukan `git push` ke GitHub.

## Lisensi
[MIT License](LICENSE) © 2026 M. Dimas Abdurahman (`DMsDev`).
