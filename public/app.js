(() => {
  const $ = (id) => document.getElementById(id);
  let activeJobId = "";
  let activeAbort = null;
  let wakeLock = null;
  let keepAliveCtx = null;
  let keepAliveOsc = null;
  let resumeJob = null;

  function startKeepAliveAudio() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!keepAliveCtx) keepAliveCtx = new AC();
      if (keepAliveCtx.state === "suspended") keepAliveCtx.resume().catch(() => {});
      if (keepAliveOsc) return;
      const osc = keepAliveCtx.createOscillator();
      const gain = keepAliveCtx.createGain();
      gain.gain.value = 0.0001;
      osc.frequency.value = 40;
      osc.connect(gain);
      gain.connect(keepAliveCtx.destination);
      osc.start();
      keepAliveOsc = osc;
    } catch (_) {}
  }

  function stopKeepAliveAudio() {
    try {
      if (keepAliveOsc) { keepAliveOsc.stop(); keepAliveOsc.disconnect(); keepAliveOsc = null; }
    } catch (_) {}
  }

  async function checkPendingJobs() {
    try {
      const r = await fetch("/api/render/jobs");
      if (!r.ok) return;
      const d = await r.json();
      const banner = $("resumeBanner");
      if (!banner) return;
      const job = (d.jobs || []).find((j) => j.nextFrame > 0 && (!j.total || j.nextFrame < j.total));
      if (!job) {
        banner.classList.add("hidden");
        resumeJob = null;
        return;
      }
      resumeJob = job;
      const txt = job.total
        ? `Render tersimpan: Frame ${job.nextFrame} / ${job.total} (${Math.round((job.nextFrame / job.total) * 100)}%).`
        : `Render tersimpan: ${job.nextFrame} frame di Termux.`;
      $("resumeText").textContent = txt;
      banner.classList.remove("hidden");
    } catch (_) {}
  }

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.isRendering && "wakeLock" in navigator) {
      navigator.wakeLock.request("screen").then((l) => { if (state.isRendering) wakeLock = l; }).catch(() => {});
    }
  });

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function setRenderLocked(locked) {
    document.querySelectorAll(".chip-row .chip").forEach((b) => (b.disabled = locked));
    for (const id of [
      "btnC3dApply", "btnC3dLoadDefault", "btnC3dImport",
      "btnPickAudio", "btnClearAudio", "customDuration", "btnUnifiedRender",
      "btnUnifiedPlay", "c3dScrub", "btnReset", "btnPropsDefault",
      "btnImport", "templateSelect", "codeEditor"
    ]) {
      if ($(id)) $(id).disabled = locked;
    }
    document.querySelectorAll("#propsList input, #propsList select, #propsList textarea").forEach((el) => {
      el.disabled = locked;
    });
  }

  async function acquireWakeLock() {
    try {
      if ("wakeLock" in navigator) {
        const lock = await navigator.wakeLock.request("screen");
        if (state.isRendering) wakeLock = lock;
        else lock.release().catch(() => {});
      }
    } catch (_) {}
  }

  function releaseWakeLock() {
    try {
      if (wakeLock) { wakeLock.release(); wakeLock = null; }
    } catch (_) {}
  }

  // ---------- Unified State ----------
  let renderMode = "3d"; // "3d" | "2d"
  let c3d = null;
  let c3dPlaying = false;
  let c3dRaf = null;
  let c3dTime = 0;
  let c3dLastTs = 0;

  const state = {
    templateKey: "partikel",
    propsDefs: [],
    propsValues: {},
    settings: { resolution: 720, ratio: "1:1", quality: "medium", fps: 24, duration: 5 },
    audioFile: null,
    previewRaf: null,
    isPreviewing: false,
    isRendering: false,
    cancelRequested: false,
  };

  function showMsg(id, msg, isError = false) {
    const el = $(id);
    if (!el) return;
    el.textContent = msg;
    el.className = isError ? "toast error" : "toast";
    el.classList.remove("hidden");
  }

  function showToast(msg, isError = false) {
    showMsg("renderMsg", msg, isError);
  }

  function updateC3dTimeUI() {
    if (!c3d || !c3d.story) return;
    $("renderModeTime").textContent = `${c3dTime.toFixed(1)}s / ${c3d.totalDuration.toFixed(1)}s`;
    $("c3dScrub").max = String(c3d.totalDuration.toFixed(2));
    $("c3dScrub").value = String(c3dTime.toFixed(2));
  }

  function stopAllPlay() {
    c3dPlaying = false;
    if (c3dRaf) cancelAnimationFrame(c3dRaf);
    c3dRaf = null;
    state.isPreviewing = false;
    if (state.previewRaf) cancelAnimationFrame(state.previewRaf);
    state.previewRaf = null;
    $("btnUnifiedPlay").textContent = "Play";
  }

  function setRenderMode(mode) {
    stopAllPlay();
    renderMode = mode === "2d" ? "2d" : "3d";
    document.querySelectorAll('.chip-row[data-group="renderMode"] .chip').forEach((b) => {
      b.classList.toggle("active", b.dataset.value === renderMode);
    });
    const is3d = renderMode === "3d";
    $("c3dCanvas").classList.toggle("hidden", !is3d);
    $("c3dScrub").classList.toggle("hidden", !is3d);
    $("renderModeTime").classList.toggle("hidden", !is3d);
    $("previewCanvas").classList.toggle("hidden", is3d);
    $("settings2dOnly").classList.toggle("hidden", is3d);

    if (is3d) {
      if (c3d && c3d.story) c3d.renderAt(c3dTime);
    } else {
      try { drawSingleFrame(0); } catch (_) {}
    }
    updateSummary();
  }

  function toggleUnifiedPlay() {
    if (c3dPlaying || state.isPreviewing) {
      stopAllPlay();
      return;
    }
    if (renderMode === "3d") {
      if (!c3d || !c3d.story) return;
      c3dPlaying = true;
      $("btnUnifiedPlay").textContent = "Pause";
      c3dLastTs = performance.now();
      const tick = (now) => {
        if (!c3dPlaying) return;
        const dt = (now - c3dLastTs) / 1000;
        c3dLastTs = now;
        c3dTime += dt * (window.__cvPreviewSpeed || 1);
        if (c3dTime >= c3d.totalDuration) c3dTime = 0;
        c3d.renderAt(c3dTime);
        updateC3dTimeUI();
        c3dRaf = requestAnimationFrame(tick);
      };
      c3dRaf = requestAnimationFrame(tick);
    } else {
      let fn;
      try { fn = compileComposition($("codeEditor").value); } catch (err) { showToast("Error kode: " + err.message, true); return; }
      $("renderMsg").classList.add("hidden");
      state.isPreviewing = true;
      $("btnUnifiedPlay").textContent = "Stop";
      const start = performance.now();
      const loop = (now) => {
        if (!state.isPreviewing) return;
        const elapsed = (((now - start) / 1000) * (window.__cvPreviewSpeed || 1)) % state.settings.duration;
        try { drawSingleFrame(Math.floor(elapsed * state.settings.fps), $("previewCanvas"), fn); } catch (err) { stopAllPlay(); showToast("Error: " + err.message, true); return; }
        state.previewRaf = requestAnimationFrame(loop);
      };
      state.previewRaf = requestAnimationFrame(loop);
    }
  }

  // ---------- Google Drive Auto-Sync Helpers ----------
  function collectStoryAssetFiles(storyObj) {
    const files = new Set();
    if (storyObj?.world?.hdri) files.add(storyObj.world.hdri);
    for (const p of storyObj?.world?.props || []) {
      if (p.type === "glb" && p.file) files.add(p.file);
    }
    for (const a of Object.values(storyObj?.actors || {})) {
      if (a.style === "glb" && a.model) files.add(a.model);
    }
    return Array.from(files);
  }

  async function ensureDriveAssetsForStory(storyObj) {
    const autoOn = $("driveAutoSync")?.checked !== false;
    if (!autoOn) return { fetched: [], cached: [], failed: [] };
    const refs = collectStoryAssetFiles(storyObj);
    if (!refs.length) return { fetched: [], cached: [], failed: [] };

    try {
      const res = await fetch("/api/drive/ensure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ files: refs }),
      });
      const data = await res.json();
      if (!res.ok) return { fetched: [], cached: [], failed: [] };
      if (data.fetched?.length) {
        showMsg("driveSyncMsg", `Auto-sync Drive berhasil: ${data.fetched.join(", ")} diunduh.`);
        loadModelsList();
      }
      if (data.missing?.length) {
        const m = `Aset belum ada di Drive map maupun lokal: ${data.missing.join(", ")}.`;
        showMsg("driveSyncMsg", m, true);
        if (state.isRendering) showToast(m, true);
      } else if (data.failed?.length) {
        const m = `Aset Drive gagal diunduh (${data.failed[0].file}): ${data.failed[0].error}`;
        showMsg("driveSyncMsg", m, true);
        if (state.isRendering) showToast(m, true);
      }
      return data;
    } catch (_) {
      return { fetched: [], cached: [], failed: [] };
    }
  }

  async function applyC3dJson(rawText, runAutoSync = true, switchToRender = false) {
    if (state.isRendering) {
      return showMsg("c3dMsg", "Tidak bisa mengganti Story JSON saat render sedang berjalan.", true);
    }
    try {
      const obj = JSON.parse(rawText);
      if (runAutoSync) await ensureDriveAssetsForStory(obj);
      if (!c3d) c3d = new window.Cinema3DEngine($("c3dCanvas"));
      const notes = [];
      await c3d.loadStory(obj, (s) => notes.push(s));
      c3dTime = 0;
      c3d.renderAt(0);
      updateC3dTimeUI();
      updateSummary();
      try {
        c3d.renderAt(c3dTime);
        requestAnimationFrame(() => { try { if (c3d && c3d.story) c3d.renderAt(c3dTime); } catch (_) {} });
      } catch (_) {}
      const pill = $("previewStatusPill");
      if (pill) pill.textContent = "Ready · 3D";
      const extra = notes.length ? ` · ${notes.join(", ")}` : "";
      showMsg("c3dMsg", `Scene 3D dimuat: ${obj.title || "Story"} (${c3d.totalDuration.toFixed(1)}s, ${obj.shots?.length || 0} shot)${extra}.`);
      if (switchToRender) {
        setRenderMode("3d");
        switchTab("render");
      }
    } catch (err) {
      showMsg("c3dMsg", err.message, true);
    }
  }

  async function loadDefaultStory() {
    try {
      const res = await fetch("story_default.json");
      const text = await res.text();
      $("c3dJsonInput").value = text;
      if (window.THREE) {
        await applyC3dJson(text, false, false);
      } else {
        window.addEventListener("cinema3d-three-ready", () => applyC3dJson($("c3dJsonInput").value, false, false), { once: true });
      }
    } catch (err) {
      showToast("Gagal memuat story default: " + err.message, true);
    }
  }

  async function loadDriveConfigUI() {
    try {
      const res = await fetch("/api/drive/config");
      const d = await res.json();
      $("driveFolderInput").value = d.folderId || "";
      $("driveAutoSync").checked = d.autoSyncOnRender !== false;
      $("driveBadge").textContent = `${d.folderName || "Drive"} · ${d.mappedCount || 0} file`;
      if (d.hasApiKey) $("driveApiKeyInput").placeholder = "API Key sudah tersimpan (isi untuk mengganti)";
    } catch (_) {}
  }

  async function saveDriveConfigUI() {
    const payload = {
      folderId: $("driveFolderInput").value.trim(),
      autoSyncOnRender: $("driveAutoSync").checked,
    };
    const keyVal = $("driveApiKeyInput").value.trim();
    if (keyVal) payload.apiKey = keyVal;
    try {
      const res = await fetch("/api/drive/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Gagal menyimpan pengaturan Drive.");
      $("driveApiKeyInput").value = "";
      showMsg("driveSyncMsg", `Pengaturan Drive tersimpan (${d.mappedCount} aset terpetakan).`);
      loadDriveConfigUI();
    } catch (err) {
      showMsg("driveSyncMsg", err.message, true);
    }
  }

  async function scanDriveFolderUI() {
    $("btnScanDrive").disabled = true;
    showMsg("driveSyncMsg", "Memindai folder Google Drive...");
    try {
      if ($("driveApiKeyInput").value.trim()) await saveDriveConfigUI();
      const res = await fetch("/api/drive/scan", { method: "POST" });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || "Gagal scan folder Drive.");
      showMsg("driveSyncMsg", `Scan selesai! ${d.discoveredCount} file ditemukan (${d.mappedCount} total terpetakan).`);
      loadDriveConfigUI();
    } catch (err) {
      showMsg("driveSyncMsg", err.message, true);
    } finally {
      $("btnScanDrive").disabled = false;
    }
  }

  async function loadModelsList() {
    const list = $("modelsList");
    if (!list) return;
    try {
      const res = await fetch("/api/models");
      const data = await res.json();
      const models = data.models || [];
      if (!models.length) {
        list.innerHTML = `<p class="hint">Cache lokal kosong. Aset yang terpetakan di Drive otomatis diunduh saat kamu klik <b>Render MP4</b>.</p>`;
        return;
      }
      list.innerHTML = "";
      for (const m of models) {
        const row = document.createElement("div");
        row.className = "model-item";
        const sizeLabel = m.size >= 1024 * 1024 ? `${(m.size / (1024 * 1024)).toFixed(2)} MB` : `${(m.size / 1024).toFixed(1)} KB`;
        row.innerHTML = `
          <div class="model-meta">
            <span class="item-name">${escapeHtml(m.name)}</span>
            <span class="hint">${m.ext.replace(".", "").toUpperCase()} · ${sizeLabel}</span>
          </div>
          <button class="btn danger small" data-del-model="${escapeHtml(m.name)}">Hapus</button>
        `;
        row.querySelector("[data-del-model]").onclick = async () => {
          if (!confirm(`Hapus aset ${m.name}?`)) return;
          const dr = await fetch(`/api/models/${encodeURIComponent(m.name)}`, { method: "DELETE" });
          if (!dr.ok) { const dd = await dr.json().catch(() => ({})); return showMsg("modelsMsg", dd.error || "Gagal menghapus aset.", true); }
          loadModelsList();
          showMsg("modelsMsg", `Aset ${m.name} dihapus.`);
        };
        list.append(row);
      }
    } catch (_) {
      list.innerHTML = `<p class="hint warn-text">Gagal membaca daftar aset.</p>`;
    }
  }

  async function uploadModelFile(file) {
    if (!file) return;
    showMsg("modelsMsg", `Mengunggah ${file.name}...`);
    try {
      const res = await fetch(`/api/models/upload?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Gagal unggah aset.");
      showMsg("modelsMsg", `Tersimpan: ${data.name} (${(data.size / (1024 * 1024)).toFixed(2)} MB).`);
      loadModelsList();
    } catch (err) {
      showMsg("modelsMsg", err.message, true);
    }
  }

  async function fetchFromDrive() {
    const urlOrId = $("driveUrlInput").value.trim();
    const filename = $("driveFilenameInput").value.trim();
    if (!urlOrId) return showMsg("modelsMsg", "Masukkan link atau ID file Google Drive.", true);
    $("btnFetchDrive").disabled = true;
    showMsg("modelsMsg", "Mengambil file dari Google Drive...");
    try {
      const res = await fetch("/api/models/fetch-drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urlOrId, filename }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Gagal mengunduh dari Drive.");
      showMsg("modelsMsg", `Berhasil! ${data.name} tersimpan & otomatis dipetakan.`);
      $("driveUrlInput").value = "";
      $("driveFilenameInput").value = "";
      loadModelsList();
      loadDriveConfigUI();
    } catch (err) {
      showMsg("modelsMsg", err.message, true);
    } finally {
      $("btnFetchDrive").disabled = false;
    }
  }

  // ---------- Unified Render MP4 (3D or 2D) ----------
  async function startUnifiedRender() {
    if (state.isRendering) return;
    stopAllPlay();
    const allowedAudio = new Set(["mp3", "wav", "m4a", "ogg", "aac", "opus"]);
    if (state.audioFile) {
      const aExt = (state.audioFile.name.split(".").pop() || "").toLowerCase();
      if (!allowedAudio.has(aExt)) {
        return showToast(`Format audio .${aExt} tidak didukung. Gunakan mp3, wav, m4a, ogg, aac, atau opus.`, true);
      }
      if (state.audioFile.size > 100 * 1024 * 1024) {
        return showToast("Ukuran audio melebihi batas maksimal 100 MB.", true);
      }
    }

    // Snapshot all render settings at start so mid-render changes can never mix frame sizes
    const snapMode = renderMode;
    const snapFps = state.settings.fps;
    const snapQuality = state.settings.quality;
    const snapDuration = state.settings.duration;
    const snapDim = getDimensions();
    const snapProps = JSON.parse(JSON.stringify(state.propsValues || {}));
    const jpegQ = snapQuality === "low" ? 0.72 : snapQuality === "medium" ? 0.85 : 0.94;

    state.isRendering = true;
    state.cancelRequested = false;
    activeAbort = new AbortController();
    setRenderLocked(true);
    acquireWakeLock();
    $("renderMsg").classList.add("hidden");
    $("renderStatus").classList.remove("hidden");
    $("btnCancelRender").classList.remove("hidden");
    $("progressBar").style.width = "0%";
    $("progressPct").textContent = "0%";

    let createdJobId = "";
    try {
      let total = 1;
      let canvas;
      let fn2d = null;

      if (snapMode === "3d") {
        if (!c3d || !c3d.story) throw new Error("Story 3D belum dimuat.");
        if (c3d.loadPromise) {
          $("progressText").textContent = "Menunggu HDRI/model selesai dimuat...";
          await c3d.loadPromise;
        }
        $("progressText").textContent = "Memeriksa aset di Google Drive...";
        const syncResult = await ensureDriveAssetsForStory(c3d.story);
        if (syncResult.fetched?.length) {
          $("progressText").textContent = `Memuat aset baru: ${syncResult.fetched.join(", ")}...`;
          const loadNotes = [];
          await c3d.loadStory(c3d.story, (msg) => loadNotes.push(msg));
        }
        if (c3d.loadedAssets?.errors?.length) {
          showToast(c3d.loadedAssets.errors.join(" · "), true);
        }
        total = Math.max(1, Math.round(c3d.totalDuration * snapFps));
        canvas = $("c3dCanvas");
      } else {
        fn2d = compileComposition($("codeEditor").value);
        canvas = $("previewCanvas");
        canvas.width = snapDim.w;
        canvas.height = snapDim.h;
        total = Math.max(1, Math.round(snapDuration * snapFps));
      }

      startKeepAliveAudio();
      let startFrame = 0;
      let audioFileName = "";
      if (resumeJob && resumeJob.jobId && resumeJob.nextFrame > 0 && resumeJob.nextFrame < total) {
        createdJobId = resumeJob.jobId;
        activeJobId = createdJobId;
        startFrame = resumeJob.nextFrame;
        audioFileName = resumeJob.audioFile || "";
        resumeJob = null;
        if ($("resumeBanner")) $("resumeBanner").classList.add("hidden");
        showToast(`Melanjutkan render dari Frame ${startFrame + 1} / ${total}...`);
      } else {
        const sr = await fetch("/api/render/start", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ total, fps: snapFps, quality: snapQuality, mode: snapMode }),
        });
        const sd = await sr.json();
        if (!sr.ok) throw new Error(sd.error || "Gagal memulai render.");
        createdJobId = sd.jobId;
        activeJobId = createdJobId;
      }

      // Upload audio BEFORE rendering frames so any audio error fails fast!
      if (!audioFileName && state.audioFile) {
        $("progressText").textContent = "Mengunggah audio...";
        const ext = (state.audioFile.name.split(".").pop() || "mp3").toLowerCase();
        const ar = await fetch(
          `/api/render/audio?jobId=${encodeURIComponent(createdJobId)}&ext=${encodeURIComponent(ext)}`,
          { method: "POST", body: state.audioFile, signal: activeAbort.signal }
        );
        const ad = await ar.json().catch(() => ({}));
        if (!ar.ok) throw new Error(ad.error || "Gagal unggah audio.");
        audioFileName = ad.file;
      }

      const tRenderStart = performance.now();
      for (let i = startFrame; i < total; i++) {
        if (state.cancelRequested) throw new Error("Render dibatalkan.");
        if (snapMode === "3d") {
          c3d.renderAt(i / snapFps);
        } else {
          if (canvas.width !== snapDim.w || canvas.height !== snapDim.h) {
            canvas.width = snapDim.w;
            canvas.height = snapDim.h;
          }
          const ctx = canvas.getContext("2d");
          fn2d(ctx, snapDim.w, snapDim.h, i / snapFps, i, total, snapFps, snapProps, seededRandom);
        }

        const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", jpegQ));
        if (!blob) throw new Error("Gagal mengambil frame canvas.");
        const fr = await fetch(
          `/api/render/frame?jobId=${encodeURIComponent(createdJobId)}&index=${i}`,
          { method: "POST", body: blob, signal: activeAbort.signal }
        );
        if (!fr.ok) {
          if (state.cancelRequested) throw new Error("Render dibatalkan.");
          throw new Error("Gagal mengirim frame ke server.");
        }

        const pct = Math.round(((i + 1) / total) * 100);
        $("progressBar").style.width = `${pct}%`;
        const doneNow = i - startFrame + 1;
        const elapsedSec = Math.max(0.1, (performance.now() - tRenderStart) / 1000);
        const speedFps = doneNow / elapsedSec;
        const remSec = Math.round((total - (i + 1)) / Math.max(0.05, speedFps));
        const eta = remSec >= 60 ? `${Math.floor(remSec / 60)}m ${remSec % 60}d` : `${remSec}d`;
        $("progressText").textContent = `Frame ${i + 1} / ${total} · ${speedFps.toFixed(1)} fps · sisa ${eta}`;
        $("progressPct").textContent = `${pct}%`;
      }

      if (state.cancelRequested) throw new Error("Render dibatalkan.");
      $("progressText").textContent = "Menyusun MP4 dengan FFmpeg...";
      const fin = await fetch("/api/render/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId: createdJobId, fps: snapFps, quality: snapQuality, audioFile: audioFileName, frames: total }),
        signal: activeAbort.signal,
      });
      const fd = await fin.json().catch(() => ({}));
      if (!fin.ok) throw new Error(state.cancelRequested ? "Render dibatalkan." : (fd.error || "FFmpeg gagal."));
      showToast(`Selesai! ${fd.name} (${(fd.size / (1024 * 1024)).toFixed(2)} MB) tersimpan.`);
      loadGallery();
      if (window.openPostRenderModal) window.openPostRenderModal(fd);
    } catch (err) {
      if (createdJobId && state.cancelRequested) {
        fetch("/api/render/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: createdJobId }),
        }).catch(() => {});
      } else if (createdJobId) {
        checkPendingJobs();
      }
      const msg = state.cancelRequested || err.name === "AbortError" ? "Render dibatalkan." : (err.message || "Render gagal.");
      showToast(msg, !state.cancelRequested && err.name !== "AbortError");
    } finally {
      state.isRendering = false;
      activeJobId = "";
      activeAbort = null;
      setRenderLocked(false);
      releaseWakeLock();
      stopKeepAliveAudio();
      $("btnCancelRender").classList.add("hidden");
    }
  }

  // ---------- 2D Helpers ----------
  const DOCS_MD = `# Code -> Video v5.0 · Motion Studio

Aplikasi web lokal (PWA) untuk Termux Android yang merender animasi **3D Studio (Three.js)** dan **2D Canvas (JavaScript)** ke **MP4** via Node.js + FFmpeg.

## Tab Render (Pusat Ekspor)
Pilih mode **3D Studio** atau **2D Canvas**, atur kecepatan preview (\`0.5x / 1x / 2x\`), pilih preset resolusi (\`540p / 720p / 1080p\`), tambah audio opsional + tombol **Samakan Durasi**, pasang watermark opsional, lalu tekan **Render MP4**.

## Tab 3D & Google Drive
Pilih **Preset Scene 3D 1-Klik** (*Balap Kota Malam*, *Orbit Neon*, *Hutan Kabut*, *Studio Showcase*) atau edit/impor/ekspor **Story JSON**. Mendukung prop \`street\`, \`floor\`, \`lamp\`, \`lantern\`, \`tree\`, \`rock\`, \`car\`, \`particles\`, \`glb\`, dan \`hdri\`.

## Tab 2D (Editor Canvas)
Pilih template pill (*Partikel*, *Kubus 3D*, *Gelombang*, *Teks Intro*), edit kode Canvas 2D (\`ctx\`, \`W\`, \`H\`, \`t\`, \`frame\`, \`totalFrames\`, \`fps\`, \`P\`), dan ubah parameter lewat panel **Props**.

## Tab Galeri & Penyimpanan
Semua MP4 disimpan lokal di \`outputs/\` Termux (aman dari GitHub). Gunakan **Salin ke Galeri** untuk memindah ke *Movies/CodeVideo*, atau **Bersihkan Cache** untuk mengosongkan \`tmp/\`.

## Tab Setting (Pengaturan)
Atur tema warna (**Cyan / Violet**, **Emerald**, **Crimson**), tampilkan/sembunyikan panduan tab, watermark default, **Monitor Performa Real-Time** (HP, CPU %, RAM, GPU, FPS, penyimpanan), serta **Reset Pengaturan**.`;

  function seededRandom(seed) {
    const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return x - Math.floor(x);
  }

  function parseProps(code) {
    const match = code.match(/\/\*\s*props\s*(\[[\s\S]*?\])\s*\*\//);
    if (!match) return [];
    try { const arr = JSON.parse(match[1]); return Array.isArray(arr) ? arr : []; } catch (_) { return []; }
  }

  function syncPropsUI(resetValues = false) {
    const defs = parseProps($("codeEditor").value);
    state.propsDefs = defs;
    const nextVals = {};
    for (const d of defs) {
      nextVals[d.key] = !resetValues && Object.prototype.hasOwnProperty.call(state.propsValues, d.key) ? state.propsValues[d.key] : d.value;
    }
    state.propsValues = nextVals;
    const list = $("propsList");
    list.innerHTML = "";
    if (!defs.length) { $("propsCard").classList.add("hidden"); return; }
    $("propsCard").classList.remove("hidden");
    for (const d of defs) {
      const wrap = document.createElement("div");
      wrap.className = "prop-item";
      const labelRow = document.createElement("div");
      labelRow.className = "prop-label-row";
      const lbl = document.createElement("span"); lbl.textContent = d.label || d.key;
      const valSpan = document.createElement("span"); valSpan.textContent = d.type === "range" ? String(state.propsValues[d.key]) : "";
      labelRow.append(lbl, valSpan);
      wrap.append(labelRow);
      let input;
      if (d.type === "color") {
        input = document.createElement("input"); input.type = "color"; input.value = state.propsValues[d.key] || "#60a5fa";
        input.oninput = () => { state.propsValues[d.key] = input.value; if (renderMode === "2d") drawSingleFrame(0); };
      } else if (d.type === "range") {
        input = document.createElement("input"); input.type = "range";
        input.min = d.min ?? 0; input.max = d.max ?? 100; input.step = d.step ?? 1; input.value = state.propsValues[d.key];
        input.oninput = () => { const num = Number(input.value); state.propsValues[d.key] = num; valSpan.textContent = String(num); if (renderMode === "2d") drawSingleFrame(0); };
      } else if (d.type === "checkbox") {
        input = document.createElement("input"); input.type = "checkbox"; input.checked = Boolean(state.propsValues[d.key]);
        input.onchange = () => { state.propsValues[d.key] = input.checked; if (renderMode === "2d") drawSingleFrame(0); };
      } else {
        input = document.createElement("input"); input.type = "text"; input.className = "input"; input.value = state.propsValues[d.key] || "";
        input.oninput = () => { state.propsValues[d.key] = input.value; if (renderMode === "2d") drawSingleFrame(0); };
      }
      wrap.append(input);
      list.append(wrap);
    }
  }

  function getDimensions() {
    const res = Number(state.settings.resolution);
    const [rw, rh] = state.settings.ratio.split(":").map(Number);
    let w = rw >= rh ? res : Math.round((res * rw) / rh);
    let h = rw >= rh ? Math.round((res * rh) / rw) : res;
    if (w % 2 !== 0) w += 1;
    if (h % 2 !== 0) h += 1;
    return { w, h };
  }

  function updateSummary() {
    const q = state.settings.quality[0].toUpperCase() + state.settings.quality.slice(1);
    if (renderMode === "3d") {
      const w = c3d?.story?.width || 720;
      const h = c3d?.story?.height || 1280;
      const total = c3d?.story ? Math.max(1, Math.round(c3d.totalDuration * state.settings.fps)) : 0;
      $("renderSummary").textContent = `3D Drama · ${w}×${h} · ${total} frame · ${state.settings.fps} fps · ${q}`;
    } else {
      const { w, h } = getDimensions();
      const total = Math.max(1, Math.round(state.settings.duration * state.settings.fps));
      $("renderSummary").textContent = `2D Canvas · ${w}×${h} · ${total} frame · ${state.settings.fps} fps · ${q}`;
      $("resWarn").classList.toggle("hidden", state.settings.resolution < 1440);
    }
  }

  function compileComposition(code) {
    return new Function("ctx", "W", "H", "t", "frame", "totalFrames", "fps", "P", "rnd", code);
  }

  function drawSingleFrame(frameIdx, targetCanvas = $("previewCanvas"), fnOverride = null) {
    const { w, h } = getDimensions();
    if (targetCanvas.width !== w || targetCanvas.height !== h) { targetCanvas.width = w; targetCanvas.height = h; }
    const ctx = targetCanvas.getContext("2d");
    const total = Math.max(1, Math.round(state.settings.duration * state.settings.fps));
    const fn = fnOverride || compileComposition($("codeEditor").value);
    fn(ctx, w, h, frameIdx / state.settings.fps, frameIdx, total, state.settings.fps, state.propsValues, seededRandom);
  }

  async function loadGallery() {
    const list = $("galleryList");
    list.innerHTML = `<p class="hint">Memuat...</p>`;
    try {
      const res = await fetch("/api/gallery");
      const data = await res.json();
      const videos = data.videos || [];
      if (!videos.length) { list.innerHTML = `<p class="hint">Belum ada video. Render dari tab Render.</p>`; return; }
      list.innerHTML = "";
      for (const v of videos) {
        const card = document.createElement("div");
        card.className = "video-item";
        card.innerHTML = `
          <video controls preload="metadata" src="${v.url}"></video>
          <div class="item-meta"><span class="item-name">${escapeHtml(v.name)}</span><span>${(v.size / (1024 * 1024)).toFixed(2)} MB</span></div>
          <div class="btn-row">
            <button class="btn primary small" data-edit="${escapeHtml(v.name)}" data-url="${escapeHtml(v.url)}">Edit</button>
            <a class="btn secondary small" href="/api/download/${encodeURIComponent(v.name)}">Unduh</a>
            <button class="btn secondary small" data-move="${escapeHtml(v.name)}">Salin ke Galeri</button>
            <button class="btn danger small" data-del="${escapeHtml(v.name)}">Hapus</button>
          </div>`;
        const editBtn = card.querySelector("[data-edit]");
        if (editBtn) editBtn.onclick = () => { if (window.openInStudio) window.openInStudio(v.name, v.url); };
        card.querySelector("[data-move]").onclick = async () => {
          const r = await fetch(`/api/move/${encodeURIComponent(v.name)}`, { method: "POST" });
          const d = await r.json();
          alert(r.ok ? `Disalin ke ${d.destination}\n${d.note || ""}` : (d.error || "Gagal menyalin."));
        };
        card.querySelector("[data-del]").onclick = async () => {
          if (!confirm(`Hapus ${v.name}?`)) return;
          const dr = await fetch(`/api/delete/${encodeURIComponent(v.name)}`, { method: "DELETE" });
          if (!dr.ok) { const dd = await dr.json().catch(() => ({})); alert(dd.error || "Gagal menghapus video."); }
          loadGallery();
        };
        list.append(card);
      }
    } catch (_) { list.innerHTML = `<p class="hint warn-text">Gagal terhubung ke server.</p>`; }
  }

  function getSaved() { try { return JSON.parse(localStorage.getItem("cv_saved") || "[]"); } catch (_) { return []; } }

  function renderSaved() {
    const items = getSaved();
    const list = $("savedList");
    if (!items.length) { list.innerHTML = `<p class="hint">Belum ada komposisi tersimpan.</p>`; return; }
    list.innerHTML = "";
    items.forEach((it, idx) => {
      const div = document.createElement("div");
      div.className = "saved-item";
      div.innerHTML = `<div class="item-meta"><span class="item-name">${escapeHtml(it.name)}</span><span>${it.settings.resolution}p · ${it.settings.ratio} · ${it.settings.fps} fps</span></div><div class="btn-row"><button class="btn primary small">Buka</button><button class="btn danger small">Hapus</button></div>`;
      div.querySelector(".btn.primary").onclick = () => {
        $("codeEditor").value = it.code; state.settings = { ...state.settings, ...it.settings }; state.propsValues = { ...(it.props || {}) };
        syncPropsUI(false); syncChips(); setRenderMode("2d"); switchTab("render");
      };
      div.querySelector(".btn.danger").onclick = () => {
        localStorage.setItem("cv_saved", JSON.stringify(getSaved().filter((_, i) => i !== idx)));
        renderSaved();
      };
      list.append(div);
    });
  }

  function syncChips() {
    document.querySelectorAll(".chip-row").forEach((row) => {
      const g = row.dataset.group;
      if (g === "renderMode") return;
      row.querySelectorAll(".chip").forEach((btn) => {
        const val = g === "duration" && !["3", "5", "10"].includes(String(state.settings[g])) ? "custom" : String(state.settings[g]);
        btn.classList.toggle("active", btn.dataset.value === val);
      });
    });
  }

  function switchTab(tab) {
    stopAllPlay();
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    $(`tab-${tab}`).classList.add("active");
    document.querySelector(`.nav-btn[data-tab="${tab}"]`).classList.add("active");
    const titles = { render: "Render", studio: "Motion Studio", cinema: "Editor 3D & Drive", editor: "Editor 2D", gallery: "Galeri", saved: "Tersimpan", docs: "Pengaturan" };
    $("pageTitle").textContent = titles[tab] || "Code → Video";
    if (tab === "render") {
      if (renderMode === "2d") { try { drawSingleFrame(0); } catch (_) {} }
      else if (c3d && c3d.story) c3d.renderAt(c3dTime);
      updateSummary();
    } else if (tab === "gallery") loadGallery();
    else if (tab === "saved") renderSaved();
  }

  function init() {
    // Unified Render controls
    $("btnUnifiedPlay").onclick = toggleUnifiedPlay;
    $("btnUnifiedRender").onclick = startUnifiedRender;
    $("btnCancelRender").onclick = () => {
      state.cancelRequested = true;
      if (activeAbort) { try { activeAbort.abort(); } catch (_) {} }
      if (activeJobId) {
        fetch("/api/render/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: activeJobId }),
        }).catch(() => {});
      }
    };
    $("c3dScrub").oninput = () => {
      if (!c3d || !c3d.story) return;
      stopAllPlay();
      c3dTime = Number($("c3dScrub").value) || 0;
      c3d.renderAt(c3dTime);
      updateC3dTimeUI();
    };
    $("btnPickAudio").onclick = () => $("audioFile").click();
    $("audioFile").onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      state.audioFile = f; $("audioLabel").textContent = `${f.name} (${(f.size / (1024 * 1024)).toFixed(1)} MB)`;
      $("btnClearAudio").classList.remove("hidden");
    };
    $("btnClearAudio").onclick = () => {
      state.audioFile = null; $("audioFile").value = "";
      $("audioLabel").textContent = "Format mp3, wav, m4a, ogg, aac, opus. Maks 100 MB."; $("btnClearAudio").classList.add("hidden");
    };

    // 3D Editor & Drive
    $("btnC3dApply").onclick = () => applyC3dJson($("c3dJsonInput").value, true, true);
    $("btnC3dLoadDefault").onclick = loadDefaultStory;
    $("btnC3dImport").onclick = () => $("c3dJsonFile").click();
    $("c3dJsonFile").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      const text = await f.text();
      $("c3dJsonInput").value = text;
      await applyC3dJson(text, true, true);
      e.target.value = "";
    };
    $("btnSaveDriveCfg").onclick = saveDriveConfigUI;
    $("btnScanDrive").onclick = scanDriveFolderUI;
    $("driveAutoSync").onchange = saveDriveConfigUI;
    $("btnModelsRefresh").onclick = loadModelsList;
    $("btnModelUpload").onclick = () => $("modelUploadFile").click();
    $("modelUploadFile").onchange = async (e) => {
      const f = e.target.files[0];
      if (f) await uploadModelFile(f);
      e.target.value = "";
    };
    $("btnFetchDrive").onclick = fetchFromDrive;

    // 2D Editor
    const sel = $("templateSelect");
    Object.entries(window.CV_TEMPLATES).forEach(([key, tpl]) => {
      const opt = document.createElement("option"); opt.value = key; opt.textContent = tpl.name; sel.append(opt);
    });
    sel.onchange = () => { state.templateKey = sel.value; $("codeEditor").value = window.CV_TEMPLATES[sel.value].code; syncPropsUI(true); };
    $("codeEditor").value = window.CV_TEMPLATES.partikel.code;
    $("codeEditor").addEventListener("input", () => syncPropsUI(false));
    syncPropsUI(true);
    $("btnReset").onclick = () => { $("codeEditor").value = window.CV_TEMPLATES[state.templateKey].code; syncPropsUI(true); };
    $("btnPropsDefault").onclick = () => syncPropsUI(true);
    $("btnExport").onclick = () => {
      const blob = new Blob([JSON.stringify({ code: $("codeEditor").value, props: state.propsValues, settings: state.settings }, null, 2)], { type: "application/json" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `composition-${Date.now()}.json`; a.click();
    };
    $("btnImport").onclick = () => $("importFile").click();
    $("importFile").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const d = JSON.parse(await f.text());
        if (d.code) $("codeEditor").value = d.code;
        if (d.props) state.propsValues = d.props;
        if (d.settings) state.settings = { ...state.settings, ...d.settings };
        syncPropsUI(false); syncChips(); updateSummary();
      } catch (_) { alert("File JSON tidak valid."); }
      e.target.value = "";
    };

    // Chips (including renderMode switcher)
    document.querySelectorAll(".chip-row").forEach((row) => {
      row.querySelectorAll(".chip").forEach((btn) => {
        btn.onclick = () => {
          const g = row.dataset.group, v = btn.dataset.value;
          if (g === "renderMode") { setRenderMode(v); return; }
          if (g === "duration") {
            if (v === "custom") { $("customDuration").classList.remove("hidden"); state.settings.duration = Math.max(1, Number($("customDuration").value) || 5); }
            else { $("customDuration").classList.add("hidden"); state.settings.duration = Number(v); }
          } else if (g === "resolution" || g === "fps") state.settings[g] = Number(v);
          else state.settings[g] = v;
          syncChips(); updateSummary();
        };
      });
    });
    $("customDuration").oninput = () => { state.settings.duration = Math.max(1, Math.min(60, Number($("customDuration").value) || 5)); updateSummary(); };
    $("btnRefreshGallery").onclick = loadGallery;
    $("btnSaveComp").onclick = () => {
      const list = getSaved();
      list.unshift({ name: $("saveName").value.trim() || `komposisi-${Date.now()}`, code: $("codeEditor").value, props: state.propsValues, settings: state.settings });
      localStorage.setItem("cv_saved", JSON.stringify(list)); $("saveName").value = ""; renderSaved();
    };
    $("docsContent").textContent = DOCS_MD;
    $("btnCopyDocs").onclick = async () => { await navigator.clipboard.writeText(DOCS_MD); $("btnCopyDocs").textContent = "Tersalin!"; setTimeout(() => ($("btnCopyDocs").textContent = "Salin Markdown"), 1500); };
    $("btnDownloadSkill").onclick = () => {
      const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([`---\nname: code-to-video\ndescription: Build 2D Canvas and Cinema3D JSON stories for Code -> Video.\n---\n\n${DOCS_MD}\n`], { type: "text/markdown" })); a.download = "SKILL.md"; a.click();
    };
    document.querySelectorAll(".nav-btn").forEach((btn) => { btn.onclick = () => switchTab(btn.dataset.tab); });

    syncChips();
    setRenderMode("3d");
    loadDriveConfigUI();
    loadModelsList();
    loadDefaultStory();
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  }

  init();

  // v3.8: Liquid Glass floating navbar (perfect pill centering + touch drag!)
  (function initLiquidNav() {
    const nav = document.getElementById("bottomNav");
    const pill = document.getElementById("navLiquidPill");
    if (!nav || !pill) return;
    const btns = Array.from(nav.querySelectorAll(".nav-btn"));
    if (!btns.length) return;

    const movePillToBtn = (btn) => {
      if (!btn) return;
      const nr = nav.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      const x = Math.max(6, Math.min(nr.width - br.width - 6, br.left - nr.left));
      pill.style.width = `${br.width}px`;
      pill.style.transform = `translate3d(${x}px, 0, 0)`;
    };

    btns.forEach((btn) => {
      btn.addEventListener("click", () => setTimeout(() => movePillToBtn(btn), 10));
    });

    // Pointer/touch drag sliding across tabs
    let dragging = false;
    let moved = false;
    let startX = 0;

    const nearestBtn = (clientX) => {
      let best = btns[0], bestDist = Infinity;
      for (const b of btns) {
        const r = b.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const d = Math.abs(clientX - cx);
        if (d < bestDist) { bestDist = d; best = b; }
      }
      return best;
    };

    nav.addEventListener("pointerdown", (e) => {
      dragging = true;
      moved = false;
      startX = e.clientX;
      pill.classList.add("dragging");
      try { nav.setPointerCapture(e.pointerId); } catch (_) {}
    });

    nav.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      if (Math.abs(e.clientX - startX) > 6) moved = true;
      const nr = nav.getBoundingClientRect();
      const active = nav.querySelector(".nav-btn.active") || btns[0];
      const pw = active.getBoundingClientRect().width;
      const rawX = e.clientX - nr.left - pw / 2;
      const clampedX = Math.max(6, Math.min(nr.width - pw - 6, rawX));
      pill.style.width = `${pw}px`;
      pill.style.transform = `translate3d(${clampedX}px, 0, 0) scaleX(1.06) scaleY(0.94)`;
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      pill.classList.remove("dragging");
      try { nav.releasePointerCapture(e.pointerId); } catch (_) {}
      const target = nearestBtn(e.clientX);
      if (moved && target) {
        target.click();
      }
      movePillToBtn(target);
    };

    nav.addEventListener("pointerup", endDrag);
    nav.addEventListener("pointercancel", endDrag);
    window.addEventListener("resize", () => movePillToBtn(nav.querySelector(".nav-btn.active")));
    const mo = new MutationObserver(() => { const a = nav.querySelector(".nav-btn.active"); if (a && !dragging) movePillToBtn(a); });
    btns.forEach((b) => mo.observe(b, { attributes: true, attributeFilter: ["class"] }));
    setTimeout(() => movePillToBtn(nav.querySelector(".nav-btn.active") || btns[0]), 120);
  })();


  // v3.6: Checkpoint/Resume button wiring
  (function initV36Resume() {
    const bRes = document.getElementById("btnResumeJob");
    const bDis = document.getElementById("btnDiscardJob");
    if (bRes) bRes.addEventListener("click", () => {
      const btn = document.getElementById("btnUnifiedRender");
      if (btn && !state.isRendering) btn.click();
    });
    if (bDis) bDis.addEventListener("click", async () => {
      if (resumeJob && resumeJob.jobId) {
        await fetch("/api/render/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jobId: resumeJob.jobId }),
        }).catch(() => {});
      }
      resumeJob = null;
      const banner = document.getElementById("resumeBanner");
      if (banner) banner.classList.add("hidden");
      showToast("Checkpoint render dihapus.");
    });
    setTimeout(checkPendingJobs, 600);
  })();

})();

// === v4.0 Studio Hooks: Preview Speed, 1-Click Presets, WebGL Recovery ===
(function initV40Studio() {
  window.__cvPreviewSpeed = 1;
  const setPill = (text) => {
    const el = document.getElementById("previewStatusPill");
    if (el) el.textContent = text;
  };
  window.addEventListener("cinema3d-context-lost", () => setPill("WebGL Reset..."));
  window.addEventListener("cinema3d-context-recovered", () => setPill("Recovered · 3D"));

  document.querySelectorAll('.speed-chips[data-group="previewSpeed"] .speed-chip').forEach((btn) => {
    btn.addEventListener("click", () => {
      const spd = Number(btn.dataset.speed) || 1;
      window.__cvPreviewSpeed = spd;
      document.querySelectorAll('.speed-chips[data-group="previewSpeed"] .speed-chip').forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
    });
  });

  const PRESETS = {
    fast: { res: 540, fps: 24, quality: "draft", label: "Cepat 540p" },
    hd:   { res: 720, fps: 30, quality: "pro",   label: "Shorts HD 720p" },
    pro:  { res: 1080, fps: 30, quality: "pro",  label: "Pro Max 1080p" },
  };
  document.querySelectorAll('.chip-row[data-group="renderPreset"] .chip').forEach((btn) => {
    btn.addEventListener("click", () => {
      const p = PRESETS[btn.dataset.preset];
      if (!p) return;
      document.querySelectorAll('.chip-row[data-group="renderPreset"] .chip').forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      // Update 2D resolution/fps chips when present
      document.querySelectorAll('.chip-row[data-group="resolution"] .chip').forEach((b) => {
        if (Number(b.dataset.value) === (p.res === 540 ? 480 : p.res)) b.click();
      });
      // Update 3D story JSON dimensions/fps smoothly
      const ta = document.getElementById("c3dJsonInput");
      if (ta && ta.value) {
        try {
          const obj = JSON.parse(ta.value);
          const isPortrait = (obj.height || 1280) >= (obj.width || 720);
          obj.width = isPortrait ? p.res : Math.round(p.res * 16 / 9);
          obj.height = isPortrait ? Math.round(p.res * 16 / 9) : p.res;
          obj.fps = p.fps;
          obj.quality = p.quality;
          ta.value = JSON.stringify(obj, null, 2);
          setPill(`Preset · ${p.label}`);
        } catch (_) {}
      }
    });
  });
})();

// === v4.1 Hooks: Dismissible Tab Guides, 1-Click Themes & Export Story JSON ===
(function initV41Studio() {
  const GUIDE_KEY = "cv_guides_hidden_v1";
  const THEME_KEY = "cv_ui_theme_v1";

  // 1. Restore saved theme immediately
  const applyTheme = (t) => {
    const valid = ["cyber", "emerald", "crimson"].includes(t) ? t : "cyber";
    if (valid === "cyber") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", valid);
    document.querySelectorAll('.chip-row[data-group="uiTheme"] .chip').forEach((b) => {
      b.classList.toggle("active", b.dataset.theme === valid);
    });
    try { localStorage.setItem(THEME_KEY, valid); } catch (_) {}
  };
  try { applyTheme(localStorage.getItem(THEME_KEY) || "cyber"); } catch (_) { applyTheme("cyber"); }
  document.querySelectorAll('.chip-row[data-group="uiTheme"] .chip').forEach((b) => {
    b.addEventListener("click", () => applyTheme(b.dataset.theme));
  });

  // 2. Dismissible tab guides (persisted in localStorage)
  const applyGuideState = (hidden) => {
    document.querySelectorAll(".tab-guide").forEach((g) => g.classList.toggle("hidden", hidden));
    try { localStorage.setItem(GUIDE_KEY, hidden ? "1" : "0"); } catch (_) {}
  };
  try {
    if (localStorage.getItem(GUIDE_KEY) === "1") applyGuideState(true);
  } catch (_) {}
  document.querySelectorAll(".tab-guide-close").forEach((btn) => {
    btn.addEventListener("click", () => applyGuideState(true));
  });
  const restoreBtn = document.getElementById("btnRestoreGuides");
  if (restoreBtn) {
    restoreBtn.addEventListener("click", () => {
      applyGuideState(false);
      restoreBtn.textContent = "Panduan ditampilkan";
      setTimeout(() => { restoreBtn.textContent = "Tampilkan Panduan"; }, 1800);
    });
  }

  // 3. Export Story JSON button
  const exportBtn = document.getElementById("btnC3dExport");
  if (exportBtn) {
    exportBtn.addEventListener("click", () => {
      const ta = document.getElementById("c3dJsonInput");
      if (!ta || !ta.value.trim()) return;
      let filename = "story-3d.json";
      try {
        const obj = JSON.parse(ta.value);
        const slug = String(obj.title || "story-3d").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        if (slug) filename = `${slug}.json`;
      } catch (_) {}
      const blob = new Blob([ta.value], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
})();

// === v4.2 Hooks: Storage Info & Clear tmp/ Cache ===
(function initV42Storage() {
  const fmt = (b) => {
    const n = Number(b) || 0;
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
    return n + " B";
  };
  const info = document.getElementById("storageInfo");
  const btn = document.getElementById("btnClearTmp");
  const refresh = async () => {
    if (!info) return;
    try {
      const r = await fetch("/api/storage");
      const d = await r.json();
      info.textContent = `Video: ${fmt(d.outputsBytes)} (${d.outputsCount}) · Cache tmp: ${fmt(d.tmpBytes)}`;
    } catch (_) {
      info.textContent = "Info penyimpanan belum tersedia.";
    }
  };
  if (btn) {
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Membersihkan...";
      try {
        await fetch("/api/storage/clear-tmp", { method: "POST" });
        await refresh();
      } catch (_) {}
      btn.disabled = false;
      btn.textContent = "Bersihkan Cache";
    });
  }
  const refGal = document.getElementById("btnRefreshGallery");
  if (refGal) refGal.addEventListener("click", refresh);
  document.querySelectorAll('.nav-btn[data-tab="gallery"]').forEach((n) => n.addEventListener("click", refresh));
  refresh();
})();

// === v4.3 Hooks: 3D Scene Presets, Optional Watermark & Audio Duration Auto-Sync ===
(function initV43Studio() {
  const WM_KEY = "cv_watermark_v1";

  // 1. Optional Watermark (persisted in localStorage, shared with cinema3d.js)
  const wmInput = document.getElementById("watermarkInput");
  const applyWm = (val) => {
    const clean = String(val || "").trim().slice(0, 28);
    window.__cvWatermark = clean;
    try { localStorage.setItem(WM_KEY, clean); } catch (_) {}
    try { if (typeof c3d !== "undefined" && c3d && c3d.story) c3d.renderAt(c3dTime || 0); } catch (_) {}
  };
  if (wmInput) {
    try {
      const saved = localStorage.getItem(WM_KEY) || "";
      wmInput.value = saved;
      window.__cvWatermark = saved;
    } catch (_) {
      window.__cvWatermark = "";
    }
    wmInput.addEventListener("input", () => applyWm(wmInput.value));
  }

  // 2. 1-Click 3D Scene Preset Gallery (all pure-3D, max 2 real PointLights)
  const SCENES = {
    race: {
      title: "Demo 3D — Balap Kota Malam",
      width: 720, height: 1280, fps: 24, quality: "pro",
      letterbox: 0, bloom: true, bloomStrength: 0.3,
      words_per_caption: 4, caption_accent: "#38bdf8",
      fade_in: 0.0, fade_out: 0.45,
      world: {
        sky: "night", city: true, exposure: 0.98,
        props: [
          { type: "street", pos: [0, 0, -24], w: 11, l: 120, color: 0x161a24, railing: true },
          { type: "lamp", pos: [-5.2, 0, 2], arm: 1.6, color: 0x38bdf8, intensity: 12, light: true },
          { type: "lamp", pos: [5.2, 0, -18], arm: -1.6, color: 0xc084fc, intensity: 12, light: true },
          { type: "lamp", pos: [5.2, 0, -8], arm: -1.6, color: 0xffcc6a, intensity: 10, light: false },
          { type: "lamp", pos: [-5.2, 0, -28], arm: 1.6, color: 0x38bdf8, intensity: 10, light: false },
          { type: "car", pos: [-2.1, 0, 4], color: 0x0ea5e9, accent: 0x38bdf8, speed: 9.5, zMin: -46, zMax: 14, lights: true },
          { type: "car", pos: [2.2, 0, -10], color: 0xe11d48, accent: 0xf43f5e, speed: 11.2, zMin: -46, zMax: 14, lights: true },
          { type: "particles" }
        ]
      },
      actors: {},
      shots: [
        { dur: 4.5, cam: { from: [3.8, 2.2, 11.5], to: [-2.8, 1.5, -2.5], lookFrom: [0, 0.85, -8], lookTo: [0, 0.85, -20] }, dayBadge: "3D STUDIO · v4.3", caption: "Jalanan kota malam dengan dua mobil sport 3D." },
        { dur: 4.5, cam: { from: [-4.4, 2.8, -1.5], to: [2.6, 1.35, -18], lookFrom: [0.2, 0.9, -14], lookTo: [-0.3, 0.8, -32] }, caption: "Render MP4 langsung dari HP tanpa file GLB tambahan." }
      ]
    },
    orbit: {
      title: "Orbit Neon — Kota Futuristik",
      width: 720, height: 1280, fps: 24, quality: "pro",
      letterbox: 0, bloom: true, bloomStrength: 0.34,
      words_per_caption: 4, caption_accent: "#c084fc",
      fade_in: 0.0, fade_out: 0.4,
      world: {
        sky: "night", city: true, exposure: 1.02,
        props: [
          { type: "floor", pos: [0, 0, -6], w: 46, l: 46, color: 0x0f172a },
          { type: "lamp", pos: [-6, 0, -4], arm: 1.4, color: 0xc084fc, intensity: 14, light: true },
          { type: "lamp", pos: [6, 0, -10], arm: -1.4, color: 0x38bdf8, intensity: 14, light: true },
          { type: "car", pos: [0, 0, -6], color: 0x8b5cf6, accent: 0x38bdf8, speed: 0, zMin: -20, zMax: 20, lights: true },
          { type: "particles" }
        ]
      },
      actors: {},
      shots: [
        { dur: 4.0, cam: { from: [8.5, 3.2, 3.0], to: [-8.5, 2.6, 1.0], lookFrom: [0, 0.9, -6], lookTo: [0, 0.9, -6] }, dayBadge: "ORBIT NEON", caption: "Kamera mengorbit halus di sekitar objek utama." },
        { dur: 4.0, cam: { from: [-7.5, 2.2, -13.5], to: [6.5, 4.8, -1.5], lookFrom: [0, 0.9, -6], lookTo: [0, 0.9, -6] }, caption: "Cocok untuk intro produk, promo, dan showcase 3D." }
      ]
    },
    forest: {
      title: "Hutan Kabut — Jalur Misteri",
      width: 720, height: 1280, fps: 24, quality: "pro",
      letterbox: 0.06, bloom: false, bloomStrength: 0.15,
      words_per_caption: 4, caption_accent: "#34d399",
      fade_in: 0.0, fade_out: 0.5,
      world: {
        sky: "dusk", city: false, exposure: 0.9,
        props: [
          { type: "floor", pos: [0, 0, -18], w: 60, l: 80, color: 0x101815 },
          { type: "tree", pos: [-4.2, 0, -6], scale: 1.2 },
          { type: "tree", pos: [4.6, 0, -10], scale: 1.1 },
          { type: "tree", pos: [-5.0, 0, -18], scale: 1.35 },
          { type: "tree", pos: [4.2, 0, -24], scale: 1.25 },
          { type: "rock", pos: [-2.2, 0, -8], scale: 1.0 },
          { type: "rock", pos: [2.6, 0, -15], scale: 1.2 },
          { type: "lantern", pos: [-1.4, 0, -9], color: 0xffb36b, intensity: 10 },
          { type: "lantern", pos: [1.5, 0, -19], color: 0x38bdf8, intensity: 9 },
          { type: "particles" }
        ]
      },
      actors: {},
      shots: [
        { dur: 4.5, cam: { from: [0.6, 1.8, 2.0], to: [-0.4, 1.7, -12.0], lookFrom: [0, 1.5, -14], lookTo: [0, 1.6, -26] }, dayBadge: "HUTAN KABUT", caption: "Suasana malam tenang untuk cerita misteri atau horor." },
        { dur: 4.5, cam: { from: [-2.4, 2.6, -10.0], to: [1.8, 2.2, -22.0], lookFrom: [0, 1.4, -22], lookTo: [0, 1.3, -34] }, caption: "Tambahkan audio VO agar langsung siap upload." }
      ]
    },
    showcase: {
      title: "Studio Showcase — Dua Mobil",
      width: 720, height: 1280, fps: 24, quality: "pro",
      letterbox: 0, bloom: true, bloomStrength: 0.28,
      words_per_caption: 4, caption_accent: "#f43f5e",
      fade_in: 0.0, fade_out: 0.4,
      world: {
        sky: "night", city: false, exposure: 1.05,
        props: [
          { type: "floor", pos: [0, 0, -8], w: 40, l: 40, color: 0x111827 },
          { type: "lamp", pos: [-5, 0, -6], arm: 1.2, color: 0x38bdf8, intensity: 14, light: true },
          { type: "lamp", pos: [5, 0, -6], arm: -1.2, color: 0xf43f5e, intensity: 14, light: true },
          { type: "car", pos: [-2.0, 0, -7], color: 0x0ea5e9, accent: 0x38bdf8, speed: 0, rotY: 0.22, lights: true },
          { type: "car", pos: [2.0, 0, -8], color: 0xe11d48, accent: 0xf43f5e, speed: 0, rotY: -0.22, lights: true },
          { type: "particles" }
        ]
      },
      actors: {},
      shots: [
        { dur: 4.0, cam: { from: [0, 1.65, 2.8], to: [0, 2.2, -1.0], lookFrom: [0, 0.8, -7.5], lookTo: [0, 0.8, -7.5] }, dayBadge: "SHOWCASE", caption: "Tampilan panggung bersih untuk sorotan utama." },
        { dur: 4.0, cam: { from: [5.5, 2.0, -2.5], to: [-5.5, 2.0, -2.5], lookFrom: [0, 0.85, -7.5], lookTo: [0, 0.85, -7.5] }, caption: "Ekspor Story JSON untuk disimpan atau dibagikan." }
      ]
    }
  };

  document.querySelectorAll('.chip-row[data-group="scene3dPreset"] .chip').forEach((btn) => {
    btn.addEventListener("click", () => {
      const sc = SCENES[btn.dataset.scene];
      if (!sc) return;
      document.querySelectorAll('.chip-row[data-group="scene3dPreset"] .chip').forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      const ta = document.getElementById("c3dJsonInput");
      const applyBtn = document.getElementById("btnC3dApply");
      if (ta) {
        ta.value = JSON.stringify(sc, null, 2);
        if (applyBtn) applyBtn.click();
      }
    });
  });

  // 3. Auto-detect audio duration & 1-click "Samakan Durasi"
  const audioInput = document.getElementById("audioFile");
  const syncBtn = document.getElementById("btnSyncAudioDur");
  const clearBtn = document.getElementById("btnClearAudio");
  const audioLabel = document.getElementById("audioLabel");
  let lastAudioDur = 0;

  if (audioInput && syncBtn) {
    audioInput.addEventListener("change", () => {
      const file = audioInput.files && audioInput.files[0];
      if (!file) { syncBtn.classList.add("hidden"); lastAudioDur = 0; return; }
      const url = URL.createObjectURL(file);
      const probe = new Audio();
      probe.preload = "metadata";
      probe.onloadedmetadata = () => {
        if (Number.isFinite(probe.duration) && probe.duration > 0.2) {
          lastAudioDur = probe.duration;
          syncBtn.textContent = `Samakan (${lastAudioDur.toFixed(1)}s)`;
          syncBtn.classList.remove("hidden");
          if (audioLabel) audioLabel.textContent = `${file.name} (${lastAudioDur.toFixed(1)}s)`;
        }
        URL.revokeObjectURL(url);
      };
      probe.onerror = () => URL.revokeObjectURL(url);
      probe.src = url;
    });

    if (clearBtn) {
      clearBtn.addEventListener("click", () => { syncBtn.classList.add("hidden"); lastAudioDur = 0; });
    }

    syncBtn.addEventListener("click", () => {
      if (!lastAudioDur) return;
      const ta = document.getElementById("c3dJsonInput");
      if (ta && ta.value) {
        try {
          const obj = JSON.parse(ta.value);
          if (Array.isArray(obj.shots) && obj.shots.length > 0) {
            const sumPrev = obj.shots.slice(0, -1).reduce((a, s) => a + (Number(s.dur) || 0), 0);
            const lastDur = Math.max(0.5, Number((lastAudioDur - sumPrev).toFixed(2)));
            obj.shots[obj.shots.length - 1].dur = lastDur;
            ta.value = JSON.stringify(obj, null, 2);
            const pill = document.getElementById("previewStatusPill");
            if (pill) pill.textContent = `Sync ${lastAudioDur.toFixed(1)}s`;
          }
        } catch (_) {}
      }
      if (typeof state !== "undefined" && state.settings) {
        state.settings.duration = Math.max(1, Math.round(lastAudioDur));
      }
      syncBtn.textContent = "Tersinkron!";
      setTimeout(() => { syncBtn.textContent = `Samakan (${lastAudioDur.toFixed(1)}s)`; }, 1600);
    });
  }
})();

// === v4.4 Hooks: Theme-Matched 2D Template Pill Chips ===
(function initV44TemplateChips() {
  const sel = document.getElementById("templateSelect");
  const wrap = document.getElementById("templateChips");
  if (!sel || !wrap) return;

  const rebuild = () => {
    wrap.innerHTML = "";
    Array.from(sel.options).forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "chip" + (opt.value === sel.value ? " active" : "");
      btn.textContent = opt.textContent;
      btn.dataset.value = opt.value;
      btn.addEventListener("click", () => {
        sel.value = opt.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
        wrap.querySelectorAll(".chip").forEach((b) => {
          b.classList.toggle("active", b.dataset.value === sel.value);
        });
      });
      wrap.appendChild(btn);
    });
  };

  sel.addEventListener("change", () => {
    wrap.querySelectorAll(".chip").forEach((b) => {
      b.classList.toggle("active", b.dataset.value === sel.value);
    });
  });

  // Initial build + observe dynamic option population from templates.js
  rebuild();
  const obs = new MutationObserver(rebuild);
  obs.observe(sel, { childList: true });
})();

// === v4.5 Hooks: Unified Settings Tab (Watermark Mirror, Clear Cache, Reset Preferences) ===
(function initV45Settings() {
  const wmMain = document.getElementById("watermarkInput");
  const wmSetting = document.getElementById("settingWatermark");
  if (wmSetting && wmMain) {
    wmSetting.value = wmMain.value || "";
    wmSetting.addEventListener("input", () => {
      wmMain.value = wmSetting.value;
      wmMain.dispatchEvent(new Event("input", { bubbles: true }));
    });
    wmMain.addEventListener("input", () => {
      if (wmSetting.value !== wmMain.value) wmSetting.value = wmMain.value;
    });
  }

  const clearCacheBtn = document.getElementById("btnSettingClearTmp");
  if (clearCacheBtn) {
    clearCacheBtn.addEventListener("click", async () => {
      clearCacheBtn.disabled = true;
      clearCacheBtn.textContent = "Membersihkan...";
      try {
        await fetch("/api/storage/clear-tmp", { method: "POST" });
        clearCacheBtn.textContent = "Cache Bersih!";
      } catch (_) {
        clearCacheBtn.textContent = "Server Offline";
      }
      setTimeout(() => {
        clearCacheBtn.disabled = false;
        clearCacheBtn.textContent = "Bersihkan Cache tmp/";
      }, 1600);
    });
  }

  const resetBtn = document.getElementById("btnResetSettings");
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      try {
        localStorage.removeItem("cv_ui_theme_v1");
        localStorage.removeItem("cv_guides_hidden_v1");
        localStorage.removeItem("cv_watermark_v1");
        localStorage.removeItem("cv_lite_mode_v1");
      } catch (_) {}
      document.documentElement.removeAttribute("data-theme");
      document.body.classList.remove("lite-mode");
      const lt = document.getElementById("toggleLiteMode"); if (lt) lt.checked = false;
      document.querySelectorAll('.chip-row[data-group="uiTheme"] .chip').forEach((b) => {
        b.classList.toggle("active", b.dataset.theme === "cyber");
      });
      document.querySelectorAll(".tab-guide").forEach((g) => g.classList.remove("hidden"));
      if (wmMain) { wmMain.value = ""; wmMain.dispatchEvent(new Event("input", { bubbles: true })); }
      if (wmSetting) wmSetting.value = "";
      resetBtn.textContent = "Direset!";
      setTimeout(() => { resetBtn.textContent = "Reset Pengaturan"; }, 1600);
    });
  }
})();

// === v4.6 Hooks: Real-Time Performance HUD (Device, CPU %, RAM, GPU name, FPS, Storage) ===
(function initV46PerfHud() {
  const HUD_KEY = "cv_perf_hud_v1";
  const hud = document.getElementById("perfHud");
  const toggle = document.getElementById("togglePerfHud");
  if (!hud || !toggle) return;

  let timer = null;
  let rafId = null;
  let frames = 0;
  let lastFpsTs = performance.now();
  let liveFps = 0;
  let gpuName = "WebGL";

  const detectGpu = () => {
    try {
      const c = document.createElement("canvas");
      const gl = c.getContext("webgl") || c.getContext("experimental-webgl");
      if (!gl) return "WebGL off";
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      if (ext) {
        const raw = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "");
        const cleaned = raw.replace(/ANGLE\s*\([^,]*,\s*/i, "").replace(/\s*Direct3D.*|\s*OpenGL.*|\)+$/gi, "").replace(/[,;:\s]+$/g, "").trim();
        return (cleaned || raw).slice(0, 26);
      }
      return String(gl.getParameter(gl.RENDERER) || "WebGL").slice(0, 22);
    } catch (_) {
      return "WebGL";
    }
  };
  gpuName = detectGpu();

  const fmt = (b) => {
    const n = Number(b) || 0;
    if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(0) + " KB";
    return n + " B";
  };

  const fpsLoop = (now) => {
    frames++;
    if (now - lastFpsTs >= 1000) {
      liveFps = Math.round((frames * 1000) / (now - lastFpsTs));
      frames = 0;
      lastFpsTs = now;
    }
    rafId = requestAnimationFrame(fpsLoop);
  };

  const poll = async () => {
    try {
      const r = await fetch("/api/stats");
      const d = await r.json();
      hud.innerHTML =
        `<span><b>HP</b> ${d.device}</span>` +
        `<span><b>CPU</b> ${d.cpuPct}% (${d.cores}c)</span>` +
        `<span><b>RAM</b> ${d.ramPct}% (${fmt(d.ramUsedBytes)})</span>` +
        `<span><b>GPU</b> ${gpuName} · ${liveFps}fps</span>` +
        `<span><b>Disk</b> Video ${fmt(d.outputsBytes)} · tmp ${fmt(d.tmpBytes)}</span>`;
    } catch (_) {
      hud.innerHTML = `<span><b>Status</b> Server offline</span><span><b>GPU</b> ${gpuName} · ${liveFps}fps</span>`;
    }
  };

  const setEnabled = (on) => {
    toggle.checked = !!on;
    hud.classList.toggle("hidden", !on);
    try { localStorage.setItem(HUD_KEY, on ? "1" : "0"); } catch (_) {}
    if (timer) { clearInterval(timer); timer = null; }
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    if (on) {
      frames = 0;
      lastFpsTs = performance.now();
      rafId = requestAnimationFrame(fpsLoop);
      poll();
      timer = setInterval(poll, 1500);
    }
  };

  toggle.addEventListener("change", () => setEnabled(toggle.checked));
  try { setEnabled(localStorage.getItem(HUD_KEY) === "1"); } catch (_) { setEnabled(false); }
})();

// === v4.7 Hooks: Mode Ringan (HP Kentang) — matikan animasi, blur, shadow ===
(function initV47LiteMode() {
  const LITE_KEY = "cv_lite_mode_v1";
  const toggle = document.getElementById("toggleLiteMode");

  const apply = (on) => {
    document.body.classList.toggle("lite-mode", !!on);
    if (toggle) toggle.checked = !!on;
    try { localStorage.setItem(LITE_KEY, on ? "1" : "0"); } catch (_) {}
  };

  let initial = false;
  try { initial = localStorage.getItem(LITE_KEY) === "1"; } catch (_) {}
  apply(initial);

  if (toggle) {
    toggle.addEventListener("change", () => apply(toggle.checked));
  }
})();

// === v5.0 Motion Studio (Post-Render Modal + Alight Motion / AE-style Editor) ===
(function initV50MotionStudio() {
  const modal = document.getElementById("postRenderModal");
  const prPreview = document.getElementById("prPreviewVideo");
  const prMeta = document.getElementById("prMetaText");
  const btnPrEdit = document.getElementById("btnPrEdit");
  const btnPrGallery = document.getElementById("btnPrGallery");
  const btnPrClose = document.getElementById("btnPrClose");

  const video = document.getElementById("studioVideo");
  const stage = document.getElementById("studioStage");
  const emptyEl = document.getElementById("studioEmpty");
  const srcPill = document.getElementById("studioSourceName");
  const vignetteEl = document.getElementById("studioVignette");
  const textOverlay = document.getElementById("studioTextOverlay");
  const playBtn = document.getElementById("btnStudioPlay");
  const stepBack = document.getElementById("btnStudioStepBack");
  const stepFwd = document.getElementById("btnStudioStepFwd");
  const loopBtn = document.getElementById("btnStudioLoop");
  const timecodeEl = document.getElementById("studioTimecode");
  const timeline = document.getElementById("studioTimeline");
  const playhead = document.getElementById("tlPlayhead");
  const ruler = document.getElementById("tlRuler");
  const tlVideoBar = document.getElementById("tlVideoBar");
  const tlFxBar = document.getElementById("tlFxBar");
  const tlTxtBar = document.getElementById("tlTxtBar");
  const tlBgmBar = document.getElementById("tlBgmBar");
  const statusEl = document.getElementById("studioStatus");

  if (!video || !modal) return;

  const st = {
    sourceName: "",
    sourceUrl: "",
    duration: 0,
    trimStart: 0,
    trimEnd: 0,
    speed: 1,
    preset: "normal",
    brightness: 0,
    contrast: 1,
    saturation: 1,
    blur: 0,
    vignette: false,
    shake: false,
    text: "",
    textPos: "bottom",
    textSize: 44,
    textColor: "#ffffff",
    textStart: 0,
    textEnd: 0,
    textShadow: true,
    origVol: 1,
    bgmFile: "",
    bgmName: "",
    bgmVol: 0.5,
    fadeIn: 0,
    fadeOut: 0,
    loop: true,
  };

  let lastRendered = null;
  const fmtTc = (s) => {
    const n = Math.max(0, Number(s) || 0);
    const m = Math.floor(n / 60);
    const sec = (n % 60).toFixed(1).padStart(4, "0");
    return `${String(m).padStart(2, "0")}:${sec}`;
  };

  const clickNav = (tab) => {
    const b = document.querySelector(`.nav-btn[data-tab="${tab}"]`);
    if (b) b.click();
  };

  const applyPreviewVisuals = () => {
    let f = `brightness(${(1 + st.brightness).toFixed(2)}) contrast(${st.contrast.toFixed(2)}) saturate(${st.saturation.toFixed(2)})`;
    if (st.blur > 0.05) f += ` blur(${(st.blur * 0.6).toFixed(1)}px)`;
    if (st.preset === "bw") f += " grayscale(1)";
    else if (st.preset === "vintage") f += " sepia(0.55) contrast(0.95)";
    else if (st.preset === "cold") f += " hue-rotate(15deg) saturate(0.75) contrast(1.12)";
    else if (st.preset === "neon") f += " saturate(1.45) contrast(1.18)";
    else if (st.preset === "cinematic") f += " contrast(1.12) brightness(0.96)";
    video.style.filter = f;
    video.playbackRate = st.speed;
    video.volume = Math.min(1, st.origVol);
    vignetteEl.classList.toggle("hidden", !st.vignette);
    stage.classList.toggle("is-shaking", st.shake && !video.paused);

    const t = video.currentTime || 0;
    const inTextWindow = st.text && (st.textEnd <= st.textStart || (t >= st.textStart && t <= st.textEnd));
    textOverlay.classList.toggle("hidden", !inTextWindow);
    textOverlay.textContent = st.text;
    textOverlay.style.color = st.textColor;
    textOverlay.style.fontSize = `${Math.max(13, Math.round(st.textSize * 0.42))}px`;
    textOverlay.className = `studio-text-overlay pos-${st.textPos}${st.textShadow ? " has-shadow" : ""}${inTextWindow ? "" : " hidden"}`;

    // Update timeline bars
    const dur = Math.max(0.1, st.duration || 10);
    const pStart = (st.trimStart / dur) * 100;
    const pEnd = ((st.trimEnd > st.trimStart ? st.trimEnd : dur) / dur) * 100;
    tlVideoBar.style.left = `${pStart.toFixed(1)}%`;
    tlVideoBar.style.width = `${Math.max(4, pEnd - pStart).toFixed(1)}%`;
    tlFxBar.querySelector("span").textContent = st.preset === "normal" ? (st.shake ? "Shake FX" : "Normal") : st.preset.toUpperCase();
    tlTxtBar.classList.toggle("hidden", !st.text);
    if (st.text) {
      const ts = (st.textStart / dur) * 100;
      const te = ((st.textEnd > st.textStart ? st.textEnd : dur) / dur) * 100;
      tlTxtBar.style.left = `${ts.toFixed(1)}%`;
      tlTxtBar.style.width = `${Math.max(6, te - ts).toFixed(1)}%`;
      tlTxtBar.querySelector("span").textContent = st.text;
    }
    tlBgmBar.classList.toggle("hidden", !st.bgmFile);
    if (st.bgmFile) tlBgmBar.querySelector("span").textContent = st.bgmName || "BGM";
  };

  const updateTimecode = () => {
    const dur = st.duration || 0;
    const cur = video.currentTime || 0;
    timecodeEl.textContent = `${fmtTc(cur)} / ${fmtTc(dur)}`;
    if (dur > 0) {
      const pct = Math.min(100, Math.max(0, (cur / dur) * 100));
      const laneW = timeline.clientWidth - 54;
      playhead.style.left = `${44 + (laneW * pct) / 100}px`;
    }
    applyPreviewVisuals();
  };

  const loadVideoInStudio = (name, url) => {
    st.sourceName = name;
    st.sourceUrl = url;
    srcPill.textContent = name;
    emptyEl.classList.add("hidden");
    video.src = url;
    video.load();
    statusEl.textContent = "";
  };

  window.openInStudio = (name, url) => {
    loadVideoInStudio(name, url);
    clickNav("studio");
  };

  window.openPostRenderModal = (fd) => {
    if (!fd || !fd.name || !fd.url) return;
    lastRendered = fd;
    prMeta.textContent = `${fd.name} · ${(fd.size / (1024 * 1024)).toFixed(2)} MB`;
    prPreview.src = fd.url;
    modal.classList.remove("hidden");
  };

  const closeModal = () => {
    modal.classList.add("hidden");
    try { prPreview.pause(); } catch (_) {}
  };
  btnPrClose.onclick = closeModal;
  btnPrGallery.onclick = () => { closeModal(); clickNav("gallery"); };
  btnPrEdit.onclick = () => {
    closeModal();
    if (lastRendered) window.openInStudio(lastRendered.name, lastRendered.url);
  };

  document.getElementById("btnStudioPickGallery").onclick = () => clickNav("gallery");

  video.addEventListener("loadedmetadata", () => {
    st.duration = Number(video.duration) || 10;
    st.trimStart = 0;
    st.trimEnd = st.duration;
    st.textStart = 0;
    st.textEnd = st.duration;
    ["stTrimStart", "stTrimEnd", "stTextStart", "stTextEnd"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.max = st.duration.toFixed(1);
    });
    document.getElementById("stTrimStart").value = 0;
    document.getElementById("stTrimEnd").value = st.duration.toFixed(1);
    document.getElementById("stTextStart").value = 0;
    document.getElementById("stTextEnd").value = st.duration.toFixed(1);
    document.getElementById("lblTrimStart").textContent = "0.0s";
    document.getElementById("lblTrimEnd").textContent = `${st.duration.toFixed(1)}s`;
    document.getElementById("lblStTextStart").textContent = "0.0s";
    document.getElementById("lblStTextEnd").textContent = `${st.duration.toFixed(1)}s`;
    ruler.innerHTML = `<span>0.0s</span><span>${(st.duration * 0.5).toFixed(1)}s</span><span>${st.duration.toFixed(1)}s</span>`;
    updateTimecode();
  });

  video.addEventListener("timeupdate", () => {
    if (st.trimEnd > st.trimStart + 0.1 && video.currentTime >= st.trimEnd) {
      if (st.loop) { video.currentTime = st.trimStart; video.play().catch(() => {}); }
      else { video.pause(); }
    }
    updateTimecode();
  });
  video.addEventListener("play", () => { playBtn.textContent = "⏸"; stage.classList.toggle("is-shaking", st.shake); });
  video.addEventListener("pause", () => { playBtn.textContent = "▶"; stage.classList.remove("is-shaking"); });

  playBtn.onclick = () => {
    if (!st.sourceUrl) return;
    if (video.paused) {
      if (video.currentTime < st.trimStart || video.currentTime >= st.trimEnd) video.currentTime = st.trimStart;
      video.play().catch(() => {});
    } else video.pause();
  };
  stepBack.onclick = () => { video.currentTime = Math.max(0, (video.currentTime || 0) - 0.1); updateTimecode(); };
  stepFwd.onclick = () => { video.currentTime = Math.min(st.duration || 0, (video.currentTime || 0) + 0.1); updateTimecode(); };
  loopBtn.onclick = () => { st.loop = !st.loop; loopBtn.classList.toggle("active", st.loop); };

  // Scrub timeline with pointer/touch
  let scrubbing = false;
  const scrubTo = (clientX) => {
    if (!st.duration) return;
    const rect = timeline.getBoundingClientRect();
    const x = Math.min(rect.right - 10, Math.max(rect.left + 44, clientX));
    const pct = (x - (rect.left + 44)) / Math.max(1, rect.width - 54);
    video.currentTime = pct * st.duration;
    updateTimecode();
  };
  timeline.addEventListener("pointerdown", (e) => { scrubbing = true; scrubTo(e.clientX); });
  window.addEventListener("pointermove", (e) => { if (scrubbing) scrubTo(e.clientX); });
  window.addEventListener("pointerup", () => { scrubbing = false; });

  // Tool tabs
  document.querySelectorAll("#studioToolTabs .studio-tab").forEach((btn) => {
    btn.onclick = () => {
      document.querySelectorAll("#studioToolTabs .studio-tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".studio-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      const panel = document.querySelector(`.studio-panel[data-spanel="${btn.dataset.stool}"]`);
      if (panel) panel.classList.add("active");
    };
  });

  // Bind controls
  const bindRange = (id, key, lblId, fmt) => {
    const el = document.getElementById(id);
    const lbl = document.getElementById(lblId);
    if (!el) return;
    el.addEventListener("input", () => {
      st[key] = parseFloat(el.value) || 0;
      if (lbl) lbl.textContent = fmt(st[key]);
      applyPreviewVisuals();
    });
  };
  bindRange("stTrimStart", "trimStart", "lblTrimStart", (v) => `${v.toFixed(1)}s`);
  bindRange("stTrimEnd", "trimEnd", "lblTrimEnd", (v) => `${v.toFixed(1)}s`);
  bindRange("stBright", "brightness", "lblStBright", (v) => v.toFixed(2));
  bindRange("stContrast", "contrast", "lblStContrast", (v) => v.toFixed(2));
  bindRange("stSat", "saturation", "lblStSat", (v) => v.toFixed(2));
  bindRange("stBlur", "blur", "lblStBlur", (v) => v.toFixed(1));
  bindRange("stTextSize", "textSize", "lblStTextSize", (v) => `${Math.round(v)}px`);
  bindRange("stTextStart", "textStart", "lblStTextStart", (v) => `${v.toFixed(1)}s`);
  bindRange("stTextEnd", "textEnd", "lblStTextEnd", (v) => `${v.toFixed(1)}s`);
  bindRange("stOrigVol", "origVol", "lblStOrigVol", (v) => `${Math.round(v * 100)}%`);
  bindRange("stBgmVol", "bgmVol", "lblStBgmVol", (v) => `${Math.round(v * 100)}%`);
  bindRange("stFadeIn", "fadeIn", "lblStFadeIn", (v) => `${v.toFixed(1)}s`);
  bindRange("stFadeOut", "fadeOut", "lblStFadeOut", (v) => `${v.toFixed(1)}s`);

  document.getElementById("btnSetInNow").onclick = () => {
    st.trimStart = Math.min(st.trimEnd, video.currentTime || 0);
    document.getElementById("stTrimStart").value = st.trimStart.toFixed(1);
    document.getElementById("lblTrimStart").textContent = `${st.trimStart.toFixed(1)}s`;
    applyPreviewVisuals();
  };
  document.getElementById("btnSetOutNow").onclick = () => {
    st.trimEnd = Math.max(st.trimStart + 0.1, video.currentTime || st.duration);
    document.getElementById("stTrimEnd").value = st.trimEnd.toFixed(1);
    document.getElementById("lblTrimEnd").textContent = `${st.trimEnd.toFixed(1)}s`;
    applyPreviewVisuals();
  };

  document.querySelectorAll('.chip-row[data-group="studioSpeed"] .chip').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.chip-row[data-group="studioSpeed"] .chip').forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      st.speed = parseFloat(b.dataset.speed) || 1;
      applyPreviewVisuals();
    };
  });
  document.querySelectorAll('.chip-row[data-group="studioPreset"] .chip').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.chip-row[data-group="studioPreset"] .chip').forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      st.preset = b.dataset.preset || "normal";
      applyPreviewVisuals();
    };
  });
  document.querySelectorAll('.chip-row[data-group="studioTextPos"] .chip').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.chip-row[data-group="studioTextPos"] .chip').forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      st.textPos = b.dataset.pos || "bottom";
      applyPreviewVisuals();
    };
  });

  document.getElementById("stVignette").onchange = (e) => { st.vignette = e.target.checked; applyPreviewVisuals(); };
  document.getElementById("stShake").onchange = (e) => { st.shake = e.target.checked; applyPreviewVisuals(); };
  document.getElementById("stText").oninput = (e) => { st.text = e.target.value; applyPreviewVisuals(); };
  document.getElementById("stTextColor").oninput = (e) => { st.textColor = e.target.value; applyPreviewVisuals(); };
  document.getElementById("stTextShadow").onchange = (e) => { st.textShadow = e.target.checked; applyPreviewVisuals(); };

  // BGM Upload
  const bgmInput = document.getElementById("stBgmInput");
  const bgmLabel = document.getElementById("stBgmLabel");
  const clearBgmBtn = document.getElementById("btnClearBgm");
  bgmInput.onchange = async () => {
    const file = bgmInput.files && bgmInput.files[0];
    if (!file) return;
    bgmLabel.textContent = "Mengunggah BGM...";
    try {
      const r = await fetch("/api/editor/upload-bgm", {
        method: "POST",
        headers: { "x-filename": file.name },
        body: file,
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Upload gagal");
      st.bgmFile = d.bgmFile;
      st.bgmName = file.name;
      bgmLabel.textContent = `Aktif: ${file.name}`;
      clearBgmBtn.classList.remove("hidden");
      applyPreviewVisuals();
    } catch (err) {
      bgmLabel.textContent = `Gagal: ${err.message}`;
    }
  };
  clearBgmBtn.onclick = () => {
    st.bgmFile = ""; st.bgmName = ""; bgmInput.value = "";
    bgmLabel.textContent = "Belum ada BGM dipilih.";
    clearBgmBtn.classList.add("hidden");
    applyPreviewVisuals();
  };

  // Reset FX
  document.getElementById("btnStudioResetFx").onclick = () => {
    st.brightness = 0; st.contrast = 1; st.saturation = 1; st.blur = 0;
    st.vignette = false; st.shake = false; st.preset = "normal"; st.speed = 1;
    st.text = ""; st.fadeIn = 0; st.fadeOut = 0; st.origVol = 1;
    document.getElementById("stBright").value = 0; document.getElementById("lblStBright").textContent = "0.00";
    document.getElementById("stContrast").value = 1; document.getElementById("lblStContrast").textContent = "1.00";
    document.getElementById("stSat").value = 1; document.getElementById("lblStSat").textContent = "1.00";
    document.getElementById("stBlur").value = 0; document.getElementById("lblStBlur").textContent = "0.0";
    document.getElementById("stVignette").checked = false;
    document.getElementById("stShake").checked = false;
    document.getElementById("stText").value = "";
    document.getElementById("stFadeIn").value = 0; document.getElementById("lblStFadeIn").textContent = "0.0s";
    document.getElementById("stFadeOut").value = 0; document.getElementById("lblStFadeOut").textContent = "0.0s";
    document.getElementById("stOrigVol").value = 1; document.getElementById("lblStOrigVol").textContent = "100%";
    document.querySelectorAll('.chip-row[data-group="studioPreset"] .chip').forEach((x) => x.classList.toggle("active", x.dataset.preset === "normal"));
    document.querySelectorAll('.chip-row[data-group="studioSpeed"] .chip').forEach((x) => x.classList.toggle("active", x.dataset.speed === "1"));
    applyPreviewVisuals();
    statusEl.textContent = "Efek direset.";
  };

  // Export MP4 via real FFmpeg backend
  const exportBtn = document.getElementById("btnStudioExport");
  exportBtn.onclick = async () => {
    if (!st.sourceName) { statusEl.textContent = "Pilih atau render video dulu."; return; }
    exportBtn.disabled = true;
    exportBtn.textContent = "Mengekspor...";
    statusEl.textContent = "Memproses efek & audio dengan FFmpeg...";
    try {
      const r = await fetch("/api/editor/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: st.sourceName,
          trimStart: st.trimStart,
          trimEnd: st.trimEnd,
          speed: st.speed,
          preset: st.preset,
          brightness: st.brightness,
          contrast: st.contrast,
          saturation: st.saturation,
          blur: st.blur,
          vignette: st.vignette,
          shake: st.shake,
          text: st.text,
          textPos: st.textPos,
          textColor: st.textColor,
          textSize: st.textSize,
          textStart: st.textStart,
          textEnd: st.textEnd,
          textShadow: st.textShadow,
          origVol: st.origVol,
          bgmFile: st.bgmFile,
          bgmVol: st.bgmVol,
          fadeIn: st.fadeIn,
          fadeOut: st.fadeOut,
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Export gagal.");
      statusEl.textContent = `Selesai! ${d.name} (${(d.size / (1024 * 1024)).toFixed(2)} MB) tersimpan di Galeri.` + (d.note ? " " + d.note : "");
      clickNav("gallery");
    } catch (err) {
      statusEl.textContent = `Error: ${err.message}`;
    } finally {
      exportBtn.disabled = false;
      exportBtn.textContent = "Ekspor ke Galeri";
    }
  };
})();
