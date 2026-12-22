# Kode -> Video v6.3.2 · DMsDev Studio

Aplikasi web lokal (PWA) untuk Termux (Android) yang merender animasi **3D Studio (Three.js)**, **2D Canvas (JavaScript)**, dan **Motion Studio berbasis layer (ala Alight Motion)** langsung menjadi file **MP4** menggunakan Node.js + FFmpeg — tanpa perlu PC, tanpa `node_modules` eksternal, dan tanpa biaya API.

Dibuat oleh **M. Dimas Abdurahman (`DMsDev`)**.

## Fitur Utama (`v6.3.2`)
- **Motion Studio (ala Alight Motion)** — Editor berbasis layer (sebelum render) dengan auto-hide inspector (preview membesar otomatis saat idle), tombol **Hapus** mengambang, keyframe ◆ + easing (`Linear`, `Ease In`, `Ease Out`, `In-Out`, `Bounce`), 9 bentuk vektor, teks/subtitle (font, warna, rata, stroke, shadow), blend modes, FX warna, PNG snapshot, dan simpan proyek `.am.json`.
- **Audio Asli Video + BGM Mix** — Saat ekspor MP4 dari Studio, audio asli dari layer video dan musik latar (BGM) otomatis di-mix via FFmpeg.
- **Nama File Otomatis Sesuai Judul** — Hasil render otomatis pakai judul proyek/kode + tanggal (`Bilik-Warnet-Nomor-7_20261222-1112.mp4`), bukan angka acak.
- **Ekspor Cepat + ETA Live** — Pilihan FPS ekspor (`15 / 24 / 30 fps`) dengan estimasi sisa waktu real-time.
- **3D Studio (`cinema3d.js`)** — Demo bawaan *Balap Kota Malam*, 4 preset scene, mobil sport prosedural, auto-recovery WebGL, dan integrasi Google Drive (`models/`).
- **2D Canvas Editor** — Editor kode animasi Canvas 2D dengan template siap pakai, panel properti, dan penyimpanan proyek lokal.
- **Monitor Performa Real-Time & Mode Ringan (HP Kentang)** — Pantau model HP, CPU %, RAM, GPU + FPS live, ukuran `outputs/` & `tmp/`, plus tombol ON/OFF polosan anti-lag.
- **Checkpoint & Resume + 0 Dependency** — Aman saat pindah ke aplikasi lain; hanya butuh Node.js >= 18 dan FFmpeg bawaan Termux.

## Cara Instal di Termux (Otomatis)
```bash
pkg update -y && pkg install -y git && git clone https://github.com/dimassuspend63-ux/code-video-studio.git ~/code-video && cd ~/code-video && bash install.sh
```

## Cara Menjalankan
```bash
cd ~/code-video && node server.js
```
Lalu buka `http://localhost:3000` di Chrome.

## Cara Update
```bash
cd ~/code-video && git pull
```
File pribadi seperti `outputs/` dan `drive_config.json` tidak akan tertimpa.

## Privasi & `.gitignore`
Folder `outputs/`, `tmp/`, `models/`, dan file `drive_config.json` tidak akan pernah ikut ter-upload saat `git push`.

## Lisensi
[MIT](LICENSE) © 2026 M. Dimas Abdurahman (`DMsDev`).
