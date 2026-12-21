(() => {
  // Cinema3D Engine v3 + 2D Cinematic Overlay Compositor
  // Supports story_*.json, optional real .hdr (RGBELoader) and .glb (GLTFLoader) from public/models/,
  // procedural city silhouettes, bridge railings, trees/rocks/lanterns, and stylized 2D cutout actors.

  function seeded(n) {
    const x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
    return x - Math.floor(x);
  }

  class Cinema3DEngine {
    constructor(outputCanvas) {
      this.out = outputCanvas;
      this.octx = outputCanvas.getContext("2d");
      this.glCanvas = document.createElement("canvas");
      this.renderer = null;
      this.scene = null;
      this.camera = null;
      this.story = null;
      this.actors = {};
      this.dust = null;
      this.dustBase = [];
      this.cars = [];
      this.cars = [];
      this.contextLost = false;
      this._ctxListenersAttached = false;
      this.shotStarts = [];
      this.totalDuration = 0;
      this.loadedAssets = { hdri: false, glbs: 0 };
      this.currentTime = 0;
    }

    isReady() {
      return typeof window.THREE !== "undefined";
    }

    disposeScene() {
      if (!this.scene) return;
      this.scene.traverse((obj) => {
        if (obj.geometry && typeof obj.geometry.dispose === "function") obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            for (const key of ["map", "emissiveMap", "normalMap", "roughnessMap", "metalnessMap"]) {
              if (m[key] && typeof m[key].dispose === "function") m[key].dispose();
            }
            if (typeof m.dispose === "function") m.dispose();
          }
        }
      });
      if (this.scene.background && typeof this.scene.background.dispose === "function") {
        this.scene.background.dispose();
      }
      if (this.scene.environment && typeof this.scene.environment.dispose === "function") {
        this.scene.environment.dispose();
      }
      this.scene = null;
    }

    async loadStory(storyObj, onAssetStatus = null) {
      if (!this.isReady()) {
        throw new Error("Three.js belum termuat. Pastikan koneksi internet aktif saat membuka halaman pertama kali.");
      }
      if (!storyObj || !Array.isArray(storyObj.shots) || storyObj.shots.length === 0) {
        throw new Error("Story JSON harus memiliki array 'shots' yang tidak kosong.");
      }
      this.disposeScene();
      this.story = storyObj;
      this.loadedAssets = { hdri: false, glbs: 0, errors: [] };
      const w = storyObj.width || 720;
      const h = storyObj.height || 1280;
      this.resize(w, h);
      this.buildScene();
      this.computeTimeline();
      const gen = (this._loadGen = (this._loadGen || 0) + 1);
      this.loadPromise = this.loadExternalAssets(onAssetStatus, gen);
      await this.loadPromise;
    }

    resize(w, h) {
      this.out.width = w;
      this.out.height = h;
      this.glCanvas.width = w;
      this.glCanvas.height = h;
      const THREE = window.THREE;
      if (!this.renderer) {
        this.renderer = new THREE.WebGLRenderer({
          canvas: this.glCanvas,
          antialias: true,
          preserveDrawingBuffer: true,
          alpha: false,
        });
        if (!this._ctxListenersAttached) {
          this._ctxListenersAttached = true;
          this.glCanvas.addEventListener("webglcontextlost", (ev) => {
            ev.preventDefault();
            this.contextLost = true;
            window.dispatchEvent(new CustomEvent("cinema3d-context-lost"));
          }, false);
          this.glCanvas.addEventListener("webglcontextrestored", () => {
            this.contextLost = false;
            try {
              if (this.story) {
                this.buildScene();
                this.renderAt(this.currentTime || 0);
              }
              window.dispatchEvent(new CustomEvent("cinema3d-context-recovered"));
            } catch (_) {}
          }, false);
        }
      }
      this.renderer.setSize(w, h, false);
      this.renderer.setPixelRatio(1);
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = this.story?.world?.exposure ?? 0.92;
      if ("outputColorSpace" in this.renderer) {
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      }
    }

    buildCar(p = {}) {
      const THREE = window.THREE;
      const g = new THREE.Group();
      const bodyColor = p.color ?? 0x0ea5e9;
      const accentColor = p.accent ?? 0x38bdf8;
      const scale = p.scale ?? 1.0;

      const paintMat = new THREE.MeshStandardMaterial({
        color: bodyColor,
        roughness: 0.24,
        metalness: 0.78,
      });
      const darkMat = new THREE.MeshStandardMaterial({
        color: 0x0b101b,
        roughness: 0.7,
        metalness: 0.25,
      });
      const glassMat = new THREE.MeshStandardMaterial({
        color: 0x101c2e,
        roughness: 0.08,
        metalness: 0.92,
      });
      const rimMat = new THREE.MeshStandardMaterial({
        color: 0xcbd5e1,
        roughness: 0.28,
        metalness: 0.85,
      });
      const headMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe });
      const tailMat = new THREE.MeshBasicMaterial({ color: 0xff2a4b });
      const neonMat = new THREE.MeshBasicMaterial({ color: accentColor });

      // Lower aero chassis
      const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.44, 4.35), paintMat);
      chassis.position.set(0, 0.48, 0);
      g.add(chassis);

      // Sloped front hood
      const hood = new THREE.Mesh(new THREE.BoxGeometry(1.78, 0.22, 1.55), paintMat);
      hood.position.set(0, 0.68, -1.15);
      hood.rotation.x = 0.14;
      g.add(hood);

      // Front splitter & rear diffuser
      const splitter = new THREE.Mesh(new THREE.BoxGeometry(1.98, 0.08, 0.45), darkMat);
      splitter.position.set(0, 0.24, -2.08);
      g.add(splitter);
      const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.92, 0.16, 0.35), darkMat);
      diffuser.position.set(0, 0.28, 2.1);
      g.add(diffuser);

      // Sculpted cabin canopy
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.48, 1.85), glassMat);
      cabin.position.set(0, 0.92, 0.15);
      g.add(cabin);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.12, 1.35), paintMat);
      roof.position.set(0, 1.18, 0.2);
      g.add(roof);

      // Rear sport spoiler / wing
      const wingBlade = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.07, 0.44), darkMat);
      wingBlade.position.set(0, 1.12, 1.88);
      wingBlade.rotation.x = -0.1;
      g.add(wingBlade);
      for (const sx of [-0.62, 0.62]) {
        const strut = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.46, 0.18), darkMat);
        strut.position.set(sx, 0.88, 1.84);
        g.add(strut);
      }

      // Subtle underglow neon strip
      const under = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.04, 3.3), neonMat);
      under.position.set(0, 0.2, 0);
      g.add(under);

      // Dual LED headlights
      for (const sx of [-0.64, 0.64]) {
        const hl = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.11, 0.08), headMat);
        hl.position.set(sx, 0.56, -2.18);
        g.add(hl);
      }
      // Full-width LED taillight bar
      const tail = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.1, 0.08), tailMat);
      tail.position.set(0, 0.6, 2.18);
      g.add(tail);

      if (p.lights !== false) {
        // Ringan untuk GPU HP: glow beam emissive transparan (tanpa beban PointLight ekstra)
        const beamMat = new THREE.MeshBasicMaterial({
          color: 0xe0f2fe,
          transparent: true,
          opacity: 0.22,
          depthWrite: false,
        });
        for (const sx of [-0.64, 0.64]) {
          const beam = new THREE.Mesh(new THREE.ConeGeometry(0.85, 4.2, 10, 1, true), beamMat);
          beam.rotation.x = Math.PI / 2;
          beam.position.set(sx, 0.42, -4.3);
          g.add(beam);
        }
        const tailGlowMat = new THREE.MeshBasicMaterial({
          color: 0xff2a4b,
          transparent: true,
          opacity: 0.34,
          depthWrite: false,
        });
        const tailGlow = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.55), tailGlowMat);
        tailGlow.position.set(0, 0.6, 2.25);
        g.add(tailGlow);
        if (p.realLights === true) {
          const headLight = new THREE.PointLight(0xe0f2fe, 8, 16, 1.6);
          headLight.position.set(0, 0.65, -3.2);
          g.add(headLight);
        }
      }

      // 4 wheels with metallic rims
      const wheels = [];
      const wheelGeom = new THREE.CylinderGeometry(0.36, 0.36, 0.28, 18);
      wheelGeom.rotateZ(Math.PI / 2);
      const rimGeom = new THREE.CylinderGeometry(0.22, 0.22, 0.3, 12);
      rimGeom.rotateZ(Math.PI / 2);
      for (const [wx, wz] of [[-0.96, -1.32], [0.96, -1.32], [-0.96, 1.32], [0.96, 1.32]]) {
        const wGroup = new THREE.Group();
        wGroup.position.set(wx, 0.36, wz);
        wGroup.add(new THREE.Mesh(wheelGeom, darkMat));
        wGroup.add(new THREE.Mesh(rimGeom, rimMat));
        g.add(wGroup);
        wheels.push(wGroup);
      }

      const [px, py, pz] = p.pos || [0, 0, -6];
      g.position.set(px, py, pz);
      g.scale.setScalar(scale);
      if (p.rotY) g.rotation.y = p.rotY;
      this.scene.add(g);
      this.cars.push({
        group: g,
        wheels,
        baseX: px,
        baseY: py,
        baseZ: pz,
        speed: p.speed ?? 12,
        zMin: p.zMin ?? -48,
        zMax: p.zMax ?? 16,
      });
    }

    computeTimeline() {
      this.shotStarts = [];
      let acc = 0;
      for (const s of this.story.shots || []) {
        this.shotStarts.push(acc);
        acc += Number(s.dur) || 3;
      }
      this.totalDuration = Math.max(0.1, acc);
    }

    makeSkyTexture(mode = "dusk") {
      const c = document.createElement("canvas");
      c.width = 512;
      c.height = 512;
      const ctx = c.getContext("2d");
      const g = ctx.createLinearGradient(0, 0, 0, 512);
      if (mode === "dusk") {
        g.addColorStop(0.0, "#090f20");
        g.addColorStop(0.32, "#152344");
        g.addColorStop(0.58, "#2b3761");
        g.addColorStop(0.76, "#5e4568");
        g.addColorStop(0.86, "#8c5b6e");
        g.addColorStop(1.0, "#121521");
      } else if (mode === "night") {
        g.addColorStop(0.0, "#03060e");
        g.addColorStop(0.55, "#0c162b");
        g.addColorStop(1.0, "#060912");
      } else {
        g.addColorStop(0.0, "#1e3a5f");
        g.addColorStop(0.6, "#60a5fa");
        g.addColorStop(1.0, "#cbd5e1");
      }
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 512, 512);

      // Subtle stars in upper sky for dusk/night
      if (mode === "dusk" || mode === "night") {
        const starCount = mode === "night" ? 90 : 42;
        for (let i = 0; i < starCount; i++) {
          const sx = seeded(i + 1) * 512;
          const sy = seeded(i + 101) * 240;
          const sr = 0.6 + seeded(i + 201) * 1.1;
          ctx.fillStyle = `rgba(226,238,255,${0.25 + seeded(i + 301) * 0.55})`;
          ctx.beginPath();
          ctx.arc(sx, sy, sr, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      const tex = new window.THREE.CanvasTexture(c);
      if ("colorSpace" in tex) tex.colorSpace = window.THREE.SRGBColorSpace;
      return tex;
    }

    makeBuildingWindowTexture(seedOffset) {
      const c = document.createElement("canvas");
      c.width = 128;
      c.height = 256;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#0e1320";
      ctx.fillRect(0, 0, 128, 256);

      const cols = 4 + Math.floor(seeded(seedOffset + 1) * 3);
      const rows = 8 + Math.floor(seeded(seedOffset + 2) * 6);
      const padX = 10;
      const padY = 12;
      const cellW = (128 - padX * 2) / cols;
      const cellH = (256 - padY * 2) / rows;

      for (let r = 0; r < rows; r++) {
        for (let col = 0; col < cols; col++) {
          const lit = seeded(seedOffset * 37 + r * 13 + col * 7);
          if (lit > 0.72) {
            ctx.fillStyle = lit > 0.88 ? "rgba(147,197,253,0.45)" : "rgba(255,214,145,0.34)";
            ctx.fillRect(
              padX + col * cellW + 3,
              padY + r * cellH + 3,
              Math.max(4, cellW - 8),
              Math.max(4, cellH - 8)
            );
          }
        }
      }
      const tex = new window.THREE.CanvasTexture(c);
      if ("colorSpace" in tex) tex.colorSpace = window.THREE.SRGBColorSpace;
      return tex;
    }

    buildCityHorizon(world) {
      const THREE = window.THREE;
      if (world.city === false) return;
      const cityGroup = new THREE.Group();
      const baseColor = world.sky === "night" ? 0x090d16 : 0x101624;

      // Two rows of distant silhouettes flanking the road & behind horizon
      const placements = [];
      for (let i = 0; i < 20; i++) {
        const side = i % 2 === 0 ? -1 : 1;
        const z = -10 - i * 3.8;
        const w = 3.6 + seeded(i + 10) * 4.4;
        const d = 3.6 + seeded(i + 20) * 4.2;
        const h = 6 + seeded(i + 30) * 18;
        const x = side * (11.5 + seeded(i + 40) * 10);
        placements.push([x, h / 2 - 0.1, z, w, h, d, i + 1]);
      }
      // Horizon skyline behind the road vanishing point
      for (let i = 0; i < 12; i++) {
        const x = -28 + i * 5.2 + (seeded(i + 60) - 0.5) * 2.2;
        const z = -52 - seeded(i + 70) * 18;
        const w = 4.2 + seeded(i + 80) * 4.8;
        const d = 5 + seeded(i + 90) * 4;
        const h = 10 + seeded(i + 100) * 22;
        placements.push([x, h / 2 - 0.1, z, w, h, d, i + 40]);
      }

      for (const [x, y, z, w, h, d, s] of placements) {
        const tex = this.makeBuildingWindowTexture(s);
        const mat = new THREE.MeshStandardMaterial({
          color: baseColor,
          map: tex,
          roughness: 0.92,
          metalness: 0.15,
          emissive: new THREE.Color(0x162238),
          emissiveMap: tex,
          emissiveIntensity: 0.55,
        });
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
        mesh.position.set(x, y, z);
        cityGroup.add(mesh);
      }
      this.scene.add(cityGroup);
    }

    buildRailing(px, py, pz, w, l) {
      const THREE = window.THREE;
      const railMat = new THREE.MeshStandardMaterial({ color: 0x242c3f, roughness: 0.55, metalness: 0.65 });
      const group = new THREE.Group();
      for (const side of [-1, 1]) {
        const rx = px + side * (w / 2 + 2.95);
        // Top and mid bars
        for (const barY of [0.62, 1.08]) {
          const bar = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, l), railMat);
          bar.position.set(rx, py + barY, pz);
          group.add(bar);
        }
        // Vertical posts
        for (let z = pz - l / 2 + 1; z <= pz + l / 2 - 1; z += 4) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.11, 1.16, 0.11), railMat);
          post.position.set(rx, py + 0.58, z);
          group.add(post);
        }
      }
      this.scene.add(group);
    }

    buildTree(p) {
      const THREE = window.THREE;
      const [px, py, pz] = p.pos || [0, 0, -10];
      const scale = Number(p.scale) || 1;
      const g = new THREE.Group();
      const trunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14, 0.22, 2.2, 8),
        new THREE.MeshStandardMaterial({ color: 0x2b211a, roughness: 0.95 })
      );
      trunk.position.y = 1.1;
      g.add(trunk);

      const foliageMat = new THREE.MeshStandardMaterial({
        color: p.color ?? 0x162926,
        roughness: 0.92,
      });
      const puffs = [
        [0, 2.8, 0, 1.15],
        [-0.55, 2.45, 0.2, 0.78],
        [0.55, 2.5, -0.2, 0.75],
        [0.1, 3.4, 0.15, 0.72],
      ];
      for (const [fx, fy, fz, fr] of puffs) {
        const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(fr, 1), foliageMat);
        crown.position.set(fx, fy, fz);
        g.add(crown);
      }
      g.position.set(px, py, pz);
      g.scale.setScalar(scale);
      this.scene.add(g);
    }

    buildRock(p) {
      const THREE = window.THREE;
      const [px, py, pz] = p.pos || [0, 0, -6];
      const scale = Number(p.scale) || 1;
      const rock = new THREE.Mesh(
        new THREE.DodecahedronGeometry(0.55, 0),
        new THREE.MeshStandardMaterial({ color: p.color ?? 0x3b4252, roughness: 0.92 })
      );
      rock.position.set(px, py + 0.25 * scale, pz);
      rock.scale.set(scale * 1.2, scale * 0.75, scale);
      rock.rotation.set(0.2, px, 0.1);
      this.scene.add(rock);
    }

    buildLantern(p) {
      const THREE = window.THREE;
      const [px, py, pz] = p.pos || [0, 0, -6];
      const g = new THREE.Group();
      const post = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 2.4, 0.14),
        new THREE.MeshStandardMaterial({ color: 0x1e2433, roughness: 0.65 })
      );
      post.position.y = 1.2;
      g.add(post);

      const c = p.color ?? 0xffcc6a;
      const lamp = new THREE.Mesh(
        new THREE.BoxGeometry(0.32, 0.42, 0.32),
        new THREE.MeshBasicMaterial({ color: c })
      );
      lamp.position.y = 2.55;
      g.add(lamp);

      const roof = new THREE.Mesh(
        new THREE.ConeGeometry(0.36, 0.26, 4),
        new THREE.MeshStandardMaterial({ color: 0x111520 })
      );
      roof.position.y = 2.86;
      roof.rotation.y = Math.PI / 4;
      g.add(roof);

      if (p.light !== false) {
        const pt = new THREE.PointLight(c, (p.intensity ?? 7) * 1.2, 16, 1.5);
        pt.position.y = 2.5;
        g.add(pt);
      }
      g.position.set(px, py, pz);
      this.scene.add(g);
    }

    buildScene() {
      const THREE = window.THREE;
      this.scene = new THREE.Scene();
      const world = this.story.world || {};
      this.scene.background = this.makeSkyTexture(world.sky || "dusk");
      this.scene.fog = new THREE.Fog(0x131b2e, world.fogNear ?? 22, world.fogFar ?? 115);

      this.camera = new THREE.PerspectiveCamera(45, this.out.width / this.out.height, 0.1, 240);

      // Ambient & cool dusk key light
      this.scene.add(new THREE.HemisphereLight(0x8ba8e8, 0x181c2b, 1.0));
      const key = new THREE.DirectionalLight(0xcbdfff, 0.85);
      key.position.set(-8, 12, 10);
      this.scene.add(key);

      // Base ground plane
      const baseFloor = new THREE.Mesh(
        new THREE.PlaneGeometry(200, 200),
        new THREE.MeshStandardMaterial({ color: 0x0c1018, roughness: 0.96 })
      );
      baseFloor.rotation.x = -Math.PI / 2;
      baseFloor.position.y = -0.03;
      this.scene.add(baseFloor);

      // Horizon city silhouettes
      this.buildCityHorizon(world);

      // Props
      this.dust = null;
      this.dustBase = [];
      for (const p of world.props || []) {
        if (p.type === "street") {
          const [px, py, pz] = p.pos || [0, 0, -22];
          const w = p.w || 9;
          const l = p.l || 80;
          const road = new THREE.Mesh(
            new THREE.PlaneGeometry(w, l),
            new THREE.MeshStandardMaterial({ color: p.color ?? 0x202020, roughness: 0.82, metalness: 0.12 })
          );
          road.rotation.x = -Math.PI / 2;
          road.position.set(px, py, pz);
          this.scene.add(road);

          const swMat = new THREE.MeshStandardMaterial({ color: p.sidewalkColor ?? 0x353535, roughness: 0.9 });
          for (const side of [-1, 1]) {
            const sw = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.18, l), swMat);
            sw.position.set(px + side * (w / 2 + 1.6), py + 0.09, pz);
            this.scene.add(sw);
          }

          const lineMat = new THREE.MeshBasicMaterial({ color: p.lineColor ?? 0x95a5a6 });
          for (let z = pz - l / 2 + 2; z < pz + l / 2; z += 5) {
            const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.18, 2.2), lineMat);
            dash.rotation.x = -Math.PI / 2;
            dash.position.set(px, py + 0.015, z);
            this.scene.add(dash);
          }

          if (p.railing) {
            this.buildRailing(px, py, pz, w, l);
          }
        } else if (p.type === "floor") {
          const [px, py, pz] = p.pos || [0, 0, 0];
          const w = p.w || 40;
          const l = p.l || 40;
          const floor = new THREE.Mesh(
            new THREE.PlaneGeometry(w, l),
            new THREE.MeshStandardMaterial({ color: p.color ?? 0x1c212c, roughness: 0.9 })
          );
          floor.rotation.x = -Math.PI / 2;
          floor.position.set(px, py, pz);
          this.scene.add(floor);
        } else if (p.type === "lamp") {
          const [px, py, pz] = p.pos || [0, 0, -6];
          const g = new THREE.Group();
          const pole = new THREE.Mesh(
            new THREE.CylinderGeometry(0.065, 0.1, 5.2, 8),
            new THREE.MeshStandardMaterial({ color: 0x1e2433, roughness: 0.55, metalness: 0.55 })
          );
          pole.position.set(0, 2.6, 0);
          g.add(pole);

          const armX = px < 0 ? 0.85 : -0.85;
          const arm = new THREE.Mesh(
            new THREE.BoxGeometry(1.6, 0.08, 0.08),
            new THREE.MeshStandardMaterial({ color: 0x1e2433 })
          );
          arm.position.set(armX * 0.5, 5.1, 0);
          g.add(arm);

          const bulbColor = p.color ?? 0xffcc6a;
          const bulb = new THREE.Mesh(
            new THREE.SphereGeometry(0.22, 12, 12),
            new THREE.MeshBasicMaterial({ color: bulbColor })
          );
          bulb.position.set(armX, 4.96, 0);
          g.add(bulb);

          if (p.light !== false) {
            const pt = new THREE.PointLight(bulbColor, (p.intensity ?? 10) * 1.4, 24, 1.4);
            pt.position.set(armX, 4.7, 0);
            g.add(pt);
          }
          g.position.set(px, py, pz);
          this.scene.add(g);
        } else if (p.type === "lantern") {
          this.buildLantern(p);
        } else if (p.type === "tree") {
          this.buildTree(p);
        } else if (p.type === "rock") {
          this.buildRock(p);
        } else if (p.type === "car") {
          this.buildCar(p);
        } else if (p.type === "particles") {
          const count = 130;
          const pos = new Float32Array(count * 3);
          this.dustBase = [];
          for (let i = 0; i < count; i++) {
            const x = (seeded(i * 3 + 1) - 0.5) * 20;
            const y = seeded(i * 3 + 2) * 5.8 + 0.4;
            const z = seeded(i * 3 + 3) * 26 - 14;
            pos[i * 3] = x;
            pos[i * 3 + 1] = y;
            pos[i * 3 + 2] = z;
            this.dustBase.push([x, y, z]);
          }
          const geom = new THREE.BufferGeometry();
          geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
          const mat = new THREE.PointsMaterial({
            color: 0xcbdfff,
            size: 0.085,
            transparent: true,
            opacity: 0.55,
          });
          this.dust = new THREE.Points(geom, mat);
          this.scene.add(this.dust);
        }
      }

      // Stylized 2D Cutout actors in 3D space
      this.actors = {};
      for (const [id, cfg] of Object.entries(this.story.actors || {})) {
        const canvas = document.createElement("canvas");
        canvas.width = 320;
        canvas.height = 640;
        const tex = new THREE.CanvasTexture(canvas);
        if ("colorSpace" in tex) tex.colorSpace = THREE.SRGBColorSpace;
        const h = cfg.height || 2.05;
        const w = h * 0.5;
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(w, h),
          new THREE.MeshBasicMaterial({ map: tex, transparent: true, alphaTest: 0.04, side: THREE.DoubleSide })
        );
        const [ax, ay, az] = cfg.pos || [0, 0, 0];
        mesh.position.set(ax, ay + h / 2, az);
        this.scene.add(mesh);

        const shadow = new THREE.Mesh(
          new THREE.CircleGeometry(w * 0.34, 18),
          new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.38 })
        );
        shadow.rotation.x = -Math.PI / 2;
        shadow.position.set(ax, ay + 0.012, az);
        this.scene.add(shadow);

        this.actors[id] = { id, cfg, canvas, ctx: canvas.getContext("2d"), tex, mesh, shadow, glbRoot: null, lastKey: "" };
        this.drawActorSprite(this.actors[id], cfg.face || "neutral", "idle", 0);
      }
    }

    async loadExternalAssets(onAssetStatus, gen = this._loadGen) {
      const stale = () => gen !== this._loadGen;
      const THREE = window.THREE;
      const world = this.story.world || {};

      // 1. Optional HDRI from public/models/
      if (world.hdri && window.THREE_RGBELoader) {
        try {
          const head = await fetch(world.hdri, { method: "HEAD" });
          if (stale()) return;
          if (!head.ok) {
            this.loadedAssets.errors.push(`HDRI tidak ditemukan: ${world.hdri}`);
            if (onAssetStatus) onAssetStatus(`HDRI hilang: ${world.hdri.split("/").pop()}`);
          } else {
            const loader = new window.THREE_RGBELoader();
            const envTex = await loader.loadAsync(world.hdri);
            if (stale()) return;
            envTex.mapping = THREE.EquirectangularReflectionMapping;
            const pmrem = new THREE.PMREMGenerator(this.renderer);
            const rt = pmrem.fromEquirectangular(envTex);
            this.scene.environment = rt.texture;
            if (world.hdriBg !== false) {
              this.scene.background = envTex;
            }
            pmrem.dispose();
            this.loadedAssets.hdri = true;
            if (onAssetStatus) onAssetStatus(`HDRI aktif: ${world.hdri.split("/").pop()}`);
          }
        } catch (err) {
          this.loadedAssets.errors.push(`HDRI gagal dimuat: ${err.message}`);
          if (onAssetStatus) onAssetStatus(`HDRI gagal: ${world.hdri.split("/").pop()}`);
        }
      }

      // 2. Optional .glb props (e.g. road/building pieces extracted from Downtown City MegaKit)
      if (window.THREE_GLTFLoader) {
        const gltfLoader = new window.THREE_GLTFLoader();
        for (const p of world.props || []) {
          if (p.type === "glb" && p.file) {
            try {
              const head = await fetch(p.file, { method: "HEAD" });
              if (stale()) return;
              if (!head.ok) {
                this.loadedAssets.errors.push(`GLB tidak ditemukan: ${p.file}`);
                if (onAssetStatus) onAssetStatus(`GLB hilang: ${p.file.split("/").pop()}`);
                continue;
              }
              const gltf = await gltfLoader.loadAsync(p.file);
              if (stale()) return;
              const root = gltf.scene;
              const [px, py, pz] = p.pos || [0, 0, 0];
              root.position.set(px, py, pz);
              if (Array.isArray(p.rot)) root.rotation.set(p.rot[0] || 0, p.rot[1] || 0, p.rot[2] || 0);
              if (typeof p.scale === "number") root.scale.setScalar(p.scale);
              else if (Array.isArray(p.scale)) root.scale.set(p.scale[0] || 1, p.scale[1] || 1, p.scale[2] || 1);
              this.scene.add(root);
              this.loadedAssets.glbs += 1;
              if (onAssetStatus) onAssetStatus(`GLB dimuat: ${p.file.split("/").pop()}`);
            } catch (err) {
              this.loadedAssets.errors.push(`GLB gagal dimuat: ${p.file}`);
              if (onAssetStatus) onAssetStatus(`GLB gagal: ${p.file.split("/").pop()}`);
            }
          }
        }

        // 3. Optional GLB actor override if actor.style === "glb" && actor.model is set
        for (const a of Object.values(this.actors)) {
          if (a.cfg.style === "glb" && a.cfg.model) {
            try {
              const head = await fetch(a.cfg.model, { method: "HEAD" });
              if (stale()) return;
              if (!head.ok) {
                this.loadedAssets.errors.push(`GLB aktor tidak ditemukan: ${a.cfg.model}`);
                if (onAssetStatus) onAssetStatus(`GLB aktor hilang: ${a.cfg.model.split("/").pop()}`);
                continue;
              }
              const gltf = await gltfLoader.loadAsync(a.cfg.model);
              if (stale()) return;
              const root = gltf.scene;
              const [ax, ay, az] = a.cfg.pos || [0, 0, 0];
              root.position.set(ax, ay, az);
              const s = Number(a.cfg.scale) || 1;
              root.scale.setScalar(s);
              this.scene.add(root);
              a.glbRoot = root;
              a.mesh.visible = false;
              this.loadedAssets.glbs += 1;
              if (onAssetStatus) onAssetStatus(`GLB aktor dimuat: ${a.cfg.model.split("/").pop()}`);
            } catch (err) {
              if (stale()) return;
              this.loadedAssets.errors.push(`GLB aktor gagal: ${a.cfg.model}`);
              if (onAssetStatus) onAssetStatus(`GLB aktor gagal: ${a.cfg.model.split("/").pop()}`);
            }
          }
        }
      }
    }

    drawActorSprite(actor, face, action, t) {
      const talkPhase = action === "talk" ? Math.floor(t * 7) % 2 : 0;
      const wavePhase = action === "wave" ? Math.sin(t * 8) : 0;
      const walkPhase = action === "walk" ? Math.sin(t * 9) : 0;
      const bob = Math.sin(t * 2.6) * 3.5;
      const bobKey = Math.round(bob * 2) / 2;
      const blink = Math.floor(t * 0.75) % 5 === 0 && (t * 0.75) % 1 > 0.92;
      const key = `${face}|${action}|${talkPhase}|${wavePhase.toFixed(1)}|${walkPhase.toFixed(1)}|${bobKey}|${blink ? 1 : 0}`;
      if (actor.lastKey === key) return;
      actor.lastKey = key;

      const ctx = actor.ctx;
      const cfg = actor.cfg;
      const id = (actor.id || "").toLowerCase();
      const hairStyle = cfg.hair || (id === "alya" ? "long" : id === "raka" ? "quiff" : "messy");
      const outfit = cfg.outfit || (id === "alya" ? "skirt" : id === "raka" ? "jacket" : "hoodie");
      const shirt = cfg.shirt || "#2c3548";
      const hairColor = cfg.cap || "#14161c";
      const skin = cfg.skin || "#efcab4";
      const eyeColor = cfg.eyeColor || "#182235";

      ctx.clearRect(0, 0, 320, 640);

      // Crisp visible rim outline derived from shirt luminance (dark outfits pop off night scenes)
      let lum = 0.5;
      const hx = String(shirt).replace("#", "");
      if (/^[0-9a-fA-F]{6}$/.test(hx)) {
        const r = parseInt(hx.slice(0, 2), 16) / 255;
        const g = parseInt(hx.slice(2, 4), 16) / 255;
        const b = parseInt(hx.slice(4, 6), 16) / 255;
        lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      const outline = cfg.outline || (lum < 0.28 ? "#6b85b3" : "#0b0e16");

      // Back long hair layer for Alya
      if (hairStyle === "long") {
        ctx.fillStyle = hairColor;
        ctx.beginPath();
        ctx.moveTo(92, 130 + bob);
        ctx.quadraticCurveTo(72, 235 + bob, 82, 310 + bob);
        ctx.quadraticCurveTo(160, 330 + bob, 238, 310 + bob);
        ctx.quadraticCurveTo(248, 235 + bob, 228, 130 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = outline;
        ctx.lineWidth = 4;
        ctx.stroke();
      }

      // Legs + sneakers
      const lX = 114 + walkPhase * 14;
      const rX = 172 - walkPhase * 14;
      if (outfit === "skirt") {
        // Bare lower legs + dark socks + shoes
        ctx.fillStyle = skin;
        ctx.strokeStyle = outline;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.roundRect(lX, 420, 32, 145, 14);
        ctx.roundRect(rX, 420, 32, 145, 14);
        ctx.fill();
        ctx.stroke();
        // Socks
        ctx.fillStyle = "#e8edf5";
        ctx.beginPath();
        ctx.roundRect(lX, 520, 32, 55, 8);
        ctx.roundRect(rX, 520, 32, 55, 8);
        ctx.fill();
        ctx.stroke();
      } else {
        // Dark slim pants
        ctx.fillStyle = "#1f2738";
        ctx.strokeStyle = outline;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.roundRect(lX, 415, 34, 165, 14);
        ctx.roundRect(rX, 415, 34, 165, 14);
        ctx.fill();
        ctx.stroke();
      }
      // Sneakers
      ctx.fillStyle = "#1f2937";
      ctx.strokeStyle = outline;
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.roundRect(lX - 6, 568, 46, 22, 10);
      ctx.roundRect(rX - 6, 568, 46, 22, 10);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#e8edf5";
      ctx.fillRect(lX - 2, 583, 38, 4);
      ctx.fillRect(rX - 2, 583, 38, 4);

      // Torso silhouette
      ctx.strokeStyle = outline;
      ctx.lineWidth = 4.5;
      if (outfit === "skirt") {
        // White shirt
        ctx.fillStyle = shirt;
        ctx.beginPath();
        ctx.moveTo(106, 245 + bob);
        ctx.lineTo(214, 245 + bob);
        ctx.lineTo(206, 382 + bob);
        ctx.lineTo(114, 382 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Collar + blue ribbon
        ctx.fillStyle = "#1e293b";
        ctx.beginPath();
        ctx.moveTo(140, 245 + bob);
        ctx.lineTo(180, 245 + bob);
        ctx.lineTo(160, 272 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = "#3b82f6";
        ctx.beginPath();
        ctx.moveTo(154, 266 + bob);
        ctx.lineTo(142, 294 + bob);
        ctx.lineTo(160, 286 + bob);
        ctx.lineTo(178, 294 + bob);
        ctx.lineTo(166, 266 + bob);
        ctx.closePath();
        ctx.fill();
        // Pleated dark skirt
        ctx.fillStyle = "#1e2538";
        ctx.beginPath();
        ctx.moveTo(110, 376 + bob);
        ctx.lineTo(210, 376 + bob);
        ctx.lineTo(234, 466 + bob);
        ctx.lineTo(86, 466 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Pleat lines
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.lineWidth = 2.5;
        for (let px = 128; px <= 192; px += 21) {
          ctx.beginPath();
          ctx.moveTo(px, 380 + bob);
          ctx.lineTo(px + (px - 160) * 0.28, 462 + bob);
          ctx.stroke();
        }
      } else if (outfit === "jacket") {
        // Open jacket + white inner tee
        ctx.fillStyle = "#f1f5f9";
        ctx.beginPath();
        ctx.roundRect(104, 246 + bob, 112, 182, 26);
        ctx.fill();
        ctx.stroke();
        // Left & right jacket panels
        ctx.fillStyle = shirt;
        ctx.beginPath();
        ctx.roundRect(88, 246 + bob, 50, 184, 18);
        ctx.roundRect(182, 246 + bob, 50, 184, 18);
        ctx.fill();
        ctx.stroke();
        // Headphones around neck
        ctx.strokeStyle = "#1e293b";
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.arc(160, 232 + bob, 32, 0.25, Math.PI - 0.25);
        ctx.stroke();
        ctx.fillStyle = "#38bdf8";
        ctx.beginPath();
        ctx.ellipse(130, 250 + bob, 9, 13, 0.2, 0, Math.PI * 2);
        ctx.ellipse(190, 250 + bob, 9, 13, -0.2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        // Dimas dark hoodie
        ctx.fillStyle = shirt;
        ctx.beginPath();
        ctx.moveTo(106, 242 + bob);
        ctx.quadraticCurveTo(160, 224 + bob, 214, 242 + bob);
        ctx.lineTo(226, 426 + bob);
        ctx.quadraticCurveTo(160, 440 + bob, 94, 426 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Hood collar rim
        ctx.strokeStyle = "rgba(147,197,253,0.28)";
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.moveTo(118, 242 + bob);
        ctx.quadraticCurveTo(160, 266 + bob, 202, 242 + bob);
        ctx.stroke();
        // Hoodie drawstrings
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(146, 258 + bob); ctx.lineTo(144, 304 + bob);
        ctx.moveTo(174, 258 + bob); ctx.lineTo(176, 298 + bob);
        ctx.stroke();
        // Kangaroo pocket
        ctx.strokeStyle = "rgba(255,255,255,0.16)";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(122, 352 + bob, 76, 44, 10);
        ctx.stroke();
      }

      // Arms (tapered sleeves + hands)
      const armColor = outfit === "jacket" ? shirt : shirt;
      ctx.fillStyle = armColor;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 4;
      // Left arm
      ctx.save();
      ctx.translate(92, 260 + bob);
      ctx.rotate(walkPhase * 0.16 + 0.08);
      ctx.beginPath();
      ctx.roundRect(-14, 0, 28, 132, 13);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = skin;
      ctx.beginPath();
      ctx.arc(0, 134, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Right arm (supports wave)
      ctx.save();
      ctx.translate(228, 260 + bob);
      if (action === "wave") ctx.rotate(-2.25 + wavePhase * 0.34);
      else ctx.rotate(-walkPhase * 0.16 - 0.08);
      ctx.fillStyle = armColor;
      ctx.beginPath();
      ctx.roundRect(-14, 0, 28, 132, 13);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = skin;
      ctx.beginPath();
      ctx.arc(0, 134, 13, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Neck
      ctx.fillStyle = skin;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 3.5;
      ctx.fillRect(144, 214 + bob, 32, 34);
      ctx.strokeRect(144, 214 + bob, 32, 34);

      // Head with soft vertical shading
      const headGrad = ctx.createRadialGradient(148, 146 + bob, 14, 160, 164 + bob, 72);
      headGrad.addColorStop(0, skin);
      headGrad.addColorStop(1, "rgba(205,165,142,0.95)");
      ctx.fillStyle = headGrad;
      ctx.beginPath();
      ctx.ellipse(160, 160 + bob, 60, 63, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = outline;
      ctx.lineWidth = 4.5;
      ctx.stroke();

      // Hair front silhouette
      ctx.fillStyle = hairColor;
      ctx.strokeStyle = outline;
      ctx.lineWidth = 4;
      if (hairStyle === "long") {
        // Soft parted bangs + hairclip
        ctx.beginPath();
        ctx.arc(160, 142 + bob, 64, Math.PI * 0.92, Math.PI * 2.08);
        ctx.lineTo(222, 152 + bob);
        ctx.quadraticCurveTo(188, 126 + bob, 160, 148 + bob);
        ctx.quadraticCurveTo(132, 126 + bob, 98, 152 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Blue hairclip
        ctx.fillStyle = "#60a5fa";
        ctx.beginPath();
        ctx.roundRect(194, 118 + bob, 22, 8, 4);
        ctx.fill();
      } else if (hairStyle === "quiff") {
        // Raka quiff with fuller side hair and brow line
        ctx.beginPath();
        ctx.arc(160, 140 + bob, 64, Math.PI * 0.92, Math.PI * 2.08);
        ctx.lineTo(222, 150 + bob);
        ctx.quadraticCurveTo(192, 126 + bob, 162, 134 + bob);
        ctx.quadraticCurveTo(128, 126 + bob, 98, 150 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        // Styled quiff lift on top
        ctx.beginPath();
        ctx.moveTo(118, 118 + bob);
        ctx.quadraticCurveTo(155, 62 + bob, 206, 98 + bob);
        ctx.quadraticCurveTo(180, 120 + bob, 118, 118 + bob);
        ctx.fill();
      } else {
        // Dimas messy hair
        ctx.beginPath();
        ctx.arc(160, 142 + bob, 64, Math.PI * 0.95, Math.PI * 2.05);
        ctx.lineTo(214, 156 + bob);
        ctx.lineTo(192, 134 + bob);
        ctx.lineTo(174, 158 + bob);
        ctx.lineTo(154, 132 + bob);
        ctx.lineTo(136, 156 + bob);
        ctx.lineTo(116, 136 + bob);
        ctx.lineTo(98, 156 + bob);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Subtle rim glow along head crown
      ctx.strokeStyle = "rgba(147,197,253,0.3)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(160, 142 + bob, 61, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();

      // Subtle blush for Alya
      if (id === "alya") {
        ctx.fillStyle = "rgba(244,114,182,0.22)";
        ctx.beginPath();
        ctx.ellipse(122, 178 + bob, 11, 6, 0, 0, Math.PI * 2);
        ctx.ellipse(198, 178 + bob, 11, 6, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Eyes
      const eyeY = 166 + bob;
      if (blink) {
        ctx.strokeStyle = "#182235";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(126, eyeY); ctx.lineTo(146, eyeY);
        ctx.moveTo(174, eyeY); ctx.lineTo(194, eyeY);
        ctx.stroke();
      } else {
        const er = face === "shock" ? 9.5 : 8;
        ctx.fillStyle = eyeColor;
        ctx.beginPath();
        ctx.ellipse(136, eyeY, er * 0.85, er * 1.05, 0, 0, Math.PI * 2);
        ctx.ellipse(184, eyeY, er * 0.85, er * 1.05, 0, 0, Math.PI * 2);
        ctx.fill();
        // Crisp white eye highlights
        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(133, eyeY - 3, 2.8, 0, Math.PI * 2);
        ctx.arc(181, eyeY - 3, 2.8, 0, Math.PI * 2);
        ctx.fill();
      }

      // Eyebrows
      ctx.strokeStyle = hairColor;
      ctx.lineWidth = 4.5;
      ctx.lineCap = "round";
      ctx.beginPath();
      if (face === "angry") {
        ctx.moveTo(122, eyeY - 22); ctx.lineTo(148, eyeY - 13);
        ctx.moveTo(198, eyeY - 22); ctx.lineTo(172, eyeY - 13);
      } else if (face === "worried" || face === "sad") {
        ctx.moveTo(122, eyeY - 12); ctx.lineTo(148, eyeY - 21);
        ctx.moveTo(198, eyeY - 12); ctx.lineTo(172, eyeY - 21);
      } else if (face === "shock") {
        ctx.moveTo(122, eyeY - 26); ctx.lineTo(148, eyeY - 26);
        ctx.moveTo(172, eyeY - 26); ctx.lineTo(198, eyeY - 26);
      } else {
        ctx.moveTo(122, eyeY - 19); ctx.lineTo(148, eyeY - 19);
        ctx.moveTo(172, eyeY - 19); ctx.lineTo(198, eyeY - 19);
      }
      ctx.stroke();

      // Mouth
      ctx.strokeStyle = "#1e293b";
      ctx.fillStyle = "#1e293b";
      ctx.lineWidth = 4;
      const my = 198 + bob;
      ctx.beginPath();
      if (action === "talk" && talkPhase === 1) {
        ctx.ellipse(160, my + 2, 12, 8.5, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (face === "happy") {
        ctx.arc(160, my - 5, 16, 0.25, Math.PI - 0.25);
        ctx.stroke();
      } else if (face === "smirk") {
        ctx.moveTo(144, my + 2);
        ctx.quadraticCurveTo(164, my + 6, 178, my - 5);
        ctx.stroke();
      } else if (face === "sad" || face === "worried") {
        ctx.arc(160, my + 14, 15, Math.PI + 0.35, -0.35);
        ctx.stroke();
      } else if (face === "shock") {
        ctx.ellipse(160, my + 2, 9, 11, 0, 0, Math.PI * 2);
        ctx.stroke();
      } else if (face === "angry") {
        ctx.moveTo(144, my + 4); ctx.lineTo(176, my + 1);
        ctx.stroke();
      } else {
        ctx.moveTo(146, my + 2); ctx.lineTo(174, my + 2);
        ctx.stroke();
      }

      actor.tex.needsUpdate = true;
    }

    evaluateActorsAt(globalTime) {
      const stateMap = {};
      for (const [id, a] of Object.entries(this.actors)) {
        const [x, y, z] = a.cfg.pos || [0, 0, 0];
        stateMap[id] = { x, y, z, face: a.cfg.face || "neutral", action: "idle" };
      }

      const shots = this.story.shots || [];
      for (let i = 0; i < shots.length; i++) {
        const s = shots[i];
        const sStart = this.shotStarts[i];
        const sDur = Number(s.dur) || 3;
        if (globalTime < sStart) break;
        const localT = Math.min(sDur, globalTime - sStart);

        const isCurrentShot = globalTime < sStart + sDur || i === shots.length - 1;
        if (isCurrentShot) {
          for (const st of Object.values(stateMap)) st.action = "idle";
        }
        for (const act of s.actions || []) {
          const st = stateMap[act.who];
          if (!st) continue;
          const aAt = Number(act.at) || 0;
          const aDur = Number(act.dur) || sDur;
          if (localT < aAt) continue;
          const elapsed = localT - aAt;
          if (act.face) st.face = act.face;

          if (act.do === "walk" && Array.isArray(act.to)) {
            if (isCurrentShot) {
              const p = Math.min(1, elapsed / Math.max(0.1, aDur));
              const ease = p * p * (3 - 2 * p);
              st.x = st.x + (act.to[0] - st.x) * ease;
              st.z = st.z + (act.to[1] - st.z) * ease;
              st.action = p < 1 ? "walk" : (act.then || "idle");
            } else {
              // Past shot: advance strictly by progress achieved within that shot (no teleport!)
              const pDone = Math.min(1, Math.max(0, sDur - aAt) / Math.max(0.1, aDur));
              const easeDone = pDone * pDone * (3 - 2 * pDone);
              st.x = st.x + (act.to[0] - st.x) * easeDone;
              st.z = st.z + (act.to[1] - st.z) * easeDone;
              st.action = "idle";
            }
          } else if (isCurrentShot && (elapsed <= aDur || act.do === "idle")) {
            st.action = act.do || "idle";
          } else if (isCurrentShot) {
            st.action = "idle";
          }
        }
      }

      for (const [id, st] of Object.entries(stateMap)) {
        const a = this.actors[id];
        const h = a.cfg.height || 2.05;
        if (a.glbRoot) {
          a.glbRoot.position.set(st.x, st.y, st.z);
        } else {
          a.mesh.position.set(st.x, st.y + h / 2, st.z);
          this.drawActorSprite(a, st.face, st.action, globalTime);
        }
        a.shadow.position.set(st.x, st.y + 0.012, st.z);
      }
      return stateMap;
    }

    findShotAt(t) {
      const shots = this.story.shots || [];
      for (let i = shots.length - 1; i >= 0; i--) {
        if (t >= this.shotStarts[i]) {
          return { shot: shots[i], index: i, localT: t - this.shotStarts[i] };
        }
      }
      return { shot: shots[0], index: 0, localT: 0 };
    }

    renderAt(globalTime) {
      if (!this.story || !this.renderer) return;
      const t = Math.max(0, Math.min(this.totalDuration, globalTime));
      this.currentTime = t;
      const { shot, localT } = this.findShotAt(t);
      const sDur = Number(shot.dur) || 3;
      const p = Math.min(1, localT / Math.max(0.01, sDur));

      const actorStates = this.evaluateActorsAt(t);

      // Update camera
      const cam = shot.cam || {};
      const lens = Number(cam.lens) || 35;
      this.camera.fov = Math.max(20, Math.min(75, (2 * Math.atan(24 / (2 * lens)) * 180) / Math.PI * 1.45));
      this.camera.updateProjectionMatrix();

      let cx = 0, cy = 1.5, cz = 6.5, lx = 0, ly = 1.3, lz = 0;
      if (cam.on && actorStates[cam.on]) {
        const target = actorStates[cam.on];
        const d0 = Number(cam.dist) || 3.0;
        const d1 = Number(cam.distTo ?? d0);
        const dist = d0 + (d1 - d0) * p;
        const azRad = ((Number(cam.az) || 0) * Math.PI) / 180;
        lx = target.x;
        ly = target.y + (Number(cam.ty) || 1.45);
        lz = target.z;
        cx = lx + Math.sin(azRad) * dist;
        cz = lz + Math.cos(azRad) * dist;
        cy = Number(cam.height) || 1.55;
      } else {
        const p0 = cam.pos || [0, 1.5, 6.5];
        const l0 = cam.look || [0, 1.3, 0];
        const p1 = cam.to?.pos || p0;
        const l1 = cam.to?.look || l0;
        cx = p0[0] + (p1[0] - p0[0]) * p;
        cy = p0[1] + (p1[1] - p0[1]) * p;
        cz = p0[2] + (p1[2] - p0[2]) * p;
        lx = l0[0] + (l1[0] - l0[0]) * p;
        ly = l0[1] + (l1[1] - l0[1]) * p;
        lz = l0[2] + (l1[2] - l0[2]) * p;
      }

      if (cam.shake) {
        const amp = Number(cam.shake) * 0.08;
        cx += Math.sin(t * 37) * amp;
        cy += Math.cos(t * 43) * amp;
      }

      this.camera.position.set(cx, cy, cz);
      this.camera.lookAt(lx, ly, lz);

      // Billboard 2D cutout actors
      for (const a of Object.values(this.actors)) {
        if (!a.glbRoot) {
          a.mesh.lookAt(this.camera.position.x, a.mesh.position.y, this.camera.position.z);
        }
      }

      // Dust motion
      if (this.dust && this.dustBase.length) {
        const arr = this.dust.geometry.attributes.position.array;
        for (let i = 0; i < this.dustBase.length; i++) {
          arr[i * 3] = this.dustBase[i][0] + Math.sin(t * 0.5 + i) * 0.35;
          arr[i * 3 + 1] = this.dustBase[i][1] + Math.cos(t * 0.4 + i) * 0.25;
        }
        this.dust.geometry.attributes.position.needsUpdate = true;
      }

      // Procedural 3D sport cars motion
      if (this.cars && this.cars.length) {
        for (const car of this.cars) {
          const span = Math.max(1, car.zMax - car.zMin);
          let z = car.baseZ - car.speed * t;
          z = car.zMax - ((((car.zMax - z) % span) + span) % span);
          car.group.position.z = z;
          car.group.position.y = car.baseY + Math.sin(t * 14 + car.baseX) * 0.012;
          const wheelAngle = -(car.speed * t) / 0.36;
          for (const w of car.wheels) w.rotation.x = wheelAngle;
        }
      }

      if (this.contextLost) return;
      this.renderer.render(this.scene, this.camera);

      // Composite onto 2D canvas
      const ctx = this.octx;
      const W = this.out.width;
      const H = this.out.height;
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(this.glCanvas, 0, 0, W, H);

      // Color grade
      if (this.story.grade?.color) {
        ctx.save();
        ctx.globalCompositeOperation = this.story.grade.blend || "color";
        ctx.globalAlpha = Number(this.story.grade.opacity) || 0.3;
        ctx.fillStyle = this.story.grade.color;
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      }

      // Vignette
      const vig = Number(this.story.vignette) || 0;
      if (vig > 0) {
        const vg = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.28, W / 2, H / 2, Math.max(W, H) * 0.68);
        vg.addColorStop(0, "rgba(0,0,0,0)");
        vg.addColorStop(1, `rgba(0,0,0,${Math.min(0.85, vig)})`);
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, W, H);
      }

      // Note card overlay
      if (shot.noteCard && localT >= (Number(shot.noteCard.at) || 0)) {
        this.drawNoteCard(ctx, W, H, shot.noteCard, localT);
      }

      // Day badge
      if (shot.dayBadge) {
        ctx.save();
        ctx.font = `700 ${Math.round(W * 0.04)}px system-ui, sans-serif`;
        const padX = W * 0.045;
        const tw = ctx.measureText(shot.dayBadge).width;
        ctx.fillStyle = "rgba(12,18,34,0.86)";
        ctx.strokeStyle = this.story.caption_accent || "#3b82f6";
        ctx.lineWidth = 2.5;
        ctx.shadowColor = "rgba(0,0,0,0.45)";
        ctx.shadowBlur = 14;
        ctx.beginPath();
        ctx.roundRect(W * 0.06, H * 0.06, tw + padX * 1.4, H * 0.048, 12);
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.stroke();
        ctx.fillStyle = "#f8fafc";
        ctx.textBaseline = "middle";
        ctx.fillText(shot.dayBadge, W * 0.06 + padX * 0.7, H * 0.06 + H * 0.024);
        ctx.restore();
      }

      // Caption overlay (positioned cleanly in lower safe zone)
      if (shot.caption && localT >= (Number(shot.caption_delay) || 0)) {
        this.drawCaption(ctx, W, H, shot, localT - (Number(shot.caption_delay) || 0), sDur - (Number(shot.caption_delay) || 0));
      }

      // Notification popup
      if (shot.notif) {
        const nt = Number(shot.notif.at) || 0;
        const nd = Number(shot.notif.dur) || 3;
        if (localT >= nt && localT <= nt + nd) {
          this.drawNotif(ctx, W, H, shot.notif, localT - nt);
        }
      }

      // End card typewriter
      if (shot.endCard && localT >= (Number(shot.endCard.at) || 0)) {
        const ec = shot.endCard;
        const el = localT - (Number(ec.at) || 0);
        const typeDur = Number(ec.type) || 0.9;
        const chars = Math.ceil((ec.text || "").length * Math.min(1, el / typeDur));
        const shown = (ec.text || "").slice(0, chars);
        ctx.save();
        ctx.fillStyle = `rgba(5,8,16,${Math.min(0.9, el * 2)})`;
        ctx.fillRect(0, 0, W, H);
        ctx.font = `700 ${Math.round(W * 0.085)}px system-ui, sans-serif`;
        ctx.fillStyle = "#f1f5f9";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(shown, W / 2, H / 2);
        ctx.restore();
      }

      // Optional cinema letterbox bars
      const lb = Number(this.story.letterbox) || 0;
      if (lb > 0) {
        const barH = Math.round(H * Math.min(0.2, lb));
        ctx.fillStyle = "#000000";
        ctx.fillRect(0, 0, W, barH);
        ctx.fillRect(0, H - barH, W, barH);
      }

      // Optional custom watermark (@handle)
      const wm = (window.__cvWatermark || this.story?.watermark || "").trim();
      if (wm) {
        ctx.save();
        const fsize = Math.max(14, Math.round(W * 0.028));
        ctx.font = `600 ${fsize}px system-ui, sans-serif`;
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        ctx.fillStyle = "rgba(226, 232, 240, 0.72)";
        ctx.shadowColor = "rgba(0, 0, 0, 0.65)";
        ctx.shadowBlur = 8;
        ctx.fillText(wm, W - Math.round(W * 0.045), H - Math.round(H * 0.032));
        ctx.restore();
      }

      // Fade in / out
      const fi = Number(this.story.fade_in) || 0;
      const fo = Number(this.story.fade_out) || 0;
      let fadeAlpha = 0;
      if (fi > 0 && t < fi) fadeAlpha = 1 - t / fi;
      if (fo > 0 && t > this.totalDuration - fo) fadeAlpha = Math.max(fadeAlpha, (t - (this.totalDuration - fo)) / fo);
      if (fadeAlpha > 0) {
        ctx.fillStyle = `rgba(0,0,0,${Math.min(1, fadeAlpha)})`;
        ctx.fillRect(0, 0, W, H);
      }
    }

    drawCaption(ctx, W, H, shot, localT, availDur) {
      const words = shot.caption.trim().split(/\s+/);
      const per = Number(this.story.words_per_caption) || 4;
      const numChunks = Math.max(1, Math.ceil(words.length / per));
      const baseSize = Math.floor(words.length / numChunks);
      const remainder = words.length % numChunks;
      const chunks = [];
      let cursor = 0;
      for (let i = 0; i < numChunks; i++) {
        const size = baseSize + (i < remainder ? 1 : 0);
        chunks.push(words.slice(cursor, cursor + size).join(" "));
        cursor += size;
      }
      const cIdx = Math.min(chunks.length - 1, Math.floor((localT / Math.max(0.2, availDur)) * chunks.length));
      const text = chunks[cIdx] || "";
      const speakerCfg = shot.speaker ? this.story.actors?.[shot.speaker] : null;
      const accent = speakerCfg?.color || this.story.caption_accent || "#3b82f6";

      ctx.save();
      const fontSize = Math.round(W * 0.05);
      ctx.font = `700 ${fontSize}px system-ui, sans-serif`;
      const maxW = W * 0.84;
      const padX = W * 0.044;
      const padY = H * 0.015;
      const tw = Math.min(maxW, ctx.measureText(text).width);
      const bw = tw + padX * 2;
      const bh = fontSize * 1.42 + padY * 1.35;
      const bx = (W - bw) / 2;
      const by = H * 0.835;

      ctx.fillStyle = "rgba(8,12,24,0.84)";
      ctx.strokeStyle = accent;
      ctx.lineWidth = 3;
      ctx.shadowColor = "rgba(0,0,0,0.5)";
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 14);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.stroke();

      if (speakerCfg?.label) {
        const sFont = Math.round(W * 0.031);
        ctx.font = `700 ${sFont}px system-ui, sans-serif`;
        const lw = ctx.measureText(speakerCfg.label).width;
        const px = bx + 4;
        const py = by - sFont - 16;
        ctx.fillStyle = "rgba(8,12,24,0.92)";
        ctx.strokeStyle = accent;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.roundRect(px, py, lw + 20, sFont + 10, 8);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = accent;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(speakerCfg.label, px + 10, py + (sFont + 10) / 2);
      }

      ctx.font = `700 ${fontSize}px system-ui, sans-serif`;
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, W / 2, by + bh / 2, maxW);
      ctx.restore();
    }

    drawNoteCard(ctx, W, H, nc, localT) {
      const el = localT - (Number(nc.at) || 0);
      ctx.save();
      ctx.fillStyle = `rgba(4,7,15,${Math.min(nc.dim ?? 0.62, el * 2)})`;
      ctx.fillRect(0, 0, W, H);

      const cw = W * 0.78;
      const ch = H * 0.35;
      ctx.translate(W / 2, H * 0.45);
      ctx.rotate(((nc.tilt ?? -2) * Math.PI) / 180);

      ctx.shadowColor = "rgba(0,0,0,0.55)";
      ctx.shadowBlur = 32;
      ctx.shadowOffsetY = 14;
      ctx.fillStyle = "#f8fafc";
      ctx.beginPath();
      ctx.roundRect(-cw / 2, -ch / 2, cw, ch, 18);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      // Subtle header divider
      ctx.fillStyle = "#0f172a";
      ctx.font = `800 ${Math.round(W * 0.05)}px system-ui, sans-serif`;
      ctx.textAlign = "left";
      ctx.fillText(nc.title || "Catatan", -cw / 2 + 30, -ch / 2 + 52);

      ctx.strokeStyle = "rgba(15,23,42,0.14)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(-cw / 2 + 30, -ch / 2 + 72);
      ctx.lineTo(cw / 2 - 30, -ch / 2 + 72);
      ctx.stroke();

      const items = nc.items || [];
      const delay = Number(nc.itemDelay) || 0.5;
      items.forEach((it, idx) => {
        if (el < idx * delay) return;
        const iy = -ch / 2 + 122 + idx * (ch * 0.165);
        const marked = it.markAt !== undefined ? localT >= it.markAt : true;
        ctx.font = `600 ${Math.round(W * 0.039)}px system-ui, sans-serif`;
        if (it.status === "hidden") {
          ctx.fillStyle = "#94a3b8";
          ctx.beginPath();
          ctx.roundRect(-cw / 2 + 30, iy - 17, cw * 0.48, 26, 6);
          ctx.fill();
          return;
        }
        const label = it.status === "checked" && marked ? `✓ ${it.text}` : `• ${it.text}`;
        ctx.fillStyle = it.status === "checked" && marked ? "#1d4ed8" : "#1e293b";
        ctx.fillText(label, -cw / 2 + 30, iy);
        if (it.status === "crossed" && marked) {
          const tw = ctx.measureText(label).width;
          ctx.strokeStyle = "#dc2626";
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.moveTo(-cw / 2 + 30, iy - 10);
          ctx.lineTo(-cw / 2 + 30 + tw, iy - 10);
          ctx.stroke();
        }
      });
      ctx.restore();
    }

    drawNotif(ctx, W, H, nf, elapsed) {
      const slide = Math.min(1, elapsed / 0.25);
      const ease = 1 - Math.pow(1 - slide, 3);
      const y = -130 + (130 + H * 0.07) * ease;
      const bw = W * 0.88;
      const bh = H * 0.105;
      const bx = (W - bw) / 2;

      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,0.5)";
      ctx.shadowBlur = 24;
      ctx.fillStyle = "rgba(15,23,42,0.94)";
      ctx.strokeStyle = "#3b82f6";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.roundRect(bx, y, bw, bh, 18);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.stroke();

      // Blue indicator dot
      ctx.fillStyle = "#3b82f6";
      ctx.beginPath();
      ctx.arc(bx + 26, y + 29, 6, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = "#93c5fd";
      ctx.font = `700 ${Math.round(W * 0.031)}px system-ui, sans-serif`;
      ctx.fillText(`${nf.app || "Pesan"} · ${nf.time || "sekarang"}`, bx + 40, y + 34);

      ctx.fillStyle = "#f8fafc";
      ctx.font = `800 ${Math.round(W * 0.04)}px system-ui, sans-serif`;
      ctx.fillText(nf.sender || "Pengirim", bx + 22, y + 68);

      ctx.fillStyle = "#cbd5e1";
      ctx.font = `500 ${Math.round(W * 0.034)}px system-ui, sans-serif`;
      ctx.fillText(nf.text || "", bx + 22, y + 100, bw - 44);
      ctx.restore();
    }
  }

  window.Cinema3DEngine = Cinema3DEngine;
})();
