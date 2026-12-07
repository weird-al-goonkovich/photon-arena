/**
 * Shared Quantum Constants, Pre-Rendered Offscreen Glow Sprite Cache,
 * Object Pooling, and 60 FPS Quantum Octagon Canvas Renderer.
 */
(function (global) {
  "use strict";

  const ARENA_RADIUS = 1080;
  const OCTAGON_APOTHEM = ARENA_RADIUS * Math.cos(Math.PI / 8); // ~997.79
  const BASE_DIST = 800;
  const BASE_RADIUS = 92;
  const PLAYER_RADIUS = 24;

  const QUANTUM_COLORS = [
    { id: "cyan",    name: "Cyan",          hex: "#00f2ff", rgb: "0, 242, 255" },
    { id: "magenta", name: "Magenta",       hex: "#ff2a85", rgb: "255, 42, 133" },
    { id: "lime",    name: "Electric Lime", hex: "#38ff4b", rgb: "56, 255, 75" },
    { id: "gold",    name: "Solar Gold",    hex: "#ffcc00", rgb: "255, 204, 0" },
    { id: "crimson", name: "Crimson",       hex: "#ff2442", rgb: "255, 36, 66" },
    { id: "violet",  name: "Violet",        hex: "#a855f7", rgb: "168, 85, 247" },
    { id: "cobalt",  name: "Cobalt",        hex: "#3b82f6", rgb: "59, 130, 246" },
    { id: "coral",   name: "Coral Orange",  hex: "#ff6b2b", rgb: "255, 107, 43" },
    { id: "white",   name: "Ice White",     hex: "#e8f6ff", rgb: "232, 246, 255" },
    { id: "mint",    name: "Mint",          hex: "#18f2b2", rgb: "24, 242, 178" },
    { id: "pink",    name: "Hot Pink",      hex: "#ff5ec4", rgb: "255, 94, 196" },
    { id: "indigo",  name: "Deep Indigo",   hex: "#6366f1", rgb: "99, 102, 241" }
  ];

  const COLOR_MAP = {};
  QUANTUM_COLORS.forEach((c) => {
    COLOR_MAP[c.id] = c;
  });

  const PHOTON_TIERS = {
    red:    { id: "red",    label: "1.8 eV", ev: 1.8, nm: 689, hex: "#ff2e44", rgb: "255, 46, 68",   r: 8.5 },
    amber:  { id: "amber",  label: "2.1 eV", ev: 2.1, nm: 590, hex: "#ffbe18", rgb: "255, 190, 24",  r: 9.5 },
    green:  { id: "green",  label: "2.3 eV", ev: 2.3, nm: 539, hex: "#28f06a", rgb: "40, 240, 106",  r: 10.5 },
    blue:   { id: "blue",   label: "2.7 eV", ev: 2.7, nm: 459, hex: "#2496ff", rgb: "36, 150, 255",  r: 11.5 },
    violet: { id: "violet", label: "3.4 eV", ev: 3.4, nm: 365, hex: "#c86bff", rgb: "200, 107, 255", r: 13.0 }
  };

  // Precompute 8 Octagon Vertices, 8 Wall Normals, and 4 symmetrically spaced Home Bases (0°, 90°, 180°, 270°)
  const OCTAGON_VERTICES = [];
  const OCTAGON_NORMALS = [];
  for (let k = 0; k < 8; k++) {
    const vAngle = k * (Math.PI / 4) + Math.PI / 8;
    OCTAGON_VERTICES.push({
      x: Math.cos(vAngle) * ARENA_RADIUS,
      y: Math.sin(vAngle) * ARENA_RADIUS
    });
    const nAngle = k * (Math.PI / 4);
    OCTAGON_NORMALS.push({
      nx: Math.cos(nAngle),
      ny: Math.sin(nAngle)
    });
  }

  const HOME_BASES = [];
  for (let k = 0; k < 4; k++) {
    const bAngle = k * (Math.PI / 2);
    HOME_BASES.push({
      slot: k,
      x: Math.cos(bAngle) * BASE_DIST,
      y: Math.sin(bAngle) * BASE_DIST,
      angle: bAngle,
      radius: BASE_RADIUS
    });
  }

  function clampToOctagon(x, y, margin = 24) {
    const limit = OCTAGON_APOTHEM - margin;
    let px = x;
    let py = y;
    for (let k = 0; k < 8; k++) {
      const n = OCTAGON_NORMALS[k];
      const dot = px * n.nx + py * n.ny;
      if (dot > limit) {
        const excess = dot - limit;
        px -= excess * n.nx;
        py -= excess * n.ny;
      }
    }
    return { x: px, y: py };
  }

  function getColorInfo(colorId) {
    return COLOR_MAP[colorId] || QUANTUM_COLORS[0];
  }

  function getBeamSpectrum(ev) {
    if (ev < 2.2) return { hex: "#ff2e44", rgb: "255, 46, 68",   name: "Red (689 nm)" };
    if (ev < 3.6) return { hex: "#ffbe18", rgb: "255, 190, 24",  name: "Amber (590 nm)" };
    if (ev < 5.6) return { hex: "#28f06a", rgb: "40, 240, 106",  name: "Green (530 nm)" };
    if (ev < 8.5) return { hex: "#2496ff", rgb: "36, 150, 255",  name: "Blue (459 nm)" };
    return { hex: "#d47aff", rgb: "212, 122, 255", name: "Violet/UV (365 nm)" };
  }

  function formatTimeMMSS(sec) {
    const s = Math.max(0, Math.ceil(sec));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  }

  // ==========================================================================
  // PRE-RENDERED OFFSCREEN GLOW SPRITES (Mobile GPU Optimization)
  // ==========================================================================
  const SpriteCache = {
    photons: {},
    orbs: {},
    built: false,

    build() {
      if (this.built) return;
      this.built = true;

      Object.values(PHOTON_TIERS).forEach((tier) => {
        const size = Math.ceil(tier.r * 5.2);
        const c = document.createElement("canvas");
        c.width = size;
        c.height = size;
        const gctx = c.getContext("2d");
        const cx = size / 2;
        const grad = gctx.createRadialGradient(cx, cx, 1, cx, cx, cx);
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(0.28, tier.hex);
        grad.addColorStop(0.62, `rgba(${tier.rgb}, 0.34)`);
        grad.addColorStop(1, `rgba(${tier.rgb}, 0)`);
        gctx.fillStyle = grad;
        gctx.beginPath();
        gctx.arc(cx, cx, cx, 0, Math.PI * 2);
        gctx.fill();
        this.photons[tier.id] = { canvas: c, half: cx };
      });

      QUANTUM_COLORS.forEach((col) => {
        const size = 116;
        const c = document.createElement("canvas");
        c.width = size;
        c.height = size;
        const gctx = c.getContext("2d");
        const cx = size / 2;
        const grad = gctx.createRadialGradient(cx, cx, 4, cx, cx, cx);
        grad.addColorStop(0, "#ffffff");
        grad.addColorStop(0.32, col.hex);
        grad.addColorStop(0.65, `rgba(${col.rgb}, 0.28)`);
        grad.addColorStop(1, `rgba(${col.rgb}, 0)`);
        gctx.fillStyle = grad;
        gctx.beginPath();
        gctx.arc(cx, cx, cx, 0, Math.PI * 2);
        gctx.fill();
        this.orbs[col.id] = { canvas: c, half: cx };
      });
    }
  };

  // ==========================================================================
  // OBJECT POOLING FOR PARTICLES & SHOCKWAVE RINGS (Zero GC Stutter)
  // ==========================================================================
  class EffectsPool {
    constructor(maxParticles = 120, maxRings = 20) {
      this.particles = Array.from({ length: maxParticles }, () => ({
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        r: 3,
        alpha: 1,
        decay: 1.8,
        hex: "#00f2ff"
      }));
      this.rings = Array.from({ length: maxRings }, () => ({
        active: false,
        x: 0,
        y: 0,
        r: 10,
        maxR: 120,
        alpha: 1,
        hex: "#00f2ff",
        lw: 2.5
      }));
    }

    spawnParticle(x, y, vx, vy, r, hex, decay = 1.8) {
      for (let i = 0; i < this.particles.length; i++) {
        const pt = this.particles[i];
        if (!pt.active) {
          pt.active = true;
          pt.x = x;
          pt.y = y;
          pt.vx = vx;
          pt.vy = vy;
          pt.r = r;
          pt.alpha = 1.0;
          pt.decay = decay;
          pt.hex = hex;
          return;
        }
      }
    }

    spawnBurst(x, y, count, speed, hex) {
      for (let i = 0; i < count; i++) {
        const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.35;
        const sp = speed * (0.45 + Math.random() * 0.75);
        this.spawnParticle(
          x,
          y,
          Math.cos(ang) * sp,
          Math.sin(ang) * sp,
          2.5 + Math.random() * 2.5,
          hex,
          1.6 + Math.random() * 0.8
        );
      }
    }

    spawnRing(x, y, startR, maxR, hex, lw = 2.5) {
      for (let i = 0; i < this.rings.length; i++) {
        const rg = this.rings[i];
        if (!rg.active) {
          rg.active = true;
          rg.x = x;
          rg.y = y;
          rg.r = startR;
          rg.maxR = maxR;
          rg.alpha = 0.95;
          rg.hex = hex;
          rg.lw = lw;
          return;
        }
      }
    }

    ingestSfxEvents(sfxList) {
      if (!Array.isArray(sfxList)) return;
      for (let i = 0; i < sfxList.length; i++) {
        const ev = sfxList[i];
        if (ev.type === "photon_pickup") {
          const tier = PHOTON_TIERS[ev.tierId] || PHOTON_TIERS.green;
          this.spawnBurst(ev.x, ev.y, 3, 95, tier.hex);
        } else if (ev.type === "base_bank") {
          this.spawnRing(ev.x, ev.y, 18, 92, "#4ef2ff", 2.2);
          this.spawnBurst(ev.x, ev.y, 5, 110, "#4ef2ff");
        } else if (ev.type === "beam_hit") {
          this.spawnBurst(ev.x, ev.y, 8, 180, "#ff4d6a");
          this.spawnRing(ev.x, ev.y, 10, 68, "#ff4d6a", 2.4);
        } else if (ev.type === "shield_deflect") {
          this.spawnRing(ev.x, ev.y, 24, 72, "#38f2ff", 3.0);
        } else if (ev.type === "player_eliminated") {
          this.spawnBurst(ev.x, ev.y, 12, 260, "#ffffff");
          this.spawnRing(ev.x, ev.y, 14, 150, "#ff2a85", 3.5);
        } else if (ev.type === "powerup_pickup") {
          this.spawnRing(ev.x, ev.y, 16, 95, "#ffee2e", 2.8);
          this.spawnBurst(ev.x, ev.y, 12, 160, "#ffee2e");
        } else if (ev.type === "excitation_burst") {
          this.spawnRing(ev.x, ev.y, 20, 245, "#c86bff", 3.5);
        } else if (ev.type === "ricochet_bounce") {
          this.spawnBurst(ev.x, ev.y, 9, 175, "#00ffd5");
          this.spawnRing(ev.x, ev.y, 8, 52, "#00ffd5", 2.4);
        } else if (ev.type === "storm_active") {
          this.spawnRing(ev.x, ev.y, 24, 225, "#ff3b5c", 4.0);
        } else if (ev.type === "storm_hit") {
          this.spawnBurst(ev.x, ev.y, 7, 150, "#ffaa2e");
          this.spawnRing(ev.x, ev.y, 10, 48, "#ff3b5c", 2.0);
        } else if (ev.type === "tornado_fire") {
          this.spawnBurst(ev.x, ev.y, 8, 130, "#c084fc");
          this.spawnRing(ev.x, ev.y, 10, 62, "#c084fc", 2.4);
        }
      }
    }

    updateAndDraw(ctx, dt, viewBounds) {
      for (let i = 0; i < this.particles.length; i++) {
        const pt = this.particles[i];
        if (!pt.active) continue;
        pt.x += pt.vx * dt;
        pt.y += pt.vy * dt;
        pt.vx *= 0.94;
        pt.vy *= 0.94;
        pt.alpha -= pt.decay * dt;
        if (pt.alpha <= 0.02) {
          pt.active = false;
          continue;
        }
        if (
          pt.x < viewBounds.minX ||
          pt.x > viewBounds.maxX ||
          pt.y < viewBounds.minY ||
          pt.y > viewBounds.maxY
        ) {
          continue;
        }
        ctx.globalAlpha = pt.alpha;
        ctx.fillStyle = pt.hex;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fill();
      }

      for (let i = 0; i < this.rings.length; i++) {
        const rg = this.rings[i];
        if (!rg.active) continue;
        rg.r += (rg.maxR - rg.r) * Math.min(1, dt * 7.5);
        rg.alpha -= dt * 1.9;
        if (rg.alpha <= 0.02) {
          rg.active = false;
          continue;
        }
        ctx.globalAlpha = rg.alpha;
        ctx.strokeStyle = rg.hex;
        ctx.lineWidth = rg.lw;
        ctx.beginPath();
        ctx.arc(rg.x, rg.y, rg.r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
  }

  // ==========================================================================
  // 60 FPS QUANTUM OCTAGON ARENA RENDERER
  // ==========================================================================
  class ArenaRenderer {
    constructor(canvas, mode = "overview") {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d", { alpha: false });
      this.mode = mode; // "overview" (Host Spectator) | "follow" (Mobile Player)
      this.width = 1280;
      this.height = 720;
      this.camX = 0;
      this.camY = 0;
      this.camScale = 1;
      this.time = 0;
      this.effects = new EffectsPool();
      this.interpPlayers = new Map();
      this.interpPhotons = new Map();
      this.floorCache = null;
      this.floorCacheHalfWorld = ARENA_RADIUS + 40;
      SpriteCache.build();
      this.buildFloorCache();
      this.resize();
    }

    buildFloorCache() {
      // Pre-render static dark octagon, coordinate grid, and luminous cyan border once
      const texSize = 1400;
      const c = document.createElement("canvas");
      c.width = texSize;
      c.height = texSize;
      const g = c.getContext("2d");
      const halfWorld = this.floorCacheHalfWorld;
      const scale = texSize / (halfWorld * 2);

      g.save();
      g.translate(texSize * 0.5, texSize * 0.5);
      g.scale(scale, scale);

      // Octagon fill + clip for static grid
      g.save();
      g.beginPath();
      OCTAGON_VERTICES.forEach((v, idx) => {
        if (idx === 0) g.moveTo(v.x, v.y);
        else g.lineTo(v.x, v.y);
      });
      g.closePath();
      g.fillStyle = "#070c1e";
      g.fill();
      g.clip();

      const step = 120;
      g.strokeStyle = "rgba(95, 175, 255, 0.075)";
      g.lineWidth = 1.6;
      g.beginPath();
      for (let x = -ARENA_RADIUS; x <= ARENA_RADIUS; x += step) {
        g.moveTo(x, -ARENA_RADIUS);
        g.lineTo(x, ARENA_RADIUS);
      }
      for (let y = -ARENA_RADIUS; y <= ARENA_RADIUS; y += step) {
        g.moveTo(-ARENA_RADIUS, y);
        g.lineTo(ARENA_RADIUS, y);
      }
      g.stroke();
      g.restore();

      // Luminous Quantum Octagon Outer Barrier
      g.beginPath();
      OCTAGON_VERTICES.forEach((v, idx) => {
        if (idx === 0) g.moveTo(v.x, v.y);
        else g.lineTo(v.x, v.y);
      });
      g.closePath();
      g.strokeStyle = "rgba(78, 242, 255, 0.26)";
      g.lineWidth = 14;
      g.stroke();
      g.strokeStyle = "#4ef2ff";
      g.lineWidth = 3.6;
      g.stroke();

      g.restore();
      this.floorCache = c;
    }

    screenToWorld(clientX, clientY) {
      const rect = this.canvas.getBoundingClientRect();
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      return {
        x: this.camX + (sx - this.width * 0.5) / this.camScale,
        y: this.camY + (sy - this.height * 0.5) / this.camScale
      };
    }

    getInterpolatedPlayer(playerId) {
      return this.interpPlayers.get(playerId) || null;
    }

    resize() {
      const rect = this.canvas.getBoundingClientRect();
      const maxDpr = window.innerWidth < 900 ? 1.5 : 2;
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
      this.width = Math.max(300, rect.width || window.innerWidth);
      this.height = Math.max(240, rect.height || window.innerHeight);
      this.canvas.width = Math.round(this.width * dpr);
      this.canvas.height = Math.round(this.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    ingestSnapshot(snapshot) {
      if (!snapshot) return;
      if (snapshot.sfx) {
        this.effects.ingestSfxEvents(snapshot.sfx);
      }

      const seenPlayers = new Set();
      (snapshot.players || []).forEach((p) => {
        seenPlayers.add(p.id);
        const existing = this.interpPlayers.get(p.id);
        if (!existing || Math.hypot(p.x - existing.rx, p.y - existing.ry) > 350) {
          this.interpPlayers.set(p.id, {
            ...p,
            rx: p.x,
            ry: p.y,
            pvx: p.vx || 0,
            pvy: p.vy || 0,
            trailTimer: 0
          });
        } else {
          Object.assign(existing, p);
        }
      });
      for (const pid of this.interpPlayers.keys()) {
        if (!seenPlayers.has(pid)) this.interpPlayers.delete(pid);
      }

      const seenPhotons = new Set();
      (snapshot.photons || []).forEach((arr) => {
        const [id, x, y, tierId, ev] = arr;
        seenPhotons.add(id);
        const ex = this.interpPhotons.get(id);
        if (!ex) {
          this.interpPhotons.set(id, { id, x, y, rx: x, ry: y, tierId, ev });
        } else {
          ex.x = x;
          ex.y = y;
        }
      });
      for (const phId of this.interpPhotons.keys()) {
        if (!seenPhotons.has(phId)) this.interpPhotons.delete(phId);
      }
    }

    render(dt, state, myPlayerId = null, localAimState = null, localInput = null) {
      this.time += dt;
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;

      ctx.fillStyle = "#04060e";
      ctx.fillRect(0, 0, w, h);

      const remoteSmooth = 1 - Math.exp(-20 * dt);
      const localReconcile = 1 - Math.exp(-10 * dt);
      let myPlayer = null;

      for (const p of this.interpPlayers.values()) {
        if (p.id === myPlayerId && p.alive) {
          myPlayer = p;
          // Client-side local movement prediction using exact server.js constants
          const hasSpeedBoost = p.buff && p.buff.id === "speed";
          const maxSpeed = hasSpeedBoost ? 475 : 328;
          const accel = hasSpeedBoost ? 14.5 : 9.2;

          let ix = localInput ? localInput.mx || 0 : 0;
          let iy = localInput ? localInput.my || 0 : 0;
          const mag = Math.hypot(ix, iy);
          if (mag > 1) {
            ix /= mag;
            iy /= mag;
          }

          if (typeof p.pvx !== "number") p.pvx = p.vx || 0;
          if (typeof p.pvy !== "number") p.pvy = p.vy || 0;

          const tvx = ix * maxSpeed;
          const tvy = iy * maxSpeed;
          const velBlend = 1 - Math.exp(-accel * dt);
          p.pvx += (tvx - p.pvx) * velBlend;
          p.pvy += (tvy - p.pvy) * velBlend;

          p.rx += p.pvx * dt;
          p.ry += p.pvy * dt;

          const cl = clampToOctagon(p.rx, p.ry, PLAYER_RADIUS + 4);
          p.rx = cl.x;
          p.ry = cl.y;

          // Smoothly reconcile predicted position toward authoritative server position
          const err = Math.hypot(p.x - p.rx, p.y - p.ry);
          if (err > 140) {
            p.rx = p.x;
            p.ry = p.y;
            p.pvx = p.vx || 0;
            p.pvy = p.vy || 0;
          } else {
            p.rx += (p.x - p.rx) * localReconcile;
            p.ry += (p.y - p.ry) * localReconcile;
          }
        } else {
          if (p.id === myPlayerId) myPlayer = p;
          // Light capped velocity lead (0.025s) + frame-rate-independent smoothing
          const leadX = Math.max(-18, Math.min(18, (p.vx || 0) * 0.025));
          const leadY = Math.max(-18, Math.min(18, (p.vy || 0) * 0.025));
          p.rx += (p.x + leadX - p.rx) * remoteSmooth;
          p.ry += (p.y + leadY - p.ry) * remoteSmooth;
          p.pvx = p.vx || 0;
          p.pvy = p.vy || 0;
        }

        const speedNow = Math.hypot(p.pvx || p.vx || 0, p.pvy || p.vy || 0);
        if (p.alive && speedNow > 45) {
          p.trailTimer = (p.trailTimer || 0) + dt;
          if (p.trailTimer >= 0.08) {
            p.trailTimer = 0;
            const col = getColorInfo(p.colorId);
            this.effects.spawnParticle(
              p.rx - Math.cos(p.angle) * 14 + (Math.random() - 0.5) * 10,
              p.ry - Math.sin(p.angle) * 14 + (Math.random() - 0.5) * 10,
              -(p.vx || 0) * 0.15,
              -(p.vy || 0) * 0.15,
              3.2,
              col.hex,
              2.6
            );
          }
        }
      }

      if (this.mode === "overview" || !myPlayer) {
        const fitDiameter = ARENA_RADIUS * 2.12;
        this.camScale = Math.min(w, h) / fitDiameter;
        this.camX = 0;
        this.camY = 0;
      } else {
        const targetZoom = Math.min(w, h) < 550 ? 0.68 : 0.82;
        const zoomSmooth = 1 - Math.exp(-8 * dt);
        const camSmooth = 1 - Math.exp(-14 * dt);
        this.camScale += (targetZoom - this.camScale) * zoomSmooth;
        this.camX += (myPlayer.rx - this.camX) * camSmooth;
        this.camY += (myPlayer.ry - this.camY) * camSmooth;
      }

      const halfWorldW = (w * 0.5) / this.camScale + 140;
      const halfWorldH = (h * 0.5) / this.camScale + 140;
      const viewBounds = {
        minX: this.camX - halfWorldW,
        maxX: this.camX + halfWorldW,
        minY: this.camY - halfWorldH,
        maxY: this.camY + halfWorldH
      };

      ctx.save();
      ctx.translate(w * 0.5, h * 0.5);
      ctx.scale(this.camScale, this.camScale);
      ctx.translate(-this.camX, -this.camY);

      this.drawOctagonArenaFloor(ctx, viewBounds);

      if (state && state.excitation) {
        this.drawExcitationRegion(ctx, state.excitation);
      }

      if (state && state.storm) {
        this.drawSuddenStorm(ctx, state.storm);
      }

      this.drawHomeBases(ctx, state);
      this.drawPhotons(ctx, dt, viewBounds);

      if (state && state.powerUps) {
        this.drawPowerUps(ctx, state.powerUps);
      }

      this.effects.updateAndDraw(ctx, dt, viewBounds);

      if (state && state.beams) {
        this.drawSinusoidalBeams(ctx, state.beams);
      }

      this.drawPlayers(ctx, state, myPlayerId, localAimState);

      ctx.restore();
    }

    drawOctagonArenaFloor(ctx) {
      // Single drawImage stamp of pre-rendered octagon floor, grid & glowing border
      if (this.floorCache) {
        const hw = this.floorCacheHalfWorld;
        ctx.drawImage(this.floorCache, -hw, -hw, hw * 2, hw * 2);
      }

      // Lightweight animated pulsing center field rings (no per-frame clip or grid loops)
      ctx.save();
      ctx.strokeStyle = "rgba(78, 242, 255, 0.065)";
      ctx.lineWidth = 1.6;
      [260, 560, 880].forEach((r, idx) => {
        const pulseR = r + Math.sin(this.time * 1.4 + idx) * 10;
        ctx.beginPath();
        ctx.arc(0, 0, pulseR, 0, Math.PI * 2);
        ctx.stroke();
      });
      ctx.restore();
    }

    drawExcitationRegion(ctx, exc) {
      ctx.save();
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 9);
      if (exc.phase === "telegraph") {
        ctx.strokeStyle = `rgba(210, 120, 255, ${0.45 + 0.45 * pulse})`;
        ctx.fillStyle = `rgba(168, 85, 247, ${0.07 + 0.06 * pulse})`;
        ctx.lineWidth = 3.5;
        ctx.setLineDash([14, 10]);
        ctx.beginPath();
        ctx.arc(exc.x, exc.y, exc.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);

        const sweepR = exc.radius * (1 - (exc.timer % 1));
        ctx.strokeStyle = "rgba(78, 242, 255, 0.55)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(exc.x, exc.y, sweepR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = "#f0d9ff";
        ctx.font = "800 22px Inter, -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`⚡ EXCITATION IN ${exc.timer.toFixed(1)}s`, exc.x, exc.y - 6);
        ctx.font = "600 15px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = "#7cefff";
        ctx.fillText("HIGH-ENERGY PHOTON SURGE", exc.x, exc.y + 18);
      } else {
        ctx.strokeStyle = "rgba(78, 242, 255, 0.7)";
        ctx.fillStyle = "rgba(168, 85, 247, 0.12)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(exc.x, exc.y, exc.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "rgba(235, 215, 255, 0.88)";
        ctx.font = "800 17px Inter, -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("⚡ EXCITATION REGION ACTIVE ⚡", exc.x, exc.y - exc.radius - 14);
      }
      ctx.restore();
    }

    drawSuddenStorm(ctx, storm) {
      ctx.save();
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 11);
      if (storm.phase === "telegraph") {
        // Phase 1: Pulsing crimson/amber warning perimeter, hazard chevrons & countdown timer
        ctx.fillStyle = `rgba(255, 42, 74, ${0.08 + 0.08 * pulse})`;
        ctx.strokeStyle = `rgba(255, 145, 40, ${0.65 + 0.35 * pulse})`;
        ctx.lineWidth = 4;
        ctx.setLineDash([16, 10]);
        ctx.beginPath();
        ctx.arc(storm.x, storm.y, storm.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.setLineDash([]);

        // Rotating hazard chevrons around perimeter
        ctx.strokeStyle = "#ff4d63";
        ctx.lineWidth = 3;
        for (let k = 0; k < 8; k++) {
          const a = (k * Math.PI) / 4 + this.time * 1.4;
          const cx = storm.x + Math.cos(a) * (storm.radius - 12);
          const cy = storm.y + Math.sin(a) * (storm.radius - 12);
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(a + Math.PI / 2);
          ctx.beginPath();
          ctx.moveTo(-8, 6);
          ctx.lineTo(0, -6);
          ctx.lineTo(8, 6);
          ctx.stroke();
          ctx.restore();
        }

        ctx.fillStyle = "#ffbe55";
        ctx.font = "800 22px Inter, -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`⛈️ QUANTUM STORM IN ${storm.timer.toFixed(1)}s`, storm.x, storm.y - 6);
        ctx.font = "700 14px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = "#ff6b81";
        ctx.fillText("EVACUATE ZONE • 4.5 eV/s IONIZING DAMAGE", storm.x, storm.y + 18);
      } else {
        // Phase 2: Dark turbulent energy clouds, swirling ionizing lightning arcs & perimeter sparks
        const cloudGrad = ctx.createRadialGradient(
          storm.x,
          storm.y,
          storm.radius * 0.1,
          storm.x,
          storm.y,
          storm.radius
        );
        cloudGrad.addColorStop(0, "rgba(38, 6, 22, 0.72)");
        cloudGrad.addColorStop(0.62, "rgba(130, 14, 42, 0.44)");
        cloudGrad.addColorStop(1, "rgba(255, 60, 80, 0.22)");
        ctx.fillStyle = cloudGrad;
        ctx.beginPath();
        ctx.arc(storm.x, storm.y, storm.radius, 0, Math.PI * 2);
        ctx.fill();

        // Turbulent swirling inner vortex rings
        ctx.strokeStyle = "rgba(255, 160, 60, 0.42)";
        ctx.lineWidth = 2.5;
        for (let ring = 0; ring < 3; ring++) {
          const r = storm.radius * (0.35 + ring * 0.26);
          const rot = this.time * (ring % 2 === 0 ? 2.4 : -1.9) + ring;
          ctx.beginPath();
          ctx.arc(storm.x, storm.y, r, rot, rot + Math.PI * 1.15);
          ctx.stroke();
        }

        // Crackling ionizing lightning arcs inside the storm
        ctx.strokeStyle = pulse > 0.45 ? "#ffe380" : "#ff5270";
        ctx.lineWidth = 2.2;
        for (let bolt = 0; bolt < 5; bolt++) {
          const baseAng = (bolt * Math.PI * 2) / 5 + Math.floor(this.time * 12) * 0.73;
          ctx.beginPath();
          let lx = storm.x;
          let ly = storm.y;
          ctx.moveTo(lx, ly);
          for (let seg = 1; seg <= 4; seg++) {
            const dist = (storm.radius * 0.92 * seg) / 4;
            const jitter = Math.sin(this.time * 28 + bolt * 3 + seg * 7) * 0.24;
            lx = storm.x + Math.cos(baseAng + jitter) * dist;
            ly = storm.y + Math.sin(baseAng + jitter) * dist;
            ctx.lineTo(lx, ly);
          }
          ctx.stroke();
        }

        // Outer electric perimeter & sparks
        ctx.strokeStyle = "#ff3b5c";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(storm.x, storm.y, storm.radius, 0, Math.PI * 2);
        ctx.stroke();

        ctx.fillStyle = "#ffe380";
        for (let sp = 0; sp < 10; sp++) {
          const sa = (sp * Math.PI * 2) / 10 + this.time * 3.1;
          const sx = storm.x + Math.cos(sa) * storm.radius;
          const sy = storm.y + Math.sin(sa) * storm.radius;
          ctx.beginPath();
          ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.fillStyle = "#ffd1d9";
        ctx.font = "800 17px Inter, -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(`⛈️ SUDDEN STORM ACTIVE (${storm.timer.toFixed(1)}s)`, storm.x, storm.y - storm.radius - 14);
      }
      ctx.restore();
    }

    drawHomeBases(ctx, state) {
      const targetWinEv = (state && state.targetWinEv) || 100;
      const slotOwners = {};
      for (const p of this.interpPlayers.values()) {
        slotOwners[p.slot] = p;
      }

      HOME_BASES.forEach((base) => {
        const owner = slotOwners[base.slot];
        const col = owner ? getColorInfo(owner.colorId) : { hex: "#334868", rgb: "51, 72, 104" };
        const banked = owner ? owner.bankedEv : 0;
        const progress = Math.min(1, banked / Math.max(1, targetWinEv));

        ctx.save();
        ctx.fillStyle = owner ? `rgba(${col.rgb}, 0.11)` : "rgba(25, 38, 68, 0.18)";
        ctx.strokeStyle = owner ? `rgba(${col.rgb}, 0.42)` : "rgba(110, 150, 200, 0.18)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(base.x, base.y, base.radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (owner && progress > 0) {
          ctx.strokeStyle = col.hex;
          ctx.lineWidth = 6;
          ctx.beginPath();
          ctx.arc(
            base.x,
            base.y,
            base.radius - 5,
            -Math.PI / 2,
            -Math.PI / 2 + progress * Math.PI * 2
          );
          ctx.stroke();
        }

        ctx.strokeStyle = col.hex;
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3 + this.time * 0.4;
          const hx = base.x + Math.cos(a) * 32;
          const hy = base.y + Math.sin(a) * 32;
          if (i === 0) ctx.moveTo(hx, hy);
          else ctx.lineTo(hx, hy);
        }
        ctx.closePath();
        ctx.stroke();

        ctx.textAlign = "center";
        if (owner) {
          ctx.fillStyle = "#ffffff";
          ctx.font = "700 14px Inter, -apple-system, sans-serif";
          ctx.fillText(`${owner.name} BASE`, base.x, base.y - 6);
          ctx.fillStyle = col.hex;
          ctx.font = "800 15px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillText(`${banked.toFixed(1)} / ${targetWinEv} eV`, base.x, base.y + 14);
        } else {
          ctx.fillStyle = "rgba(150, 180, 220, 0.42)";
          ctx.font = "600 12px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillText(`BASE ${base.slot + 1}`, base.x, base.y + 4);
        }
        ctx.restore();
      });
    }

    drawPhotons(ctx, dt, viewBounds) {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const phSmooth = 1 - Math.exp(-20 * dt);

      for (const ph of this.interpPhotons.values()) {
        ph.rx += (ph.x - ph.rx) * phSmooth;
        ph.ry += (ph.y - ph.ry) * phSmooth;

        if (
          ph.rx < viewBounds.minX ||
          ph.rx > viewBounds.maxX ||
          ph.ry < viewBounds.minY ||
          ph.ry > viewBounds.maxY
        ) {
          continue;
        }

        const sprite = SpriteCache.photons[ph.tierId] || SpriteCache.photons.red;
        ctx.drawImage(sprite.canvas, ph.rx - sprite.half, ph.ry - sprite.half);
      }
      ctx.restore();
    }

    drawPowerUps(ctx, powerUps) {
      powerUps.forEach((pu) => {
        ctx.save();
        const pulse = 1 + 0.08 * Math.sin(this.time * 5 + pu.id);
        const r = 24 * pulse;

        ctx.translate(pu.x, pu.y);
        ctx.fillStyle = "rgba(8, 16, 38, 0.88)";
        ctx.strokeStyle = pu.hex || "#ffee2e";
        ctx.lineWidth = 2.8;

        ctx.beginPath();
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3 + this.time * 1.1;
          const hx = Math.cos(a) * r;
          const hy = Math.sin(a) * r;
          if (i === 0) ctx.moveTo(hx, hy);
          else ctx.lineTo(hx, hy);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        ctx.font = "20px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(pu.icon, 0, 1);

        ctx.textBaseline = "alphabetic";
        ctx.font = "700 12px Inter, -apple-system, sans-serif";
        ctx.fillStyle = pu.hex || "#ffffff";
        ctx.fillText(pu.name, 0, -r - 8);
        ctx.restore();
      });
    }

    drawSinusoidalBeams(ctx, beams) {
      beams.forEach((bm) => {
        // Tornado Bullet spinning vortex suction aura
        if (bm.isTornado && bm.vortexRadius > 0) {
          ctx.save();
          ctx.translate(bm.x, bm.y);
          const vr = bm.vortexRadius;
          const vGrad = ctx.createRadialGradient(0, 0, 8, 0, 0, vr);
          vGrad.addColorStop(0, "rgba(192, 132, 252, 0.34)");
          vGrad.addColorStop(0.55, "rgba(168, 85, 247, 0.14)");
          vGrad.addColorStop(1, "rgba(168, 85, 247, 0)");
          ctx.fillStyle = vGrad;
          ctx.beginPath();
          ctx.arc(0, 0, vr, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = "rgba(216, 165, 255, 0.65)";
          ctx.lineWidth = 2.2;
          for (let arm = 0; arm < 3; arm++) {
            const startAng = (arm * Math.PI * 2) / 3 + this.time * 7.5;
            ctx.beginPath();
            for (let s = 0; s <= 14; s++) {
              const frac = s / 14;
              const a = startAng + frac * Math.PI * 1.4;
              const rad = 14 + frac * (vr - 14);
              const px = Math.cos(a) * rad;
              const py = Math.sin(a) * rad;
              if (s === 0) ctx.moveTo(px, py);
              else ctx.lineTo(px, py);
            }
            ctx.stroke();
          }
          ctx.restore();
        }

        ctx.save();
        const tailLen = Math.min(180, Math.hypot(bm.x - bm.startX, bm.y - bm.startY));
        const tx = bm.x - Math.cos(bm.angle) * tailLen;
        const ty = bm.y - Math.sin(bm.angle) * tailLen;

        ctx.translate(tx, ty);
        ctx.rotate(bm.angle);

        const freq = 0.12 + bm.ev * 0.022;
        const amp = Math.min(16, 5 + bm.ev * 0.65);

        ctx.strokeStyle = bm.hex;
        ctx.lineWidth = Math.min(9, 3 + bm.ev * 0.35);
        ctx.beginPath();
        const steps = 26;
        for (let i = 0; i <= steps; i++) {
          const lx = (tailLen * i) / steps;
          const ly = Math.sin(lx * freq - this.time * 36) * amp;
          if (i === 0) ctx.moveTo(lx, ly);
          else ctx.lineTo(lx, ly);
        }
        ctx.stroke();

        ctx.strokeStyle = bm.isRicochet ? "#d9fff8" : "#ffffff";
        ctx.lineWidth = bm.isRicochet ? 2.4 : 1.8;
        ctx.stroke();

        ctx.fillStyle = bm.isTornado ? "#e9d5ff" : "#ffffff";
        ctx.beginPath();
        ctx.arc(tailLen, 0, bm.r * 0.65, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      });
    }

    drawPlayers(ctx, state, myPlayerId, localAimState) {
      const baseCap = (state && state.carriedCapEv) || 20;

      for (const p of this.interpPlayers.values()) {
        const col = getColorInfo(p.colorId);

        if (!p.alive) {
          ctx.save();
          ctx.strokeStyle = `rgba(${col.rgb}, 0.4)`;
          ctx.setLineDash([5, 5]);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(p.rx, p.ry, PLAYER_RADIUS, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = "#ffd6e4";
          ctx.font = "700 13px Inter, -apple-system, sans-serif";
          ctx.textAlign = "center";
          ctx.fillText(`${p.name} (${p.respawnTimer.toFixed(1)}s)`, p.rx, p.ry + 4);
          ctx.restore();
          continue;
        }

        ctx.save();

        const isLocalAiming =
          p.id === myPlayerId && localAimState && localAimState.aiming && p.carriedEv >= 1.5;
        const showAim = isLocalAiming || (p.charging && p.chargeEv >= 1.5);

        if (showAim) {
          const aimAng = isLocalAiming ? localAimState.angle : p.aimAngle;
          const curCharge = Math.max(1.5, p.chargeEv || 1.5);
          const spec = getBeamSpectrum(curCharge);

          ctx.save();
          ctx.translate(p.rx, p.ry);
          ctx.rotate(aimAng);

          const sightLen = 460 + curCharge * 18;
          const grad = ctx.createLinearGradient(PLAYER_RADIUS, 0, sightLen, 0);
          grad.addColorStop(0, spec.hex);
          grad.addColorStop(1, "rgba(255, 255, 255, 0)");

          ctx.strokeStyle = grad;
          ctx.lineWidth = Math.min(7, 2 + curCharge * 0.25);
          ctx.setLineDash([10, 6]);
          ctx.beginPath();
          ctx.moveTo(PLAYER_RADIUS + 6, 0);
          ctx.lineTo(sightLen, 0);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.rotate(-aimAng);
          const labelX = Math.cos(aimAng) * 72;
          const labelY = Math.sin(aimAng) * 72;
          ctx.fillStyle = spec.hex;
          ctx.font = "800 13px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.textAlign = "center";
          ctx.fillText(`${curCharge.toFixed(1)} eV`, labelX, labelY - 8);
          ctx.restore();
        }

        const orbitCount = Math.min(10, Math.floor(p.carriedEv / 2.0));
        const orbitR = PLAYER_RADIUS + 13;
        for (let k = 0; k < orbitCount; k++) {
          const oa = (k * Math.PI * 2) / orbitCount + this.time * 3.2;
          const ox = p.rx + Math.cos(oa) * orbitR;
          const oy = p.ry + Math.sin(oa) * orbitR;
          ctx.fillStyle = col.hex;
          ctx.beginPath();
          ctx.arc(ox, oy, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }

        const orbSprite = SpriteCache.orbs[p.colorId] || SpriteCache.orbs.cyan;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.drawImage(orbSprite.canvas, p.rx - orbSprite.half, p.ry - orbSprite.half);
        ctx.restore();

        // Repel Field Power-Up: Rotating repulsive force-field ring (radius = 155)
        if (p.buff && p.buff.id === "repel") {
          ctx.save();
          const repelR = 155;
          const rGrad = ctx.createRadialGradient(p.rx, p.ry, PLAYER_RADIUS, p.rx, p.ry, repelR);
          rGrad.addColorStop(0, "rgba(56, 182, 255, 0.03)");
          rGrad.addColorStop(0.78, "rgba(56, 182, 255, 0.14)");
          rGrad.addColorStop(1, "rgba(56, 182, 255, 0.32)");
          ctx.fillStyle = rGrad;
          ctx.beginPath();
          ctx.arc(p.rx, p.ry, repelR, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = "#38b6ff";
          ctx.lineWidth = 2.6;
          ctx.setLineDash([14, 10]);
          ctx.lineDashOffset = -this.time * 95;
          ctx.beginPath();
          ctx.arc(p.rx, p.ry, repelR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }

        if (p.shieldEv > 0) {
          ctx.save();
          ctx.strokeStyle = "#38f2ff";
          ctx.fillStyle = "rgba(56, 242, 255, 0.14)";
          ctx.lineWidth = 2.6;
          const sr = PLAYER_RADIUS + 16;
          ctx.beginPath();
          for (let i = 0; i < 6; i++) {
            const a = (i * Math.PI) / 3 - this.time * 1.5;
            const hx = p.rx + Math.cos(a) * sr;
            const hy = p.ry + Math.sin(a) * sr;
            if (i === 0) ctx.moveTo(hx, hy);
            else ctx.lineTo(hx, hy);
          }
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }

        if (p.buff && p.buff.timer > 0) {
          const buffFrac = Math.min(1, p.buff.timer / Math.max(1, p.buff.max));
          ctx.strokeStyle = p.buff.hex || "#ffee2e";
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(
            p.rx,
            p.ry,
            PLAYER_RADIUS + 9,
            -Math.PI / 2,
            -Math.PI / 2 + buffFrac * Math.PI * 2
          );
          ctx.stroke();
        }

        if (p.invuln && Math.floor(this.time * 14) % 2 === 0) {
          ctx.globalAlpha = 0.58;
        }
        ctx.fillStyle = col.hex;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(p.rx, p.ry, PLAYER_RADIUS, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.globalAlpha = 1;

        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(p.rx - 5, p.ry - 5, 6, 0, Math.PI * 2);
        ctx.fill();

        const hpFrac = Math.max(0, Math.min(1, p.hpEv / Math.max(1, p.maxHpEv || 25)));
        ctx.strokeStyle = hpFrac > 0.45 ? "#28f06a" : hpFrac > 0.22 ? "#ffbe18" : "#ff2e44";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(
          p.rx,
          p.ry,
          PLAYER_RADIUS + 4.5,
          -Math.PI / 2,
          -Math.PI / 2 + hpFrac * Math.PI * 2
        );
        ctx.stroke();

        const effCap = baseCap + (p.buff && p.buff.id === "overcharge" ? 15 : 0);
        ctx.textAlign = "center";
        ctx.font = "700 13px Inter, -apple-system, sans-serif";
        ctx.fillStyle = "#ffffff";
        const nameLabel = p.buff ? `${p.buff.icon} ${p.name}` : p.name;
        ctx.fillText(nameLabel, p.rx, p.ry - PLAYER_RADIUS - 18);

        ctx.font = "700 11.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = col.hex;
        ctx.fillText(`${p.carriedEv.toFixed(1)}/${effCap} eV • ♥${p.hpEv.toFixed(0)}`, p.rx, p.ry - PLAYER_RADIUS - 5);

        ctx.restore();
      }
    }

    drawMiniRadar(radarCanvas, state, myPlayerId) {
      if (!radarCanvas || !state) return;
      const rctx = radarCanvas.getContext("2d");
      const rw = radarCanvas.width;
      const rh = radarCanvas.height;
      const cx = rw / 2;
      const cy = rh / 2;
      const scale = (Math.min(rw, rh) * 0.44) / ARENA_RADIUS;

      rctx.clearRect(0, 0, rw, rh);

      rctx.save();
      rctx.translate(cx, cy);
      rctx.fillStyle = "rgba(5, 11, 28, 0.85)";
      rctx.strokeStyle = "rgba(78, 242, 255, 0.45)";
      rctx.lineWidth = 1.5;
      rctx.beginPath();
      OCTAGON_VERTICES.forEach((v, i) => {
        const vx = v.x * scale;
        const vy = v.y * scale;
        if (i === 0) rctx.moveTo(vx, vy);
        else rctx.lineTo(vx, vy);
      });
      rctx.closePath();
      rctx.fill();
      rctx.stroke();

      if (state.excitation) {
        rctx.strokeStyle = "#c86bff";
        rctx.fillStyle = "rgba(200, 107, 255, 0.28)";
        rctx.lineWidth = 1.5;
        rctx.beginPath();
        rctx.arc(
          state.excitation.x * scale,
          state.excitation.y * scale,
          Math.max(5, state.excitation.radius * scale),
          0,
          Math.PI * 2
        );
        rctx.fill();
        rctx.stroke();
      }

      if (state.storm) {
        rctx.strokeStyle = state.storm.phase === "active" ? "#ff3b5c" : "#ffaa2e";
        rctx.fillStyle = state.storm.phase === "active" ? "rgba(255, 59, 92, 0.36)" : "rgba(255, 170, 46, 0.22)";
        rctx.lineWidth = 1.6;
        rctx.beginPath();
        rctx.arc(
          state.storm.x * scale,
          state.storm.y * scale,
          Math.max(5, state.storm.radius * scale),
          0,
          Math.PI * 2
        );
        rctx.fill();
        rctx.stroke();
      }

      (state.powerUps || []).forEach((pu) => {
        rctx.fillStyle = pu.hex || "#ffee2e";
        rctx.beginPath();
        rctx.arc(pu.x * scale, pu.y * scale, 2.8, 0, Math.PI * 2);
        rctx.fill();
      });

      let me = null;
      for (const p of this.interpPlayers.values()) {
        if (p.id === myPlayerId) me = p;
        if (!p.alive) continue;
        const col = getColorInfo(p.colorId);
        rctx.fillStyle = col.hex;
        rctx.beginPath();
        rctx.arc(p.rx * scale, p.ry * scale, p.id === myPlayerId ? 4.2 : 2.8, 0, Math.PI * 2);
        rctx.fill();
        if (p.id === myPlayerId) {
          rctx.strokeStyle = "#ffffff";
          rctx.lineWidth = 1.2;
          rctx.stroke();
        }
      }

      if (me) {
        const myBase = HOME_BASES[me.slot] || HOME_BASES[0];
        const col = getColorInfo(me.colorId);
        rctx.strokeStyle = col.hex;
        rctx.lineWidth = 1.8;
        rctx.strokeRect(myBase.x * scale - 4, myBase.y * scale - 4, 8, 8);
      }

      rctx.restore();
    }
  }

  global.QuantumShared = {
    ARENA_RADIUS,
    OCTAGON_APOTHEM,
    BASE_DIST,
    BASE_RADIUS,
    PLAYER_RADIUS,
    QUANTUM_COLORS,
    PHOTON_TIERS,
    OCTAGON_VERTICES,
    HOME_BASES,
    getColorInfo,
    getBeamSpectrum,
    formatTimeMMSS,
    ArenaRenderer
  };
})(window);
