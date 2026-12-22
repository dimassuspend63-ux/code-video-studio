/* === Code -> Video v6.0 · Motion Studio (Alight Motion-Style Layer Engine) ===
 * Pure Vanilla JS Canvas 2D multi-layer compositor + Keyframes + Easing + FX
 * Exports real MP4 through existing /api/render/start -> /frame -> /finish FFmpeg pipeline
 */
(function initAMStudio() {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const canvas = $("amCanvas");
  const wrap = $("amCanvasWrap");
  if (!canvas || !wrap) return;
  const ctx = canvas.getContext("2d");

  const SVG_PLAY = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><polygon points="7,5 19,12 7,19"/></svg>';
  const SVG_PAUSE = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4.2" height="14" rx="1.2"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.2"/></svg>';

  const BG_MAP = {
    hitam: "#090c14",
    putih: "#ffffff",
    abu: "#d4d4d8",
    hijau: "#16a34a",
    biru: "#1d4ed8",
    transparan: "transparent",
  };

  const RATIO_DIMS = {
    "9:16": { w: 720, h: 1280 },
    "16:9": { w: 1280, h: 720 },
    "4:5": { w: 720, h: 900 },
    "1:1": { w: 720, h: 720 },
    "4:3": { w: 960, h: 720 },
  };

  const SWATCHES = ["#ffffff", "#000000", "#ef4444", "#f97316", "#facc15", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899"];

  const project = {
    name: "Proyek Baru",
    ratio: "9:16",
    res: 720,
    fps: 30,
    bg: "hitam",
    duration: 8.0,
    layers: [],
  };

  let selectedId = null;
  let playTime = 0;
  let isPlaying = false;
  let rafId = null;
  let lastTs = 0;
  let activeInspector = "transform";
  let aspectLock = true;
  let isExporting = false;

  const undoStack = [];
  const redoStack = [];
  const mediaCache = new Map(); // layerId -> HTMLVideoElement | HTMLImageElement

  const uid = () => "ly_" + Math.random().toString(36).slice(2, 9);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const fmtTc = (s) => {
    const n = Math.max(0, Number(s) || 0);
    const m = Math.floor(n / 60);
    const sec = (n % 60).toFixed(2).padStart(5, "0");
    return `${String(m).padStart(2, "0")}:${sec}`;
  };

  const getDims = () => {
    const base = RATIO_DIMS[project.ratio] || RATIO_DIMS["9:16"];
    const maxSide = Math.max(base.w, base.h);
    const scale = project.res / (project.ratio === "9:16" || project.ratio === "4:5" ? Math.min(base.w, base.h) : Math.max(base.w, base.h));
    let w = Math.round((base.w * scale) / 2) * 2;
    let h = Math.round((base.h * scale) / 2) * 2;
    if (project.ratio === "9:16" && project.res === 720) { w = 720; h = 1280; }
    if (project.ratio === "9:16" && project.res === 540) { w = 540; h = 960; }
    if (project.ratio === "9:16" && project.res === 1080) { w = 1080; h = 1920; }
    if (project.ratio === "16:9" && project.res === 720) { w = 1280; h = 720; }
    if (project.ratio === "16:9" && project.res === 1080) { w = 1920; h = 1080; }
    return { w: Math.max(240, w), h: Math.max(240, h), maxSide };
  };

  const snapshot = () => JSON.stringify(project);
  const pushUndo = () => {
    undoStack.push(snapshot());
    if (undoStack.length > 35) undoStack.shift();
    redoStack.length = 0;
  };

  const restoreState = (jsonStr) => {
    try {
      const parsed = JSON.parse(jsonStr);
      Object.assign(project, parsed);
      if (!project.layers.some((l) => l.id === selectedId)) {
        selectedId = project.layers.length ? project.layers[project.layers.length - 1].id : null;
      }
      syncCanvasSize();
      renderTimeline();
      syncInspector();
      drawFrame(playTime);
    } catch (_) {}
  };

  const getLayer = (id = selectedId) => project.layers.find((l) => l.id === id) || null;

  const evalEasing = (t, mode) => {
    const x = clamp(t, 0, 1);
    if (mode === "easeIn") return x * x;
    if (mode === "easeOut") return 1 - (1 - x) * (1 - x);
    if (mode === "easeInOut") return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
    if (mode === "bounce") {
      const c1 = 1.70158, c3 = c1 + 1;
      return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
    }
    return x;
  };

  const getPropAtTime = (layer, prop, t) => {
    const kfs = (layer.keyframes || [])
      .filter((k) => k[prop] !== undefined)
      .sort((a, b) => a.t - b.t);
    if (!kfs.length) return layer[prop];
    if (t <= kfs[0].t) return kfs[0][prop];
    if (t >= kfs[kfs.length - 1].t) return kfs[kfs.length - 1][prop];
    for (let i = 0; i < kfs.length - 1; i++) {
      const a = kfs[i], b = kfs[i + 1];
      if (t >= a.t && t <= b.t) {
        const span = Math.max(0.0001, b.t - a.t);
        const u = evalEasing((t - a.t) / span, layer.easing || "linear");
        return a[prop] + (b[prop] - a[prop]) * u;
      }
    }
    return layer[prop];
  };

  const syncCanvasSize = () => {
    const { w, h } = getDims();
    canvas.width = w;
    canvas.height = h;
    $("amProjName").textContent = project.name;
    $("amProjBadge").textContent = `${project.ratio} · ${project.res}p · ${project.fps}fps`;
  };

  // Shape drawing helper (mirrors AM's Bentuk menu)
  const drawShapePath = (c, shape, w, h) => {
    const hw = w / 2, hh = h / 2;
    c.beginPath();
    if (shape === "circle") {
      c.ellipse(0, 0, hw, hh, 0, 0, Math.PI * 2);
    } else if (shape === "triangle") {
      c.moveTo(0, -hh); c.lineTo(hw, hh); c.lineTo(-hw, hh); c.closePath();
    } else if (shape === "star") {
      const pts = 5, outer = Math.min(hw, hh), inner = outer * 0.44;
      for (let i = 0; i < pts * 2; i++) {
        const r = i % 2 === 0 ? outer : inner;
        const a = (i * Math.PI) / pts - Math.PI / 2;
        if (i === 0) c.moveTo(Math.cos(a) * r, Math.sin(a) * r);
        else c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      c.closePath();
    } else if (shape === "diamond") {
      c.moveTo(0, -hh); c.lineTo(hw, 0); c.lineTo(0, hh); c.lineTo(-hw, 0); c.closePath();
    } else if (shape === "heart") {
      c.moveTo(0, hh * 0.65);
      c.bezierCurveTo(-hw * 1.1, hh * 0.05, -hw * 0.9, -hh * 0.95, 0, -hh * 0.25);
      c.bezierCurveTo(hw * 0.9, -hh * 0.95, hw * 1.1, hh * 0.05, 0, hh * 0.65);
      c.closePath();
    } else if (shape === "arrow") {
      c.moveTo(-hw, -hh * 0.35); c.lineTo(hw * 0.1, -hh * 0.35); c.lineTo(hw * 0.1, -hh * 0.8);
      c.lineTo(hw, 0); c.lineTo(hw * 0.1, hh * 0.8); c.lineTo(hw * 0.1, hh * 0.35);
      c.lineTo(-hw, hh * 0.35); c.closePath();
    } else if (shape === "plus") {
      const t = Math.min(hw, hh) * 0.36;
      c.moveTo(-t, -hh); c.lineTo(t, -hh); c.lineTo(t, -t); c.lineTo(hw, -t);
      c.lineTo(hw, t); c.lineTo(t, t); c.lineTo(t, hh); c.lineTo(-t, hh);
      c.lineTo(-t, t); c.lineTo(-hw, t); c.lineTo(-hw, -t); c.lineTo(-t, -t); c.closePath();
    } else if (shape === "line") {
      c.roundRect(-hw, -Math.max(4, h * 0.08), w, Math.max(8, h * 0.16), 99);
    } else {
      c.roundRect(-hw, -hh, w, h, Math.min(hw, hh) * 0.18);
    }
  };

  const buildFilterString = (l) => {
    const isNeutral = !l.brightness && (l.contrast ?? 1) === 1 && (l.saturation ?? 1) === 1 && !(l.blur > 0.05) && (!l.preset || l.preset === "normal");
    if (isNeutral) return "none";
    let f = `brightness(${(1 + (l.brightness || 0)).toFixed(2)}) contrast(${(l.contrast ?? 1).toFixed(2)}) saturate(${(l.saturation ?? 1).toFixed(2)})`;
    if ((l.blur || 0) > 0.05) f += ` blur(${(l.blur * 1.2).toFixed(1)}px)`;
    if (l.preset === "bw") f += " grayscale(1)";
    else if (l.preset === "vintage") f += " sepia(0.58) contrast(0.94)";
    else if (l.preset === "cold") f += " hue-rotate(16deg) saturate(0.76) contrast(1.12)";
    else if (l.preset === "neon") f += " saturate(1.48) contrast(1.2)";
    else if (l.preset === "cinematic") f += " contrast(1.14) brightness(0.95)";
    return f;
  };

  const drawLayer = (c, l, t, drawSelection) => {
    if (l.hidden || t < l.start || t > l.end || l.type === "audio") return;
    const W = canvas.width, H = canvas.height;
    const x = getPropAtTime(l, "x", t);
    const y = getPropAtTime(l, "y", t);
    const scX = getPropAtTime(l, "scaleX", t);
    const scY = getPropAtTime(l, "scaleY", t);
    const rot = getPropAtTime(l, "rotate", t);
    const opacity = clamp(getPropAtTime(l, "opacity", t), 0, 1);

    const shakeX = l.shake ? Math.sin(t * 36) * 8 : 0;
    const shakeY = l.shake ? Math.cos(t * 42) * 8 : 0;

    c.save();
    c.globalAlpha = opacity;
    c.globalCompositeOperation = l.blend || "source-over";
    c.filter = buildFilterString(l);
    c.translate(W / 2 + x + shakeX, H / 2 + y + shakeY);
    c.rotate((rot * Math.PI) / 180);
    if (l.skewX || l.skewY) {
      c.transform(1, Math.tan(((l.skewY || 0) * Math.PI) / 180), Math.tan(((l.skewX || 0) * Math.PI) / 180), 1, 0, 0);
    }
    c.scale(scX, scY);

    if (l.shadow) {
      c.shadowColor = l.shadowColor || "rgba(0,0,0,0.85)";
      c.shadowBlur = l.shadowSize || 12;
      c.shadowOffsetX = 0;
      c.shadowOffsetY = 3;
    }

    let boxW = l.w || 220, boxH = l.h || 220;

    if (l.type === "video" || l.type === "image") {
      const el = mediaCache.get(l.id);
      if (el && ((l.type === "video" && el.readyState >= 2) || (l.type === "image" && el.complete))) {
        const nw = el.videoWidth || el.naturalWidth || W;
        const nh = el.videoHeight || el.naturalHeight || H;
        const fit = Math.min(W / nw, H / nh);
        boxW = nw * fit;
        boxH = nh * fit;
        c.drawImage(el, -boxW / 2, -boxH / 2, boxW, boxH);
        if (l.stroke && l.strokeWidth > 0) {
          c.shadowBlur = 0;
          c.strokeStyle = l.strokeColor || "#ffffff";
          c.lineWidth = l.strokeWidth;
          c.strokeRect(-boxW / 2, -boxH / 2, boxW, boxH);
        }
      }
    } else if (l.type === "shape") {
      drawShapePath(c, l.shape || "rect", boxW, boxH);
      c.fillStyle = l.color || "#38bdf8";
      c.fill();
      if (l.stroke && l.strokeWidth > 0) {
        c.shadowBlur = 0;
        c.strokeStyle = l.strokeColor || "#ffffff";
        c.lineWidth = l.strokeWidth;
        c.stroke();
      }
    } else if (l.type === "text") {
      const weight = l.bold ? "700" : "400";
      const italic = l.italic ? "italic " : "";
      const fSize = l.fontSize || 48;
      c.font = `${italic}${weight} ${fSize}px ${l.font || "Roboto, sans-serif"}`;
      c.textAlign = l.align || "center";
      c.textBaseline = "middle";
      const lines = String(l.text || "Teks").split("\n");
      const lh = fSize * 1.24;
      const totalH = lines.length * lh;
      let maxW = 80;
      lines.forEach((ln) => { maxW = Math.max(maxW, c.measureText(ln).width); });
      boxW = maxW + 24;
      boxH = totalH + 16;
      const tx = l.align === "left" ? -maxW / 2 : (l.align === "right" ? maxW / 2 : 0);
      lines.forEach((ln, idx) => {
        const ly = -totalH / 2 + lh * (idx + 0.5);
        if (l.stroke && l.strokeWidth > 0) {
          c.strokeStyle = l.strokeColor || "#000000";
          c.lineWidth = l.strokeWidth;
          c.lineJoin = "round";
          c.strokeText(ln, tx, ly);
        }
        c.fillStyle = l.color || "#ffffff";
        c.fillText(ln, tx, ly);
      });
    }

    // Store last rendered bounds for hit testing
    l._bw = boxW; l._bh = boxH;

    // Selection bounding box (only during editing, never during export!)
    if (drawSelection && l.id === selectedId) {
      c.filter = "none";
      c.shadowBlur = 0;
      c.globalAlpha = 1;
      c.globalCompositeOperation = "source-over";
      c.strokeStyle = "#38bdf8";
      c.lineWidth = Math.max(2, 2.5 / Math.max(0.2, Math.min(scX, scY)));
      c.setLineDash([8, 6]);
      c.strokeRect(-boxW / 2 - 4, -boxH / 2 - 4, boxW + 8, boxH + 8);
      c.setLineDash([]);
      const r = Math.max(8, 10 / Math.max(0.2, Math.min(scX, scY)));
      [[-boxW / 2 - 4, -boxH / 2 - 4], [boxW / 2 + 4, -boxH / 2 - 4], [-boxW / 2 - 4, boxH / 2 + 4], [boxW / 2 + 4, boxH / 2 + 4]].forEach(([cx, cy]) => {
        c.beginPath();
        c.arc(cx, cy, r, 0, Math.PI * 2);
        c.fillStyle = "#0ea5e9";
        c.fill();
        c.strokeStyle = "#ffffff";
        c.lineWidth = 2;
        c.stroke();
      });
    }
    c.restore();
  };

  const drawFrame = (t, forExport = false) => {
    const W = canvas.width, H = canvas.height;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (project.bg === "transparan") {
      if (!forExport) {
        const s = 24;
        for (let y = 0; y < H; y += s) {
          for (let x = 0; x < W; x += s) {
            ctx.fillStyle = ((x / s + y / s) % 2 === 0) ? "#1e293b" : "#0f172a";
            ctx.fillRect(x, y, s, s);
          }
        }
      }
    } else {
      ctx.fillStyle = BG_MAP[project.bg] || "#090c14";
      ctx.fillRect(0, 0, W, H);
    }
    for (const l of project.layers) {
      drawLayer(ctx, l, t, !forExport);
    }
    ctx.restore();

    if (!forExport) {
      $("amTimecode").textContent = `${fmtTc(t)} / ${fmtTc(project.duration)}`;
      const tl = $("amTimelineBody");
      if (tl) {
        const pct = clamp(t / Math.max(0.1, project.duration), 0, 1) * 100;
        const ph = $("amPlayhead");
        if (ph) {
          const laneW = Math.max(10, tl.clientWidth - 78);
          ph.style.left = `${72 + (laneW * pct) / 100}px`;
        }
      }
    }
  };

  const syncVideoElementsToTime = (t) => {
    for (const l of project.layers) {
      if (l.type !== "video") continue;
      const el = mediaCache.get(l.id);
      if (!el) continue;
      const target = clamp(t - l.start + (l.mediaOffset || 0), 0, Math.max(0, (el.duration || 0) - 0.05));
      if (Math.abs((el.currentTime || 0) - target) > 0.08) {
        try { el.currentTime = target; } catch (_) {}
      }
    }
  };

  const stopPlay = () => {
    isPlaying = false;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    $("btnAmPlay").innerHTML = SVG_PLAY;
    for (const el of mediaCache.values()) {
      if (el && el.tagName === "VIDEO") { try { el.pause(); } catch (_) {} }
    }
  };

  const tick = (now) => {
    if (!isPlaying) return;
    const elapsed = (now - lastTs) / 1000;
    if (elapsed < 0.032) { rafId = requestAnimationFrame(tick); return; }
    lastTs = now;
    playTime += elapsed;
    if (playTime >= project.duration) {
      playTime = 0;
      syncVideoElementsToTime(0);
    }
    drawFrame(playTime);
    rafId = requestAnimationFrame(tick);
  };

  const togglePlay = () => {
    if (isPlaying) { stopPlay(); return; }
    isPlaying = true;
    lastTs = performance.now();
    $("btnAmPlay").innerHTML = SVG_PAUSE;
    for (const l of project.layers) {
      if (l.type === "video") {
        const el = mediaCache.get(l.id);
        if (el) {
          syncVideoElementsToTime(playTime);
          el.play().catch(() => {});
        }
      }
    }
    rafId = requestAnimationFrame(tick);
  };

  // --- Timeline UI ---
  const renderTimeline = () => {
    const list = $("amLayersList");
    if (!list) return;
    const ruler = $("amRuler");
    if (ruler) {
      ruler.innerHTML = `<span>0.0s</span><span>${(project.duration * 0.5).toFixed(1)}s</span><span>${project.duration.toFixed(1)}s</span>`;
    }
    list.innerHTML = "";
    if (!project.layers.length) {
      list.innerHTML = `<div class="am-empty-tl">Belum ada layer. Tekan <b>+</b> untuk tambah Teks, Bentuk, Media, atau Audio.</div>`;
      return;
    }
    const ordered = [...project.layers].reverse();
    for (const l of ordered) {
      const row = document.createElement("div");
      row.className = `am-tl-row${l.id === selectedId ? " selected" : ""}`;
      const pStart = clamp((l.start / Math.max(0.1, project.duration)) * 100, 0, 100);
      const pWidth = clamp(((l.end - l.start) / Math.max(0.1, project.duration)) * 100, 4, 100 - pStart);
      const kfsHtml = (l.keyframes || []).map((k) => {
        const kp = clamp(((k.t - l.start) / Math.max(0.01, l.end - l.start)) * 100, 0, 100);
        return `<i class="am-kf-dot" style="left:${kp.toFixed(1)}%;"></i>`;
      }).join("");
      const badgeColor = l.type === "text" ? "ly-txt" : (l.type === "shape" ? "ly-shp" : (l.type === "audio" ? "ly-aud" : "ly-vid"));
      row.innerHTML = `
        <button type="button" class="am-eye-btn${l.hidden ? " off" : ""}" title="Sembunyikan/Tampilkan">${l.hidden ? "○" : "◉"}</button>
        <div class="am-tl-lane">
          <div class="am-tl-bar ${badgeColor}" style="left:${pStart.toFixed(1)}%;width:${pWidth.toFixed(1)}%;">
            <span>${(l.name || l.text || l.type).slice(0, 22)}</span>
            ${kfsHtml}
          </div>
        </div>`;
      row.querySelector(".am-eye-btn").onclick = (e) => {
        e.stopPropagation();
        pushUndo();
        l.hidden = !l.hidden;
        renderTimeline();
        drawFrame(playTime);
      };
      row.onclick = () => {
        selectedId = l.id;
        renderTimeline();
        syncInspector();
        drawFrame(playTime);
      };
      list.appendChild(row);
    }
  };

  // --- Inspector Sync ---
  const syncInspector = () => {
    const l = getLayer();
    const fDel = $("btnAmFloatDel");
    if (fDel) fDel.classList.toggle("hidden", !l || isExporting);
    const card = document.querySelector(".am-studio-card");
    const deck = $("amSelectionDeck");
    const idle = $("amIdleBar");
    const selName = $("amSelLayerName");
    if (card) card.classList.toggle("has-selection", !!l);
    if (deck) deck.classList.toggle("hidden", !l);
    if (idle) idle.classList.toggle("hidden", !!l);
    if (selName && l) selName.textContent = (l.name || l.text || l.type).slice(0, 26);
    const emptyMsg = $("amNoLayerHint");
    const panelWrap = $("amInspectorWrap");
    const editTextTab = document.querySelector('#amInspectorTabs [data-itool="text"]');
    if (!l) {
      emptyMsg.classList.remove("hidden");
      panelWrap.classList.add("hidden");
      return;
    }
    emptyMsg.classList.add("hidden");
    panelWrap.classList.remove("hidden");
    if (editTextTab) editTextTab.classList.toggle("hidden", l.type !== "text");
    if (activeInspector === "text" && l.type !== "text") activeInspector = "transform";

    document.querySelectorAll("#amInspectorTabs .studio-tab").forEach((b) => {
      b.classList.toggle("active", b.dataset.itool === activeInspector);
    });
    document.querySelectorAll(".am-ipanel").forEach((p) => {
      p.classList.toggle("active", p.dataset.ipanel === activeInspector);
    });

    // Transform
    $("amPosX").value = Math.round(getPropAtTime(l, "x", playTime) || 0);
    $("amPosY").value = Math.round(getPropAtTime(l, "y", playTime) || 0);
    $("amRot").value = Math.round(getPropAtTime(l, "rotate", playTime) || 0);
    $("lblAmRot").textContent = `${Math.round(getPropAtTime(l, "rotate", playTime) || 0)}°`;
    $("amScaleX").value = (getPropAtTime(l, "scaleX", playTime) || 1).toFixed(2);
    $("amScaleY").value = (getPropAtTime(l, "scaleY", playTime) || 1).toFixed(2);
    $("lblAmScaleX").textContent = `${Math.round((getPropAtTime(l, "scaleX", playTime) || 1) * 100)}%`;
    $("amSkewX").value = Math.round(l.skewX || 0);
    $("amSkewY").value = Math.round(l.skewY || 0);
    $("lblAmSkew").textContent = `${l.skewX || 0}° / ${l.skewY || 0}°`;
    $("btnAmKeyframe").classList.toggle("active", (l.keyframes || []).some((k) => Math.abs(k.t - playTime) < 0.08));
    $("lblAmKfCount").textContent = `${(l.keyframes || []).length} KF`;
    document.querySelectorAll('#amEasingChips .chip').forEach((b) => {
      b.classList.toggle("active", b.dataset.ease === (l.easing || "linear"));
    });

    // Blending & Opacity
    $("amOpacity").value = Math.round((getPropAtTime(l, "opacity", playTime) ?? 1) * 100);
    $("lblAmOpacity").textContent = `${$("amOpacity").value}%`;
    $("amBlend").value = l.blend || "source-over";

    // Color & Border & Shadow
    $("amFillColor").value = l.color || "#38bdf8";
    $("amStrokeOn").checked = !!l.stroke;
    $("amStrokeColor").value = l.strokeColor || "#ffffff";
    $("amStrokeWidth").value = l.strokeWidth || 4;
    $("lblAmStrokeWidth").textContent = `${l.strokeWidth || 4}px`;
    $("amShadowOn").checked = !!l.shadow;
    $("amShadowColor").value = l.shadowColor || "#000000";
    $("amShadowSize").value = l.shadowSize || 12;
    $("lblAmShadowSize").textContent = `${l.shadowSize || 12}px`;

    // FX
    $("amBright").value = l.brightness || 0;
    $("lblAmBright").textContent = (l.brightness || 0).toFixed(2);
    $("amContrast").value = l.contrast ?? 1;
    $("lblAmContrast").textContent = (l.contrast ?? 1).toFixed(2);
    $("amSat").value = l.saturation ?? 1;
    $("lblAmSat").textContent = (l.saturation ?? 1).toFixed(2);
    $("amBlur").value = l.blur || 0;
    $("lblAmBlur").textContent = (l.blur || 0).toFixed(1);
    $("amShake").checked = !!l.shake;
    document.querySelectorAll('#amFxPresets .chip').forEach((b) => {
      b.classList.toggle("active", b.dataset.preset === (l.preset || "normal"));
    });

    // Text
    if (l.type === "text") {
      $("amTextInput").value = l.text || "";
      $("amTextFont").value = l.font || "Roboto, sans-serif";
      $("amTextSize").value = l.fontSize || 48;
      $("lblAmTextSize").textContent = `${l.fontSize || 48}px`;
      $("amTextBold").classList.toggle("active", !!l.bold);
      $("amTextItalic").classList.toggle("active", !!l.italic);
      document.querySelectorAll('#amTextAlignChips .chip').forEach((b) => {
        b.classList.toggle("active", b.dataset.align === (l.align || "center"));
      });
    }
  };

  // --- Add Layer Helpers ---
  const addLayer = (layer) => {
    pushUndo();
    project.layers.push(layer);
    selectedId = layer.id;
    if (layer.type === "text") activeInspector = "text";
    else activeInspector = "transform";
    renderTimeline();
    syncInspector();
    drawFrame(playTime);
  };

  const loadVideoLayer = (name, url) => {
    const existing = project.layers.find((l) => l.type === "video" && l.sourceName === name);
    if (existing) {
      selectedId = existing.id;
      renderTimeline(); syncInspector(); drawFrame(playTime);
      return;
    }
    const v = document.createElement("video");
    v.src = url;
    v.crossOrigin = "anonymous";
    v.playsInline = true;
    v.preload = "auto";
    v.muted = false;
    const id = uid();
    mediaCache.set(id, v);
    v.addEventListener("loadedmetadata", () => {
      const dur = Math.max(1, Number(v.duration) || 8);
      if (!project.layers.length || dur > project.duration) project.duration = Math.ceil(dur * 10) / 10;
      const ly = getLayer(id);
      if (ly) { ly.end = dur; }
      renderTimeline();
      drawFrame(playTime);
    });
    v.addEventListener("seeked", () => drawFrame(playTime));
    addLayer({
      id, type: "video", name, sourceName: name, sourceUrl: url,
      start: 0, end: project.duration, mediaOffset: 0,
      x: 0, y: 0, scaleX: 1, scaleY: 1, rotate: 0, skewX: 0, skewY: 0,
      opacity: 1, blend: "source-over", color: "#ffffff",
      stroke: false, strokeColor: "#ffffff", strokeWidth: 4,
      shadow: false, shadowColor: "#000000", shadowSize: 12,
      brightness: 0, contrast: 1, saturation: 1, blur: 0, preset: "normal", shake: false,
      easing: "linear", keyframes: [], hidden: false,
    });
  };

  // Expose hooks used by app.js (Post-Render Modal & Galeri "Edit" button)
  window.openInStudio = (name, url) => {
    loadVideoLayer(name, url);
    const navBtn = document.querySelector('.nav-btn[data-tab="studio"]');
    if (navBtn) navBtn.click();
  };

  window.openPostRenderModal = (fd) => {
    if (!fd || !fd.name || !fd.url) return;
    const modal = $("postRenderModal");
    if (!modal) return;
    $("prMetaText").textContent = `${fd.name} · ${(fd.size / (1024 * 1024)).toFixed(2)} MB`;
    $("prPreviewVideo").src = fd.url;
    modal.classList.remove("hidden");
    $("btnPrEdit").onclick = () => {
      modal.classList.add("hidden");
      try { $("prPreviewVideo").pause(); } catch (_) {}
      window.openInStudio(fd.name, fd.url);
    };
    $("btnPrGallery").onclick = () => {
      modal.classList.add("hidden");
      try { $("prPreviewVideo").pause(); } catch (_) {}
      const g = document.querySelector('.nav-btn[data-tab="gallery"]');
      if (g) g.click();
    };
    $("btnPrClose").onclick = () => {
      modal.classList.add("hidden");
      try { $("prPreviewVideo").pause(); } catch (_) {}
    };
  };

  // --- Direct Canvas Drag / Scale ---
  let dragMode = null;
  let dragStart = null;
  const getCanvasPoint = (e) => {
    const r = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * canvas.width - canvas.width / 2,
      y: ((e.clientY - r.top) / r.height) * canvas.height - canvas.height / 2,
    };
  };

  canvas.addEventListener("pointerdown", (e) => {
    if (isExporting) return;
    const pt = getCanvasPoint(e);
    const sel = getLayer();
    if (sel && !sel.hidden && playTime >= sel.start && playTime <= sel.end) {
      const scX = getPropAtTime(sel, "scaleX", playTime) || 1;
      const scY = getPropAtTime(sel, "scaleY", playTime) || 1;
      const hx = (getPropAtTime(sel, "x", playTime) || 0) + ((sel._bw || 200) * scX) / 2;
      const hy = (getPropAtTime(sel, "y", playTime) || 0) + ((sel._bh || 200) * scY) / 2;
      if (Math.hypot(pt.x - hx, pt.y - hy) < 42) {
        dragMode = "scale";
        dragStart = { pt, scX, scY, dist: Math.max(20, Math.hypot(pt.x - (getPropAtTime(sel, "x", playTime) || 0), pt.y - (getPropAtTime(sel, "y", playTime) || 0))) };
        pushUndo();
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    // Hit test top-to-bottom
    for (let i = project.layers.length - 1; i >= 0; i--) {
      const l = project.layers[i];
      if (l.hidden || l.type === "audio" || playTime < l.start || playTime > l.end) continue;
      const lx = getPropAtTime(l, "x", playTime) || 0;
      const ly = getPropAtTime(l, "y", playTime) || 0;
      const bw = ((l._bw || 220) * (getPropAtTime(l, "scaleX", playTime) || 1)) / 2 + 18;
      const bh = ((l._bh || 220) * (getPropAtTime(l, "scaleY", playTime) || 1)) / 2 + 18;
      if (Math.abs(pt.x - lx) <= bw && Math.abs(pt.y - ly) <= bh) {
        selectedId = l.id;
        dragMode = "move";
        dragStart = { pt, x: lx, y: ly };
        pushUndo();
        renderTimeline();
        syncInspector();
        drawFrame(playTime);
        canvas.setPointerCapture(e.pointerId);
        return;
      }
    }
    // Tap area kosong = sembunyikan panel fitur agar preview jadi gede (ala Alight Motion)
    if (selectedId !== null) {
      selectedId = null;
      renderTimeline();
      syncInspector();
      drawFrame(playTime);
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!dragMode || !dragStart) return;
    const l = getLayer();
    if (!l) return;
    const pt = getCanvasPoint(e);
    if (dragMode === "move") {
      l.x = dragStart.x + (pt.x - dragStart.pt.x);
      l.y = dragStart.y + (pt.y - dragStart.pt.y);
      $("amPosX").value = Math.round(l.x);
      $("amPosY").value = Math.round(l.y);
    } else if (dragMode === "scale") {
      const lx = getPropAtTime(l, "x", playTime) || 0;
      const ly = getPropAtTime(l, "y", playTime) || 0;
      const d = Math.max(15, Math.hypot(pt.x - lx, pt.y - ly));
      const ratio = d / dragStart.dist;
      l.scaleX = clamp(dragStart.scX * ratio, 0.1, 4);
      l.scaleY = aspectLock ? clamp(dragStart.scY * ratio, 0.1, 4) : l.scaleY;
      $("amScaleX").value = l.scaleX.toFixed(2);
      $("amScaleY").value = l.scaleY.toFixed(2);
      $("lblAmScaleX").textContent = `${Math.round(l.scaleX * 100)}%`;
    }
    drawFrame(playTime);
  });

  canvas.addEventListener("pointerup", () => { dragMode = null; dragStart = null; });

  // --- Timeline Scrub ---
  const tlBody = $("amTimelineBody");
  let scrubbing = false;
  const scrubAt = (clientX) => {
    const r = tlBody.getBoundingClientRect();
    const x = clamp(clientX, r.left + 72, r.right - 6);
    const pct = (x - (r.left + 72)) / Math.max(1, r.width - 78);
    playTime = pct * project.duration;
    syncVideoElementsToTime(playTime);
    drawFrame(playTime);
    syncInspector();
  };
  tlBody.addEventListener("pointerdown", (e) => {
    if (e.target.classList.contains("am-eye-btn")) return;
    scrubbing = true;
    scrubAt(e.clientX);
  });
  window.addEventListener("pointermove", (e) => { if (scrubbing) scrubAt(e.clientX); });
  window.addEventListener("pointerup", () => { scrubbing = false; });

  // --- Transport Controls ---
  $("btnAmPlay").onclick = togglePlay;
  $("btnAmStepBack").onclick = () => { playTime = Math.max(0, playTime - 1 / project.fps); syncVideoElementsToTime(playTime); drawFrame(playTime); syncInspector(); };
  $("btnAmStepFwd").onclick = () => { playTime = Math.min(project.duration, playTime + 1 / project.fps); syncVideoElementsToTime(playTime); drawFrame(playTime); syncInspector(); };
  $("btnAmUndo").onclick = () => { if (undoStack.length) { redoStack.push(snapshot()); restoreState(undoStack.pop()); } };
  $("btnAmRedo").onclick = () => { if (redoStack.length) { undoStack.push(snapshot()); restoreState(redoStack.pop()); } };

  // --- Layer Actions ---
  $("btnAmTrimIn").onclick = () => {
    const l = getLayer(); if (!l) return;
    pushUndo(); l.start = clamp(playTime, 0, Math.max(0, l.end - 0.1));
    renderTimeline(); drawFrame(playTime);
  };
  $("btnAmTrimOut").onclick = () => {
    const l = getLayer(); if (!l) return;
    pushUndo(); l.end = clamp(playTime, l.start + 0.1, project.duration);
    renderTimeline(); drawFrame(playTime);
  };
  $("btnAmSplit").onclick = () => {
    const l = getLayer(); if (!l || playTime <= l.start + 0.1 || playTime >= l.end - 0.1) return;
    pushUndo();
    const copy = JSON.parse(JSON.stringify(l));
    copy.id = uid();
    copy.start = playTime;
    copy.name = (l.name || l.type) + " (2)";
    if (l.type === "video") {
      copy.mediaOffset = (l.mediaOffset || 0) + (playTime - l.start);
      const srcEl = mediaCache.get(l.id);
      if (srcEl) {
        const v2 = document.createElement("video");
        v2.src = srcEl.src; v2.crossOrigin = "anonymous"; v2.playsInline = true; v2.preload = "auto";
        mediaCache.set(copy.id, v2);
      }
    }
    l.end = playTime;
    project.layers.push(copy);
    selectedId = copy.id;
    renderTimeline(); syncInspector(); drawFrame(playTime);
  };
  $("btnAmDup").onclick = () => {
    const l = getLayer(); if (!l) return;
    pushUndo();
    const copy = JSON.parse(JSON.stringify(l));
    copy.id = uid(); copy.x = (copy.x || 0) + 28; copy.y = (copy.y || 0) + 28;
    copy.name = (l.name || l.type) + " copy";
    if (l.type === "video" || l.type === "image") {
      const srcEl = mediaCache.get(l.id);
      if (srcEl) mediaCache.set(copy.id, srcEl);
    }
    project.layers.push(copy);
    selectedId = copy.id;
    renderTimeline(); syncInspector(); drawFrame(playTime);
  };
  $("btnAmDel").onclick = () => {
    const idx = project.layers.findIndex((l) => l.id === selectedId);
    if (idx < 0) return;
    pushUndo();
    project.layers.splice(idx, 1);
    selectedId = project.layers.length ? project.layers[project.layers.length - 1].id : null;
    renderTimeline(); syncInspector(); drawFrame(playTime);
  };
  $("btnAmUp").onclick = () => {
    const i = project.layers.findIndex((l) => l.id === selectedId);
    if (i < 0 || i >= project.layers.length - 1) return;
    pushUndo();
    [project.layers[i], project.layers[i + 1]] = [project.layers[i + 1], project.layers[i]];
    renderTimeline(); drawFrame(playTime);
  };
  $("btnAmDown").onclick = () => {
    const i = project.layers.findIndex((l) => l.id === selectedId);
    if (i <= 0) return;
    pushUndo();
    [project.layers[i], project.layers[i - 1]] = [project.layers[i - 1], project.layers[i]];
    renderTimeline(); drawFrame(playTime);
  };

  // --- Inspector Tabs ---
  document.querySelectorAll("#amInspectorTabs .studio-tab").forEach((b) => {
    b.onclick = () => { activeInspector = b.dataset.itool; syncInspector(); };
  });

  // Transform inputs
  $("amPosX").oninput = (e) => { const l = getLayer(); if (l) { l.x = parseFloat(e.target.value) || 0; drawFrame(playTime); } };
  $("amPosY").oninput = (e) => { const l = getLayer(); if (l) { l.y = parseFloat(e.target.value) || 0; drawFrame(playTime); } };
  $("amRot").oninput = (e) => { const l = getLayer(); if (l) { l.rotate = parseFloat(e.target.value) || 0; $("lblAmRot").textContent = `${l.rotate}°`; drawFrame(playTime); } };
  $("amScaleX").oninput = (e) => {
    const l = getLayer(); if (!l) return;
    l.scaleX = clamp(parseFloat(e.target.value) || 1, 0.1, 4);
    if (aspectLock) { l.scaleY = l.scaleX; $("amScaleY").value = l.scaleY.toFixed(2); }
    $("lblAmScaleX").textContent = `${Math.round(l.scaleX * 100)}%`;
    drawFrame(playTime);
  };
  $("amScaleY").oninput = (e) => { const l = getLayer(); if (l) { l.scaleY = clamp(parseFloat(e.target.value) || 1, 0.1, 4); drawFrame(playTime); } };
  $("btnAmLockScale").onclick = () => { aspectLock = !aspectLock; $("btnAmLockScale").classList.toggle("active", aspectLock); };
  $("amSkewX").oninput = (e) => { const l = getLayer(); if (l) { l.skewX = parseFloat(e.target.value) || 0; $("lblAmSkew").textContent = `${l.skewX}° / ${l.skewY || 0}°`; drawFrame(playTime); } };
  $("amSkewY").oninput = (e) => { const l = getLayer(); if (l) { l.skewY = parseFloat(e.target.value) || 0; $("lblAmSkew").textContent = `${l.skewX || 0}° / ${l.skewY}°`; drawFrame(playTime); } };
  $("btnAmResetTransform").onclick = () => {
    const l = getLayer(); if (!l) return;
    pushUndo();
    l.x = 0; l.y = 0; l.scaleX = 1; l.scaleY = 1; l.rotate = 0; l.skewX = 0; l.skewY = 0;
    syncInspector(); drawFrame(playTime);
  };

  // Keyframe ◆ toggle
  $("btnAmKeyframe").onclick = () => {
    const l = getLayer(); if (!l) return;
    pushUndo();
    if (!l.keyframes) l.keyframes = [];
    const idx = l.keyframes.findIndex((k) => Math.abs(k.t - playTime) < 0.08);
    if (idx >= 0) {
      l.keyframes.splice(idx, 1);
    } else {
      l.keyframes.push({ t: Number(playTime.toFixed(2)), x: l.x || 0, y: l.y || 0, scaleX: l.scaleX ?? 1, scaleY: l.scaleY ?? 1, rotate: l.rotate || 0, opacity: l.opacity ?? 1 });
    }
    renderTimeline(); syncInspector(); drawFrame(playTime);
  };

  // Easing curve chips (require >= 2 keyframes like AM!)
  document.querySelectorAll("#amEasingChips .chip").forEach((b) => {
    b.onclick = () => {
      const l = getLayer(); if (!l) return;
      if ((l.keyframes || []).length < 2) {
        $("amStatus").textContent = "Minimal 2 keyframe ◆ dulu di waktu berbeda sebelum mengatur easing!";
        return;
      }
      pushUndo();
      l.easing = b.dataset.ease;
      $("amStatus").textContent = `Easing diubah ke ${b.textContent}.`;
      syncInspector(); drawFrame(playTime);
    };
  });

  // Blending & Opacity
  $("amOpacity").oninput = (e) => { const l = getLayer(); if (l) { l.opacity = (parseFloat(e.target.value) || 0) / 100; $("lblAmOpacity").textContent = `${e.target.value}%`; drawFrame(playTime); } };
  $("amBlend").onchange = (e) => { const l = getLayer(); if (l) { l.blend = e.target.value; drawFrame(playTime); } };

  // Color, Border, Shadow
  $("amFillColor").oninput = (e) => { const l = getLayer(); if (l) { l.color = e.target.value; drawFrame(playTime); } };
  $("amStrokeOn").onchange = (e) => { const l = getLayer(); if (l) { l.stroke = e.target.checked; drawFrame(playTime); } };
  $("amStrokeColor").oninput = (e) => { const l = getLayer(); if (l) { l.strokeColor = e.target.value; drawFrame(playTime); } };
  $("amStrokeWidth").oninput = (e) => { const l = getLayer(); if (l) { l.strokeWidth = parseFloat(e.target.value) || 0; $("lblAmStrokeWidth").textContent = `${l.strokeWidth}px`; drawFrame(playTime); } };
  $("amShadowOn").onchange = (e) => { const l = getLayer(); if (l) { l.shadow = e.target.checked; drawFrame(playTime); } };
  $("amShadowColor").oninput = (e) => { const l = getLayer(); if (l) { l.shadowColor = e.target.value; drawFrame(playTime); } };
  $("amShadowSize").oninput = (e) => { const l = getLayer(); if (l) { l.shadowSize = parseFloat(e.target.value) || 0; $("lblAmShadowSize").textContent = `${l.shadowSize}px`; drawFrame(playTime); } };

  // Swatches
  const swWrap = $("amColorSwatches");
  if (swWrap) {
    SWATCHES.forEach((hex) => {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "am-swatch"; btn.style.background = hex; btn.title = hex;
      btn.onclick = () => { const l = getLayer(); if (l) { l.color = hex; $("amFillColor").value = hex; drawFrame(playTime); } };
      swWrap.appendChild(btn);
    });
  }

  // FX
  $("amBright").oninput = (e) => { const l = getLayer(); if (l) { l.brightness = parseFloat(e.target.value) || 0; $("lblAmBright").textContent = l.brightness.toFixed(2); drawFrame(playTime); } };
  $("amContrast").oninput = (e) => { const l = getLayer(); if (l) { l.contrast = parseFloat(e.target.value) || 1; $("lblAmContrast").textContent = l.contrast.toFixed(2); drawFrame(playTime); } };
  $("amSat").oninput = (e) => { const l = getLayer(); if (l) { l.saturation = parseFloat(e.target.value) || 1; $("lblAmSat").textContent = l.saturation.toFixed(2); drawFrame(playTime); } };
  $("amBlur").oninput = (e) => { const l = getLayer(); if (l) { l.blur = parseFloat(e.target.value) || 0; $("lblAmBlur").textContent = l.blur.toFixed(1); drawFrame(playTime); } };
  $("amShake").onchange = (e) => { const l = getLayer(); if (l) { l.shake = e.target.checked; drawFrame(playTime); } };
  document.querySelectorAll("#amFxPresets .chip").forEach((b) => {
    b.onclick = () => { const l = getLayer(); if (l) { l.preset = b.dataset.preset; syncInspector(); drawFrame(playTime); } };
  });

  // Text editor
  $("amTextInput").oninput = (e) => { const l = getLayer(); if (l && l.type === "text") { l.text = e.target.value; l.name = e.target.value.slice(0, 20) || "Teks"; renderTimeline(); drawFrame(playTime); } };
  $("amTextFont").onchange = (e) => { const l = getLayer(); if (l) { l.font = e.target.value; drawFrame(playTime); } };
  $("amTextSize").oninput = (e) => { const l = getLayer(); if (l) { l.fontSize = parseInt(e.target.value, 10) || 48; $("lblAmTextSize").textContent = `${l.fontSize}px`; drawFrame(playTime); } };
  $("amTextBold").onclick = () => { const l = getLayer(); if (l) { l.bold = !l.bold; syncInspector(); drawFrame(playTime); } };
  $("amTextItalic").onclick = () => { const l = getLayer(); if (l) { l.italic = !l.italic; syncInspector(); drawFrame(playTime); } };
  document.querySelectorAll("#amTextAlignChips .chip").forEach((b) => {
    b.onclick = () => { const l = getLayer(); if (l) { l.align = b.dataset.align; syncInspector(); drawFrame(playTime); } };
  });

  // --- Add Layer Sheet ---
  const addSheet = $("amAddSheet");
  $("btnAmAdd").onclick = () => addSheet.classList.remove("hidden");
  $("btnCloseAddSheet").onclick = () => addSheet.classList.add("hidden");

  $("btnAddTextLayer").onclick = () => {
    addSheet.classList.add("hidden");
    addLayer({
      id: uid(), type: "text", name: "Teks Baru", text: "Halo DMsDev",
      start: playTime, end: Math.min(project.duration, Math.max(playTime + 3, project.duration)),
      x: 0, y: 0, scaleX: 1, scaleY: 1, rotate: 0, skewX: 0, skewY: 0,
      opacity: 1, blend: "source-over", color: "#ffffff",
      font: "Roboto, sans-serif", fontSize: 56, bold: true, italic: false, align: "center",
      stroke: true, strokeColor: "#000000", strokeWidth: 4,
      shadow: true, shadowColor: "rgba(0,0,0,0.8)", shadowSize: 10,
      brightness: 0, contrast: 1, saturation: 1, blur: 0, preset: "normal", shake: false,
      easing: "linear", keyframes: [], hidden: false,
    });
  };

  document.querySelectorAll("[data-add-shape]").forEach((btn) => {
    btn.onclick = () => {
      addSheet.classList.add("hidden");
      const sh = btn.dataset.addShape;
      addLayer({
        id: uid(), type: "shape", shape: sh, name: `Bentuk: ${sh}`,
        w: 220, h: 220,
        start: playTime, end: Math.min(project.duration, Math.max(playTime + 3, project.duration)),
        x: 0, y: 0, scaleX: 1, scaleY: 1, rotate: 0, skewX: 0, skewY: 0,
        opacity: 1, blend: "source-over", color: "#38bdf8",
        stroke: false, strokeColor: "#ffffff", strokeWidth: 4,
        shadow: false, shadowColor: "rgba(0,0,0,0.7)", shadowSize: 14,
        brightness: 0, contrast: 1, saturation: 1, blur: 0, preset: "normal", shake: false,
        easing: "linear", keyframes: [], hidden: false,
      });
    };
  });

  $("amImgInput").onchange = (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    addSheet.classList.add("hidden");
    const url = URL.createObjectURL(file);
    const img = new Image();
    const id = uid();
    mediaCache.set(id, img);
    img.onload = () => drawFrame(playTime);
    img.src = url;
    addLayer({
      id, type: "image", name: file.name.slice(0, 20),
      start: playTime, end: project.duration,
      x: 0, y: 0, scaleX: 1, scaleY: 1, rotate: 0, skewX: 0, skewY: 0,
      opacity: 1, blend: "source-over", color: "#ffffff",
      stroke: false, strokeColor: "#ffffff", strokeWidth: 4,
      shadow: false, shadowColor: "#000000", shadowSize: 12,
      brightness: 0, contrast: 1, saturation: 1, blur: 0, preset: "normal", shake: false,
      easing: "linear", keyframes: [], hidden: false,
    });
    e.target.value = "";
  };

  $("amBgmInput").onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    addSheet.classList.add("hidden");
    $("amStatus").textContent = "Mengunggah BGM...";
    try {
      const r = await fetch("/api/editor/upload-bgm", {
        method: "POST", headers: { "x-filename": file.name }, body: file,
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || "Upload gagal");
      addLayer({
        id: uid(), type: "audio", name: file.name.slice(0, 22), bgmFile: d.bgmFile,
        start: 0, end: project.duration, opacity: 1, hidden: false, keyframes: [],
      });
      $("amStatus").textContent = `Audio BGM aktif: ${file.name}`;
    } catch (err) {
      $("amStatus").textContent = `Gagal upload BGM: ${err.message}`;
    }
    e.target.value = "";
  };

  // --- Project Settings Modal ---
  const projModal = $("amProjModal");
  $("btnAmProjSettings").onclick = () => {
    $("amCfgName").value = project.name;
    $("amCfgRatio").value = project.ratio;
    $("amCfgRes").value = String(project.res);
    $("amCfgFps").value = String(project.fps);
    $("amCfgBg").value = project.bg;
    $("amCfgDur").value = String(project.duration);
    projModal.classList.remove("hidden");
  };
  $("btnCloseProjModal").onclick = () => projModal.classList.add("hidden");
  $("btnApplyProjModal").onclick = () => {
    project.name = $("amCfgName").value.trim() || "Proyek Baru";
    project.ratio = $("amCfgRatio").value;
    project.res = parseInt($("amCfgRes").value, 10) || 720;
    project.fps = parseInt($("amCfgFps").value, 10) || 30;
    project.bg = $("amCfgBg").value;
    project.duration = Math.max(1, parseFloat($("amCfgDur").value) || 8);
    syncCanvasSize(); renderTimeline(); drawFrame(playTime);
    projModal.classList.add("hidden");
  };

  // --- Export Sheet (Video MP4 via real canvas frames -> FFmpeg, PNG, JSON Project) ---
  const expModal = $("amExportModal");
  $("btnAmExportOpen").onclick = () => expModal.classList.remove("hidden");
  $("btnCloseExpModal").onclick = () => expModal.classList.add("hidden");

  $("btnAmExportPng").onclick = () => {
    drawFrame(playTime, true);
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = `frame-${Date.now()}.png`;
    a.click();
    drawFrame(playTime, false);
    expModal.classList.add("hidden");
    $("amStatus").textContent = "Frame PNG berhasil diunduh!";
  };

  $("btnAmSaveProj").onclick = () => {
    const blob = new Blob([JSON.stringify(project, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${project.name.replace(/[^a-z0-9-_]+/gi, "_") || "proyek"}.am.json`;
    a.click();
    expModal.classList.add("hidden");
  };

  $("btnAmExportMp4").onclick = async () => {
    if (isExporting) return;
    stopPlay();
    isExporting = true;
    expModal.classList.add("hidden");
    const status = $("amStatus");
    const bar = $("amExportBar");
    const expFpsEl = $("amExportFps");
    const exportFps = Math.max(12, Math.min(60, Number(expFpsEl ? expFpsEl.value : project.fps) || 24));
    const total = Math.max(1, Math.round(project.duration * exportFps));
    const jobId = `am-${Date.now()}`;
    const audioLayer = project.layers.find((l) => l.type === "audio" && !l.hidden && l.bgmFile);
    const videoLayer = project.layers.find((l) => l.type === "video" && !l.hidden && l.sourceName);
    const hasVideoLayer = Boolean(videoLayer);
    const t0 = performance.now();
    try {
      status.textContent = "Menyiapkan ekspor MP4...";
      const startRes = await fetch("/api/render/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobId, fps: exportFps, width: canvas.width, height: canvas.height, frames: total }),
      });
      const sd = await startRes.json();
      if (!startRes.ok) throw new Error(sd.error || "Gagal memulai render.");

      for (let i = 0; i < total; i++) {
        const t = i / exportFps;
        syncVideoElementsToTime(t);
        // Tiny wait for video frame decode only if video layer present
        if (hasVideoLayer) {
          await new Promise((r) => setTimeout(r, 8));
        }
        drawFrame(t, true);
        const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.82));
        await fetch(`/api/render/frame?jobId=${encodeURIComponent(jobId)}&index=${i}`, {
          method: "POST",
          headers: { "Content-Type": "image/jpeg" },
          body: blob,
        });
        const pct = Math.round(((i + 1) / total) * 100);
        if (bar) bar.style.width = `${pct}%`;
        const elSec = (performance.now() - t0) / 1000; const eta = i > 1 ? Math.round(((elSec / (i + 1)) * (total - i - 1))) : 0; status.textContent = `Ekspor ${i + 1}/${total} (${pct}%) · ${exportFps}fps · sisa ~${eta}d`;
      }

      status.textContent = "Menyusun MP4 dengan FFmpeg...";
      const finRes = await fetch("/api/render/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId,
          fps: exportFps,
          quality: "pro",
          sourceVideo: videoLayer ? videoLayer.sourceName : "",
          sourceOffset: videoLayer ? (videoLayer.mediaOffset || 0) : 0,
          audioFile: audioLayer ? audioLayer.bgmFile : "",
          frames: total,
          title: (project && project.name && project.name !== "Proyek Baru")
            ? project.name
            : (videoLayer && videoLayer.sourceName ? "Edit-" + videoLayer.sourceName.replace(/\.[^.]+$/, "") : (project.name || "Motion-Studio")),
        }),
      });
      const fd = await finRes.json();
      if (!finRes.ok) throw new Error(fd.error || "FFmpeg gagal.");
      status.textContent = `Selesai! ${fd.name} (${(fd.size / (1024 * 1024)).toFixed(2)} MB) tersimpan di Galeri.`;
      drawFrame(playTime, false);
      const gBtn = document.querySelector('.nav-btn[data-tab="gallery"]');
      if (gBtn) gBtn.click();
    } catch (err) {
      status.textContent = `Gagal ekspor: ${err.message}`;
      drawFrame(playTime, false);
    } finally {
      isExporting = false;
      if (bar) bar.style.width = "0%";
    }
  };


  // === v6.1 Guided 4-Step Navigation & Quick Actions ===
  const switchStep = window.__amSwitchStep = (step) => {
    document.querySelectorAll("#amStepNav .am-step-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.step === step);
    });
    document.querySelectorAll(".am-step-page").forEach((p) => {
      p.classList.toggle("active", p.dataset.spage === step);
    });
  };
  document.querySelectorAll("#amStepNav .am-step-btn").forEach((b) => {
    b.onclick = () => switchStep(b.dataset.step);
  });
  document.querySelectorAll("#amTextSubTabs .studio-tab").forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll("#amTextSubTabs .studio-tab").forEach((x) => x.classList.remove("active"));
      b.classList.add("active");
      const t = b.dataset.itool;
      document.querySelectorAll('[data-spage="teks"] .am-ipanel').forEach((p) => {
        p.classList.toggle("active", p.dataset.ipanel === t);
      });
    };
  });
  const qGal = $("btnQuickGallery"); if (qGal) qGal.onclick = () => { const g = document.querySelector('.nav-btn[data-tab="gallery"]'); if (g) g.click(); };
  const qTxt = $("btnQuickText"); if (qTxt) qTxt.onclick = () => { $("btnAddTextLayer").click(); switchStep("teks"); };
  const qShp = $("btnQuickShape"); if (qShp) qShp.onclick = () => $("amAddSheet").classList.remove("hidden");
  const qExp = $("btnQuickExport"); if (qExp) qExp.onclick = () => $("amExportModal").classList.remove("hidden");
  const qImg = $("amQuickImg"); if (qImg) qImg.onchange = (e) => { const f = e.target.files; if (f && f[0]) { const dt = new DataTransfer(); dt.items.add(f[0]); $("amImgInput").files = dt.files; $("amImgInput").dispatchEvent(new Event("change")); switchStep("efek"); } };
  const qBgm = $("amQuickBgm"); if (qBgm) qBgm.onchange = (e) => { const f = e.target.files; if (f && f[0]) { const dt = new DataTransfer(); dt.items.add(f[0]); $("amBgmInput").files = dt.files; $("amBgmInput").dispatchEvent(new Event("change")); switchStep("timeline"); } };


  const floatDelBtn = $("btnAmFloatDel");
  if (floatDelBtn) {
    floatDelBtn.onclick = (e) => {
      e.stopPropagation();
      const delBtn = $("btnAmDel");
      if (delBtn) delBtn.click();
    };
  }


  const deselBtn = $("btnAmDeselect");
  if (deselBtn) {
    deselBtn.onclick = () => {
      selectedId = null;
      renderTimeline();
      syncInspector();
      drawFrame(playTime);
    };
  }

  // Init
  syncCanvasSize();
  renderTimeline();
  syncInspector();
  drawFrame(0);
})();
