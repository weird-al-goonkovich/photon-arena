"use strict";

const path = require("path");
const http = require("http");
const os = require("os");
const crypto = require("crypto");

let express, cors, Server;
try {
  express = require("express");
  cors = require("cors");
  ({ Server } = require("socket.io"));
} catch (_) {
  const fallback = require("./lib/fallback-runtime");
  express = fallback.createFallbackExpressApp;
  cors = () => (req, res, next) => (typeof next === "function" ? next() : undefined);
  Server = fallback.FallbackSocketIOServer;
}

const PORT = parseInt(process.env.PORT || "3000", 10);
const app = express();

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// Page routes
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/host", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "host.html"));
});

app.get("/play", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "play.html"));
});

// Detect LAN IPv4 for convenient local phone testing before cloud deploy
function getLanIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === "IPv4" && !net.internal) {
        return net.address;
      }
    }
  }
  return "127.0.0.1";
}

const rooms = new Map();

app.get("/health", (req, res) => {
  res.status(200).json({
    status: "ok",
    rooms: rooms.size,
    uptime: Math.round(process.uptime())
  });
});

app.get("/api/network-info", (req, res) => {
  res.json({
    lanIp: getLanIp(),
    port: PORT
  });
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] },
  transports: ["websocket", "polling"],
  perMessageDeflate: false,
  httpCompression: false,
  pingInterval: 10000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e5
});

// ============================================================================
// GAME CONSTANTS & PHYSICS PARAMETERS
// ============================================================================
const TICK_RATE = 60;
const DT = 1 / TICK_RATE;
const SNAPSHOT_INTERVAL = 3; // Broadcast compact volatile state at 20Hz (interpolated + predicted at 60/120fps on client)

const ARENA_RADIUS = 1080;
const OCTAGON_APOTHEM = ARENA_RADIUS * Math.cos(Math.PI / 8); // ~997.79
const BASE_DIST = 800;
const BASE_RADIUS = 92;
const PLAYER_RADIUS = 24;
const MAX_PLAYERS = 4;
const MAX_PHOTONS = 36;
const MAX_POWERUPS_ON_MAP = 2;

// 12 Exclusive Neon Quantum Colors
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

// 5 Band-Gap Photon Tiers (E = hc / lambda)
const PHOTON_TIERS = [
  { id: "red",    label: "AlGaAs Red",    ev: 1.8, nm: 689, hex: "#ff2e44", weight: 36, r: 8 },
  { id: "amber",  label: "AlGaInP Amber", ev: 2.1, nm: 590, hex: "#ffbe18", weight: 28, r: 9 },
  { id: "green",  label: "InGaN Green",   ev: 2.3, nm: 539, hex: "#28f06a", weight: 18, r: 10 },
  { id: "blue",   label: "InGaN Blue",    ev: 2.7, nm: 459, hex: "#2496ff", weight: 12, r: 11 },
  { id: "violet", label: "GaN Violet/UV", ev: 3.4, nm: 365, hex: "#c26bff", weight: 6,  r: 12.5 }
];

// 8 Quantum Power-Ups
const POWERUP_TYPES = [
  { id: "speed",      name: "Superconductor Boost", icon: "⚡", duration: 7.0,  hex: "#ffee2e", desc: "+45% Speed & Handling" },
  { id: "shield",     name: "Quantum Shield",       icon: "🛡️", duration: 8.0,  hex: "#38f2ff", desc: "15 eV Barrier Shield" },
  { id: "magnet",     name: "Magnetic Flux",        icon: "🧲", duration: 8.0,  hex: "#ff5ec4", desc: "3x Photon Vacuum Radius" },
  { id: "overcharge", name: "Doping Overcharge",    icon: "🔋", duration: 10.0, hex: "#a855f7", desc: "+15 eV Cap & 2x Beam Charge" },
  { id: "repair",     name: "Quantum Repair",       icon: "💚", duration: 2.0,  hex: "#28f06a", desc: "+10 eV HP & 2s Phase Shift" },
  { id: "ricochet",   name: "Ricochet Photons",     icon: "🔀", duration: 10.0, hex: "#00ffd5", desc: "Beams Bounce 3x Off Walls" },
  { id: "repel",      name: "Repel Field",          icon: "🌀", duration: 8.0,  hex: "#38b6ff", desc: "Pushes Rivals & Deflects Beams" },
  { id: "tornado",    name: "Tornado Bullet",       icon: "🌪️", duration: 10.0, hex: "#c084fc", desc: "Vortex Beam Pulls Enemies In" }
];

const STORM_RADIUS = 185;
const STORM_BASE_CLEARANCE = 65;
const STORM_HIT_SFX_INTERVAL = 0.45;
const BEAM_SPEED = 1680;
const TORNADO_BEAM_SPEED = 1120;
const STORM_DAMAGE_PER_SEC = 4.5;
const REPEL_RADIUS = 155;
const REPEL_PUSH_FORCE = 780;
const TORNADO_VORTEX_RADIUS = 195;
const TORNADO_SUCTION_SPEED = 560;

// Exact point-to-segment distance for swept (anti-tunneling) beam collision
function pointSegmentDistance(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  let t = lenSq > 0 ? ((px - ax) * abx + (py - ay) * aby) / lenSq : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

const BOT_NAMES = [
  "GaN-Laser",
  "InGaN-Core",
  "Si-Lattice",
  "AlGaAs-Orb",
  "Ge-Photon",
  "Exciton-7",
  "Dirac-Spin",
  "Planck-Bot"
];

// Precompute 8 octagon wall normals and 4 symmetrically spaced Home Bases (0°, 90°, 180°, 270°)
const OCTAGON_NORMALS = [];
for (let k = 0; k < 8; k++) {
  const angle = k * (Math.PI / 4);
  OCTAGON_NORMALS.push({
    nx: Math.cos(angle),
    ny: Math.sin(angle),
    angle
  });
}

const HOME_BASES = [];
for (let k = 0; k < 4; k++) {
  const angle = k * (Math.PI / 2);
  HOME_BASES.push({
    slot: k,
    x: Math.cos(angle) * BASE_DIST,
    y: Math.sin(angle) * BASE_DIST,
    angle,
    radius: BASE_RADIUS
  });
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================
function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 100; attempt++) {
    let code = "";
    for (let i = 0; i < 4; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    if (!rooms.has(code)) return code;
  }
  return "Q" + Math.floor(100 + Math.random() * 900);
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

function randomPointInOctagon(margin = 160) {
  for (let i = 0; i < 20; i++) {
    const r = Math.sqrt(Math.random()) * (OCTAGON_APOTHEM - margin);
    const theta = Math.random() * Math.PI * 2;
    const x = Math.cos(theta) * r;
    const y = Math.sin(theta) * r;
    const clamped = clampToOctagon(x, y, margin);
    return clamped;
  }
  return { x: 0, y: 0 };
}

function pickWeightedPhotonTier(highEnergyBias = false) {
  if (highEnergyBias) {
    // Excitation region spawns Green (2.3 eV), Blue (2.7 eV), and Violet/UV (3.4 eV)
    const roll = Math.random();
    if (roll < 0.42) return PHOTON_TIERS[2]; // Green 2.3 eV
    if (roll < 0.78) return PHOTON_TIERS[3]; // Blue 2.7 eV
    return PHOTON_TIERS[4];                  // Violet 3.4 eV
  }
  const total = PHOTON_TIERS.reduce((acc, t) => acc + t.weight, 0);
  let r = Math.random() * total;
  for (const tier of PHOTON_TIERS) {
    if (r < tier.weight) return tier;
    r -= tier.weight;
  }
  return PHOTON_TIERS[0];
}

function getTakenColorsMap(room) {
  const taken = {};
  for (const p of room.players.values()) {
    if (p.colorId) {
      taken[p.colorId] = {
        playerId: p.id,
        name: p.name,
        isBot: !!p.isBot
      };
    }
  }
  return taken;
}

function getFirstAvailableColorId(room, preferNotBot = true) {
  const usedByAll = new Set();
  const usedByHumans = new Set();
  for (const p of room.players.values()) {
    usedByAll.add(p.colorId);
    if (!p.isBot) usedByHumans.add(p.colorId);
  }
  for (const c of QUANTUM_COLORS) {
    if (!usedByAll.has(c.id)) return c.id;
  }
  if (preferNotBot) {
    for (const c of QUANTUM_COLORS) {
      if (!usedByHumans.has(c.id)) return c.id;
    }
  }
  return QUANTUM_COLORS[0].id;
}

function getFirstAvailableSlot(room) {
  const usedSlots = new Set();
  for (const p of room.players.values()) {
    usedSlots.add(p.slot);
  }
  for (let s = 0; s < MAX_PLAYERS; s++) {
    if (!usedSlots.has(s)) return s;
  }
  return -1;
}

// ============================================================================
// ROOM CREATION & MANAGEMENT
// ============================================================================
function createRoom(hostSocketId) {
  const code = generateRoomCode();
  const hostToken = crypto.randomBytes(12).toString("hex");
  const room = {
    code,
    hostToken,
    hostSocketId,
    createdAt: Date.now(),
    lastActivity: Date.now(),
    state: "lobby", // "lobby" | "countdown" | "playing" | "ended"
    countdownTimer: 0,
    lastCountdownInt: 0,
    settings: {
      matchDurationSec: 180, // 3:00 default
      unlimitedTimer: false,
      targetWinEv: 100,
      maxHpEv: 25,
      carriedCapEv: 20,
      powerUpsEnabled: true,
      fillWithBots: false
    },
    timeRemaining: 180,
    elapsedMatchTime: 0,
    lastTimerBeepSec: -1,
    players: new Map(), // playerId -> player object
    photons: [],
    nextPhotonId: 1,
    powerUps: [],
    nextPowerUpId: 1,
    powerUpSpawnTimer: 6.0,
    beams: [],
    nextBeamId: 1,
    excitation: null, // { id, x, y, radius, phase: "telegraph"|"active", timer }
    excitationTimer: 12.0,
    nextExcitationId: 1,
    storm: null, // { id, x, y, radius, phase: "telegraph"|"active", timer }
    stormTimer: 22.0,
    nextStormId: 1,
    tickCount: 0,
    winnerInfo: null,
    sfxQueue: [] // queued sound/visual events for current snapshot
  };
  rooms.set(code, room);
  return room;
}

function createPlayerObject(room, { id, sessionToken, socketId, name, colorId, slot, isBot = false }) {
  const base = HOME_BASES[slot] || HOME_BASES[0];
  return {
    id,
    sessionToken,
    socketId,
    slot,
    name: (name || `Quantum-${slot + 1}`).slice(0, 14),
    colorId,
    isBot,
    ready: isBot ? true : false,
    connected: true,
    // Physics & combat state
    x: base.x,
    y: base.y,
    vx: 0,
    vy: 0,
    angle: base.angle + Math.PI,
    hpEv: room.settings.maxHpEv,
    maxHpEv: room.settings.maxHpEv,
    carriedEv: 0,
    bankedEv: 0,
    alive: true,
    respawnTimer: 0,
    invulnTimer: 2.0,
    // Beam charging state
    charging: false,
    chargeEv: 0,
    aimAngle: base.angle + Math.PI,
    lastFireSeq: 0,
    lastCancelSeq: 0,
    // Active power-ups
    activeBuff: null, // { id, name, icon, timer, maxDuration, hex }
    shieldEv: 0,
    // Match statistics
    eliminations: 0,
    damageDealt: 0,
    powerUpsCollected: 0,
    bankingSoundCooldown: 0,
    stormHitSoundCooldown: 0,
    // Input vector
    input: {
      moveX: 0,
      moveY: 0,
      aiming: false,
      aimAngle: base.angle + Math.PI
    },
    // AI bot brain state
    botState: {
      decisionTimer: 0,
      targetX: 0,
      targetY: 0,
      fireCooldown: 1.5
    }
  };
}

function syncBotsInRoom(room) {
  if (room.state !== "lobby") return;
  if (room.settings.fillWithBots) {
    // Fill remaining slots up to MAX_PLAYERS with AI bots
    while (room.players.size < MAX_PLAYERS) {
      const slot = getFirstAvailableSlot(room);
      if (slot === -1) break;
      const botId = `bot_${slot}_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
      const colorId = getFirstAvailableColorId(room, false);
      const botName = BOT_NAMES[slot % BOT_NAMES.length];
      const bot = createPlayerObject(room, {
        id: botId,
        sessionToken: botId,
        socketId: null,
        name: botName,
        colorId,
        slot,
        isBot: true
      });
      room.players.set(botId, bot);
    }
  } else {
    // Remove AI bots
    for (const [pid, p] of room.players.entries()) {
      if (p.isBot) {
        room.players.delete(pid);
      }
    }
  }
}

function serializeLobbyState(room) {
  const playersList = Array.from(room.players.values())
    .sort((a, b) => a.slot - b.slot)
    .map((p) => {
      const colorObj = QUANTUM_COLORS.find((c) => c.id === p.colorId) || QUANTUM_COLORS[0];
      return {
        id: p.id,
        slot: p.slot,
        name: p.name,
        colorId: p.colorId,
        colorHex: colorObj.hex,
        colorName: colorObj.name,
        ready: p.ready,
        isBot: p.isBot,
        connected: p.connected
      };
    });

  const humanPlayers = playersList.filter((p) => !p.isBot);
  const readyHumans = humanPlayers.filter((p) => p.ready);

  return {
    roomCode: room.code,
    state: room.state,
    countdownTimer: Math.ceil(room.countdownTimer),
    settings: room.settings,
    players: playersList,
    takenColors: getTakenColorsMap(room),
    colorsCatalog: QUANTUM_COLORS,
    humanCount: humanPlayers.length,
    readyHumanCount: readyHumans.length,
    totalCount: playersList.length
  };
}

function broadcastLobbyState(room) {
  room.lastActivity = Date.now();
  io.to(room.code).emit("room:lobbyState", serializeLobbyState(room));
}

// ============================================================================
// MATCH INITIALIZATION & SPAWNING
// ============================================================================
function spawnSinglePhoton(room, customPos = null, forceTier = null) {
  const pos = customPos || randomPointInOctagon(130);
  const tier = forceTier || pickWeightedPhotonTier(false);
  const photon = {
    id: room.nextPhotonId++,
    x: pos.x,
    y: pos.y,
    vx: (Math.random() - 0.5) * 18,
    vy: (Math.random() - 0.5) * 18,
    tierId: tier.id,
    ev: tier.ev,
    nm: tier.nm,
    hex: tier.hex,
    r: tier.r
  };
  room.photons.push(photon);
  return photon;
}

function spawnSinglePowerUp(room, customType = null) {
  if (!room.settings.powerUpsEnabled) return null;
  if (room.powerUps.length >= MAX_POWERUPS_ON_MAP) return null;
  const pos = randomPointInOctagon(220);
  const pType = customType || POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)];
  const pu = {
    id: room.nextPowerUpId++,
    typeId: pType.id,
    name: pType.name,
    icon: pType.icon,
    hex: pType.hex,
    duration: pType.duration,
    desc: pType.desc,
    x: pos.x,
    y: pos.y,
    r: 22
  };
  room.powerUps.push(pu);
  room.sfxQueue.push({ type: "powerup_spawn", x: pu.x, y: pu.y, icon: pu.icon });
  return pu;
}

function triggerExcitationRegion(room) {
  const pos = randomPointInOctagon(320);
  room.excitation = {
    id: room.nextExcitationId++,
    x: pos.x,
    y: pos.y,
    radius: 235,
    phase: "telegraph",
    timer: 3.0
  };
  room.sfxQueue.push({
    type: "excitation_alert",
    x: pos.x,
    y: pos.y
  });
}

function pickSafeStormPosition(room) {
  const maxR = Math.max(80, OCTAGON_APOTHEM - STORM_RADIUS - 170);
  const minDistFromBase = STORM_RADIUS + BASE_RADIUS + STORM_BASE_CLEARANCE;
  const exc = room && room.excitation ? room.excitation : null;

  for (let attempt = 0; attempt < 40; attempt++) {
    const r = Math.sqrt(Math.random()) * maxR;
    const theta = Math.random() * Math.PI * 2;
    const x = Math.cos(theta) * r;
    const y = Math.sin(theta) * r;

    let safe = true;
    for (let k = 0; k < HOME_BASES.length; k++) {
      const base = HOME_BASES[k];
      if (Math.hypot(x - base.x, y - base.y) < minDistFromBase) {
        safe = false;
        break;
      }
    }
    if (safe && exc && attempt < 30) {
      if (Math.hypot(x - exc.x, y - exc.y) < STORM_RADIUS + exc.radius + 40) {
        safe = false;
      }
    }
    if (safe) {
      return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

function triggerSuddenStorm(room) {
  const pos = pickSafeStormPosition(room);
  room.storm = {
    id: room.nextStormId++,
    x: pos.x,
    y: pos.y,
    radius: STORM_RADIUS,
    phase: "telegraph",
    timer: 3.5
  };
  room.sfxQueue.push({
    type: "storm_alert",
    x: pos.x,
    y: pos.y
  });
}

function initMatchArena(room) {
  room.photons = [];
  room.powerUps = [];
  room.beams = [];
  room.excitation = null;
  room.excitationTimer = 11.0; // First excitation region 11s into match
  room.storm = null;
  room.stormTimer = 22.0 + Math.random() * 10.0; // Sudden Storm every 22-32s
  room.powerUpSpawnTimer = 5.0;
  room.timeRemaining = room.settings.unlimitedTimer ? 0 : room.settings.matchDurationSec;
  room.elapsedMatchTime = 0;
  room.lastTimerBeepSec = -1;
  room.winnerInfo = null;
  room.sfxQueue = [];

  // Reset all players to their assigned Home Base
  for (const p of room.players.values()) {
    const base = HOME_BASES[p.slot] || HOME_BASES[0];
    p.x = base.x;
    p.y = base.y;
    p.vx = 0;
    p.vy = 0;
    p.angle = base.angle + Math.PI;
    p.maxHpEv = room.settings.maxHpEv;
    p.hpEv = room.settings.maxHpEv;
    p.carriedEv = 0;
    p.bankedEv = 0;
    p.alive = true;
    p.respawnTimer = 0;
    p.invulnTimer = 2.0;
    p.charging = false;
    p.chargeEv = 0;
    p.activeBuff = null;
    p.shieldEv = 0;
    p.eliminations = 0;
    p.damageDealt = 0;
    p.powerUpsCollected = 0;
  }

  // Seed initial band-gap photons across the octagon
  for (let i = 0; i < 24; i++) {
    spawnSinglePhoton(room);
  }

  // Seed 2 initial Quantum Power-Ups if enabled
  if (room.settings.powerUpsEnabled) {
    spawnSinglePowerUp(room, POWERUP_TYPES[0]);
    spawnSinglePowerUp(room, POWERUP_TYPES[1]);
  }
}

// ============================================================================
// AI BOT CONTROLLER (60Hz)
// ============================================================================
function updateBotAI(room, bot, dt) {
  if (!bot.alive) {
    bot.input.moveX = 0;
    bot.input.moveY = 0;
    bot.input.aiming = false;
    return;
  }

  bot.botState.decisionTimer -= dt;
  bot.botState.fireCooldown -= dt;

  const base = HOME_BASES[bot.slot] || HOME_BASES[0];
  const effectiveCap = room.settings.carriedCapEv + (bot.activeBuff && bot.activeBuff.id === "overcharge" ? 15 : 0);

  // Decide movement objective
  if (bot.botState.decisionTimer <= 0) {
    bot.botState.decisionTimer = 0.25 + Math.random() * 0.25;

    // 1. If carrying >= 65% capacity or enough to win, head home to bank!
    if (
      bot.carriedEv >= effectiveCap * 0.65 ||
      (bot.carriedEv > 2 && bot.bankedEv + bot.carriedEv >= room.settings.targetWinEv)
    ) {
      bot.botState.targetX = base.x;
      bot.botState.targetY = base.y;
    } else if (room.excitation && room.excitation.phase === "active") {
      // 2. Rush active Excitation Region
      bot.botState.targetX = room.excitation.x + (Math.random() - 0.5) * 80;
      bot.botState.targetY = room.excitation.y + (Math.random() - 0.5) * 80;
    } else {
      // 3. Look for nearby power-up or highest-value photon
      let bestScore = -Infinity;
      let tx = 0;
      let ty = 0;

      for (const pu of room.powerUps) {
        const d = Math.hypot(pu.x - bot.x, pu.y - bot.y);
        const score = 450 - d;
        if (score > bestScore) {
          bestScore = score;
          tx = pu.x;
          ty = pu.y;
        }
      }

      for (const ph of room.photons) {
        const d = Math.hypot(ph.x - bot.x, ph.y - bot.y);
        const score = ph.ev * 110 - d;
        if (score > bestScore) {
          bestScore = score;
          tx = ph.x;
          ty = ph.y;
        }
      }

      bot.botState.targetX = tx;
      bot.botState.targetY = ty;
    }
  }

  const dx = bot.botState.targetX - bot.x;
  const dy = bot.botState.targetY - bot.y;
  const dist = Math.hypot(dx, dy);
  if (dist > 8) {
    bot.input.moveX = dx / dist;
    bot.input.moveY = dy / dist;
  } else {
    bot.input.moveX = 0;
    bot.input.moveY = 0;
  }

  // Opportunistic beam charging & firing at nearby enemies
  if (bot.carriedEv >= 4.0 && bot.botState.fireCooldown <= 0) {
    let nearestEnemy = null;
    let nearestDist = 520;
    for (const other of room.players.values()) {
      if (other.id === bot.id || !other.alive || other.invulnTimer > 0) continue;
      const ed = Math.hypot(other.x - bot.x, other.y - bot.y);
      if (ed < nearestDist) {
        nearestDist = ed;
        nearestEnemy = other;
      }
    }

    if (nearestEnemy) {
      const aimAng = Math.atan2(nearestEnemy.y - bot.y, nearestEnemy.x - bot.x);
      bot.input.aiming = true;
      bot.input.aimAngle = aimAng;
      if (bot.chargeEv >= Math.min(bot.carriedEv * 0.65, 7.5)) {
        // Release beam
        firePlayerBeam(room, bot, aimAng);
        bot.input.aiming = false;
        bot.botState.fireCooldown = 2.4 + Math.random() * 1.5;
      }
    } else {
      bot.input.aiming = false;
      bot.charging = false;
      bot.chargeEv = 0;
    }
  } else if (!bot.input.aiming) {
    bot.charging = false;
    bot.chargeEv = 0;
  }
}

// ============================================================================
// BEAM FIRING & COMBAT
// ============================================================================
function getBeamSpectralHex(ev) {
  if (ev < 2.2) return "#ff2e44"; // Red
  if (ev < 3.6) return "#ffbe18"; // Amber/Yellow
  if (ev < 5.6) return "#28f06a"; // Green
  if (ev < 8.5) return "#2496ff"; // Blue
  return "#d47aff";               // Violet / UV
}

function firePlayerBeam(room, player, angle) {
  if (!player.alive || player.carriedEv < 1.5) {
    player.charging = false;
    player.chargeEv = 0;
    return;
  }
  const firedEv = Math.min(player.carriedEv, Math.max(1.5, Number(player.chargeEv.toFixed(2))));
  player.carriedEv = Math.max(0, Number((player.carriedEv - firedEv).toFixed(2)));
  player.charging = false;
  player.chargeEv = 0;

  const isRicochet = !!(player.activeBuff && player.activeBuff.id === "ricochet");
  const isTornado = !!(player.activeBuff && player.activeBuff.id === "tornado");
  const beamSpeed = isTornado ? TORNADO_BEAM_SPEED : BEAM_SPEED;
  const beamMaxDist = isRicochet ? 1600 : isTornado ? 1150 : 940;

  const muzzleDist = PLAYER_RADIUS + 10;
  const beam = {
    id: room.nextBeamId++,
    ownerId: player.id,
    ownerColorId: player.colorId,
    x: player.x + Math.cos(angle) * muzzleDist,
    y: player.y + Math.sin(angle) * muzzleDist,
    startX: player.x + Math.cos(angle) * muzzleDist,
    startY: player.y + Math.sin(angle) * muzzleDist,
    vx: Math.cos(angle) * beamSpeed,
    vy: Math.sin(angle) * beamSpeed,
    angle,
    ev: firedEv,
    hex: isRicochet ? "#00ffd5" : isTornado ? "#c084fc" : getBeamSpectralHex(firedEv),
    radius: Math.min(22, 7 + firedEv * 0.85),
    traveled: 0,
    maxDist: beamMaxDist,
    isRicochet,
    bouncesLeft: isRicochet ? 3 : 0,
    isTornado,
    vortexRadius: isTornado ? TORNADO_VORTEX_RADIUS : 0
  };
  room.beams.push(beam);

  room.sfxQueue.push({
    type: isTornado ? "tornado_fire" : "beam_fire",
    playerId: player.id,
    x: Math.round(player.x),
    y: Math.round(player.y),
    ev: firedEv
  });
}

function burstEliminatedPlayerPhotons(room, victim) {
  let remaining = Math.max(3.6, victim.carriedEv);
  victim.carriedEv = 0;

  while (remaining > 0.1 && room.photons.length < MAX_PHOTONS + 10) {
    let tier = PHOTON_TIERS[0];
    if (remaining >= 3.4) tier = PHOTON_TIERS[4];
    else if (remaining >= 2.7) tier = PHOTON_TIERS[3];
    else if (remaining >= 2.3) tier = PHOTON_TIERS[2];
    else if (remaining >= 2.1) tier = PHOTON_TIERS[1];

    remaining -= tier.ev;
    const ang = Math.random() * Math.PI * 2;
    const dist = 16 + Math.random() * 55;
    const pos = clampToOctagon(
      victim.x + Math.cos(ang) * dist,
      victim.y + Math.sin(ang) * dist,
      40
    );
    const ph = spawnSinglePhoton(room, pos, tier);
    ph.vx = Math.cos(ang) * (80 + Math.random() * 90);
    ph.vy = Math.sin(ang) * (80 + Math.random() * 90);
  }
}

function finishMatch(room, reason, triggerPlayer = null) {
  if (room.state === "ended") return;
  room.state = "ended";

  const standings = Array.from(room.players.values())
    .map((p) => {
      const colorObj = QUANTUM_COLORS.find((c) => c.id === p.colorId) || QUANTUM_COLORS[0];
      return {
        id: p.id,
        slot: p.slot,
        name: p.name,
        colorId: p.colorId,
        colorHex: colorObj.hex,
        colorName: colorObj.name,
        isBot: p.isBot,
        bankedEv: Number(p.bankedEv.toFixed(1)),
        carriedEv: Number(p.carriedEv.toFixed(1)),
        eliminations: p.eliminations,
        damageDealt: Number(p.damageDealt.toFixed(1)),
        powerUpsCollected: p.powerUpsCollected
      };
    })
    .sort((a, b) => {
      if (b.bankedEv !== a.bankedEv) return b.bankedEv - a.bankedEv;
      if (b.carriedEv !== a.carriedEv) return b.carriedEv - a.carriedEv;
      if (b.eliminations !== a.eliminations) return b.eliminations - a.eliminations;
      return b.damageDealt - a.damageDealt;
    });

  const winner = triggerPlayer
    ? standings.find((s) => s.id === triggerPlayer.id) || standings[0]
    : standings[0] || null;

  room.winnerInfo = {
    reason, // "target_energy" | "timer_expired"
    targetWinEv: room.settings.targetWinEv,
    winner,
    standings
  };

  room.sfxQueue.push({
    type: "match_victory",
    winnerId: winner ? winner.id : null
  });

  if (room.sfxQueue.length > 0) {
    io.to(room.code).emit("arena:sfx", room.sfxQueue);
    room.sfxQueue = [];
  }

  io.to(room.code).emit("match:ended", room.winnerInfo);
}

function buildArenaSnapshot(room) {
  return {
    t: Date.now(),
    timeRemaining: Number(room.timeRemaining.toFixed(1)),
    unlimitedTimer: room.settings.unlimitedTimer,
    targetWinEv: room.settings.targetWinEv,
    carriedCapEv: room.settings.carriedCapEv,
    players: Array.from(room.players.values()).map((p) => ({
      id: p.id,
      slot: p.slot,
      name: p.name,
      colorId: p.colorId,
      isBot: p.isBot,
      x: Math.round(p.x),
      y: Math.round(p.y),
      vx: Math.round(p.vx),
      vy: Math.round(p.vy),
      angle: Number(p.angle.toFixed(2)),
      hpEv: Number(p.hpEv.toFixed(1)),
      maxHpEv: p.maxHpEv,
      carriedEv: Number(p.carriedEv.toFixed(1)),
      bankedEv: Number(p.bankedEv.toFixed(1)),
      alive: p.alive,
      respawnTimer: Number(p.respawnTimer.toFixed(1)),
      invuln: p.invulnTimer > 0,
      charging: p.charging,
      chargeEv: Number(p.chargeEv.toFixed(1)),
      aimAngle: Number(p.aimAngle.toFixed(2)),
      shieldEv: Number(p.shieldEv.toFixed(1)),
      buff: p.activeBuff
        ? {
            id: p.activeBuff.id,
            name: p.activeBuff.name,
            icon: p.activeBuff.icon,
            timer: Number(p.activeBuff.timer.toFixed(1)),
            max: p.activeBuff.maxDuration,
            hex: p.activeBuff.hex
          }
        : null,
      elims: p.eliminations
    })),
    photons: room.photons.map((ph) => [
      ph.id,
      Math.round(ph.x),
      Math.round(ph.y),
      ph.tierId,
      ph.ev
    ]),
    powerUps: room.powerUps.map((pu) => ({
      id: pu.id,
      typeId: pu.typeId,
      name: pu.name,
      icon: pu.icon,
      hex: pu.hex,
      x: Math.round(pu.x),
      y: Math.round(pu.y)
    })),
    beams: room.beams.map((bm) => ({
      id: bm.id,
      ownerId: bm.ownerId,
      x: Math.round(bm.x),
      y: Math.round(bm.y),
      startX: Math.round(bm.startX),
      startY: Math.round(bm.startY),
      angle: Number(bm.angle.toFixed(2)),
      ev: bm.ev,
      hex: bm.hex,
      r: Math.round(bm.radius),
      isRicochet: !!bm.isRicochet,
      bouncesLeft: bm.bouncesLeft || 0,
      isTornado: !!bm.isTornado,
      vortexRadius: bm.vortexRadius || 0
    })),
    excitation: room.excitation
      ? {
          id: room.excitation.id,
          x: Math.round(room.excitation.x),
          y: Math.round(room.excitation.y),
          radius: room.excitation.radius,
          phase: room.excitation.phase,
          timer: Number(room.excitation.timer.toFixed(1))
        }
      : null,
    storm: room.storm
      ? {
          id: room.storm.id,
          x: Math.round(room.storm.x),
          y: Math.round(room.storm.y),
          radius: room.storm.radius,
          phase: room.storm.phase,
          timer: Number(room.storm.timer.toFixed(1))
        }
      : null
  };
}

// ============================================================================
// 60Hz FIXED-TIMESTEP SIMULATION TICK
// ============================================================================
function updateRoomTick(room, dt) {
  if (room.state === "countdown") {
    room.countdownTimer -= dt;
    const ceilSec = Math.ceil(room.countdownTimer);
    if (ceilSec !== room.lastCountdownInt && ceilSec >= 1) {
      room.lastCountdownInt = ceilSec;
      io.to(room.code).emit("match:countdown", { count: ceilSec });
    }
    if (room.countdownTimer <= 0) {
      room.state = "playing";
      initMatchArena(room);
      io.to(room.code).emit("match:started", {
        settings: room.settings,
        bases: HOME_BASES
      });
    }
    return;
  }

  if (room.state !== "playing") return;

  room.tickCount++;
  room.elapsedMatchTime += dt;

  // 1. Match Timer & Final 15-Second Countdown Ticks
  if (!room.settings.unlimitedTimer) {
    room.timeRemaining = Math.max(0, room.timeRemaining - dt);
    const remCeil = Math.ceil(room.timeRemaining);
    if (remCeil <= 10 && remCeil >= 1 && remCeil !== room.lastTimerBeepSec) {
      room.lastTimerBeepSec = remCeil;
      room.sfxQueue.push({ type: "timer_tick", sec: remCeil });
    }
    if (room.timeRemaining <= 0) {
      finishMatch(room, "timer_expired", null);
      return;
    }
  }

  // 2. Periodic Photon Spawning
  if (room.photons.length < MAX_PHOTONS && Math.random() < 0.18) {
    spawnSinglePhoton(room);
  }

  // 3. Periodic Excitation Region Event (every 20-30s)
  if (!room.excitation) {
    room.excitationTimer -= dt;
    if (room.excitationTimer <= 0) {
      triggerExcitationRegion(room);
      room.excitationTimer = 20 + Math.random() * 10;
    }
  } else {
    room.excitation.timer -= dt;
    if (room.excitation.phase === "telegraph" && room.excitation.timer <= 0) {
      room.excitation.phase = "active";
      room.excitation.timer = 8.0;
      room.sfxQueue.push({
        type: "excitation_burst",
        x: room.excitation.x,
        y: room.excitation.y
      });
      // Burst 10 high-energy Green, Blue, and Violet photons inside the region (capped at MAX_PHOTONS + 10)
      for (let i = 0; i < 10 && room.photons.length < MAX_PHOTONS + 10; i++) {
        const ang = Math.random() * Math.PI * 2;
        const r = Math.sqrt(Math.random()) * (room.excitation.radius * 0.85);
        const pos = clampToOctagon(
          room.excitation.x + Math.cos(ang) * r,
          room.excitation.y + Math.sin(ang) * r,
          50
        );
        const tier = pickWeightedPhotonTier(true);
        const ph = spawnSinglePhoton(room, pos, tier);
        ph.vx = Math.cos(ang) * 45;
        ph.vy = Math.sin(ang) * 45;
      }
    } else if (room.excitation.phase === "active" && room.excitation.timer <= 0) {
      room.excitation = null;
    }
  }

  // 3b. Periodic Sudden Quantum Storm Event (every 22-32s, guaranteed clear of all 8 Home Bases)
  if (!room.storm) {
    room.stormTimer -= dt;
    if (room.stormTimer <= 0) {
      triggerSuddenStorm(room);
      room.stormTimer = 22 + Math.random() * 10;
    }
  } else {
    room.storm.timer -= dt;
    if (room.storm.phase === "telegraph" && room.storm.timer <= 0) {
      room.storm.phase = "active";
      room.storm.timer = 9.0;
      room.sfxQueue.push({
        type: "storm_active",
        x: room.storm.x,
        y: room.storm.y
      });
    } else if (room.storm.phase === "active" && room.storm.timer <= 0) {
      room.storm = null;
    }
  }

  // 4. Periodic Quantum Power-Up Spawning (every 12-18s, max 3 active)
  if (room.settings.powerUpsEnabled) {
    room.powerUpSpawnTimer -= dt;
    if (room.powerUpSpawnTimer <= 0) {
      spawnSinglePowerUp(room);
      room.powerUpSpawnTimer = 12 + Math.random() * 6;
    }
  }

  // 5. Update Players & AI Bots
  for (const p of room.players.values()) {
    if (p.isBot) {
      updateBotAI(room, p, dt);
    }

    // Handle Respawn Loop
    if (!p.alive) {
      p.respawnTimer -= dt;
      if (p.respawnTimer <= 0) {
        const base = HOME_BASES[p.slot] || HOME_BASES[0];
        p.alive = true;
        p.x = base.x;
        p.y = base.y;
        p.vx = 0;
        p.vy = 0;
        p.hpEv = room.settings.maxHpEv;
        p.invulnTimer = 2.0;
        p.charging = false;
        p.chargeEv = 0;
        room.sfxQueue.push({
          type: "player_respawn",
          playerId: p.id,
          x: p.x,
          y: p.y
        });
      }
      continue;
    }

    if (p.invulnTimer > 0) {
      p.invulnTimer = Math.max(0, p.invulnTimer - dt);
    }

    if (p.bankingSoundCooldown > 0) {
      p.bankingSoundCooldown = Math.max(0, p.bankingSoundCooldown - dt);
    }

    if (p.stormHitSoundCooldown > 0) {
      p.stormHitSoundCooldown = Math.max(0, p.stormHitSoundCooldown - dt);
    }

    // Update Active Power-Up Duration
    if (p.activeBuff) {
      p.activeBuff.timer -= dt;
      if (p.activeBuff.timer <= 0) {
        if (p.activeBuff.id === "shield") {
          p.shieldEv = 0;
        }
        p.activeBuff = null;
      }
    }

    // Silky 360° Agar.io / Slither.io gliding with momentum
    const hasSpeedBoost = p.activeBuff && p.activeBuff.id === "speed";
    const maxSpeed = hasSpeedBoost ? 475 : 328;
    const accel = hasSpeedBoost ? 14.5 : 9.2;

    let ix = p.input.moveX || 0;
    let iy = p.input.moveY || 0;
    const mag = Math.hypot(ix, iy);
    if (mag > 1) {
      ix /= mag;
      iy /= mag;
    }

    const targetVx = ix * maxSpeed;
    const targetVy = iy * maxSpeed;
    p.vx += (targetVx - p.vx) * Math.min(1, accel * dt);
    p.vy += (targetVy - p.vy) * Math.min(1, accel * dt);

    p.x += p.vx * dt;
    p.y += p.vy * dt;

    const clamped = clampToOctagon(p.x, p.y, PLAYER_RADIUS + 4);
    p.x = clamped.x;
    p.y = clamped.y;

    if (Math.hypot(p.vx, p.vy) > 12) {
      p.angle = Math.atan2(p.vy, p.vx);
    }

    // Beam Charging Logic
    if (p.input.aiming && p.carriedEv >= 1.5) {
      p.charging = true;
      p.aimAngle = p.input.aimAngle;
      const chargeSpeed = p.activeBuff && p.activeBuff.id === "overcharge" ? 19.0 : 9.5;
      if (p.chargeEv < 1.5) p.chargeEv = 1.5;
      p.chargeEv = Math.min(p.carriedEv, p.chargeEv + chargeSpeed * dt);
    } else {
      p.charging = false;
      p.chargeEv = 0;
    }

    // Home Base Energy Banking
    const homeBase = HOME_BASES[p.slot] || HOME_BASES[0];
    const distToBase = Math.hypot(p.x - homeBase.x, p.y - homeBase.y);
    if (distToBase <= BASE_RADIUS && p.carriedEv > 0) {
      const streamEv = Math.min(p.carriedEv, 16.5 * dt);
      p.carriedEv = Math.max(0, Number((p.carriedEv - streamEv).toFixed(3)));
      p.bankedEv = Number((p.bankedEv + streamEv).toFixed(3));

      // Keep beam charge capped to remaining carriedEv
      if (p.chargeEv > p.carriedEv) {
        p.chargeEv = p.carriedEv;
      }

      if (p.bankingSoundCooldown <= 0) {
        p.bankingSoundCooldown = 0.22;
        room.sfxQueue.push({
          type: "base_bank",
          playerId: p.id,
          x: homeBase.x,
          y: homeBase.y,
          bankedEv: p.bankedEv
        });
      }

      // Check Immediate Target Win Energy Condition
      if (p.bankedEv >= room.settings.targetWinEv) {
        p.bankedEv = room.settings.targetWinEv;
        finishMatch(room, "target_energy", p);
        return;
      }
    }

    // Collect Quantum Power-Ups
    for (let i = room.powerUps.length - 1; i >= 0; i--) {
      const pu = room.powerUps[i];
      const d = Math.hypot(pu.x - p.x, pu.y - p.y);
      if (d <= PLAYER_RADIUS + pu.r) {
        p.powerUpsCollected++;
        if (pu.typeId === "repair") {
          p.hpEv = Math.min(p.maxHpEv, Number((p.hpEv + 10).toFixed(2)));
          p.invulnTimer = Math.max(p.invulnTimer, 2.0);
          p.activeBuff = {
            id: pu.typeId,
            name: pu.name,
            icon: pu.icon,
            timer: 2.0,
            maxDuration: 2.0,
            hex: pu.hex
          };
        } else {
          if (pu.typeId === "shield") {
            p.shieldEv = 15.0;
          } else {
            p.shieldEv = 0;
          }
          p.activeBuff = {
            id: pu.typeId,
            name: pu.name,
            icon: pu.icon,
            timer: pu.duration,
            maxDuration: pu.duration,
            hex: pu.hex
          };
        }

        room.sfxQueue.push({
          type: "powerup_pickup",
          playerId: p.id,
          powerUpId: pu.typeId,
          icon: pu.icon,
          x: pu.x,
          y: pu.y
        });
        room.powerUps.splice(i, 1);
      }
    }

    // Repel Field Power-Up: Push rival players radially outward within REPEL_RADIUS (155)
    if (p.activeBuff && p.activeBuff.id === "repel") {
      for (const other of room.players.values()) {
        if (other.id === p.id || !other.alive) continue;
        const dx = other.x - p.x;
        const dy = other.y - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 0.01 && dist < REPEL_RADIUS) {
          const nx = dx / dist;
          const ny = dy / dist;
          const strength = 1 - dist / REPEL_RADIUS;
          const push = REPEL_PUSH_FORCE * (0.45 + 0.55 * strength);
          other.vx += nx * push * dt * 6;
          other.vy += ny * push * dt * 6;
          other.x += nx * push * dt * 0.45;
          other.y += ny * push * dt * 0.45;
          const cl = clampToOctagon(other.x, other.y, PLAYER_RADIUS + 4);
          other.x = cl.x;
          other.y = cl.y;
        }
      }
    }

    // Active Sudden Quantum Storm Continuous Damage (4.5 eV/sec, absorbed by shieldEv first)
    if (room.storm && room.storm.phase === "active" && p.invulnTimer <= 0) {
      const distToStorm = Math.hypot(p.x - room.storm.x, p.y - room.storm.y);
      if (distToStorm <= room.storm.radius) {
        let stormDmg = STORM_DAMAGE_PER_SEC * dt;
        if (p.shieldEv > 0) {
          const absorbed = Math.min(p.shieldEv, stormDmg);
          p.shieldEv = Number((p.shieldEv - absorbed).toFixed(3));
          stormDmg = Number((stormDmg - absorbed).toFixed(3));
          if (p.shieldEv <= 0 && p.activeBuff && p.activeBuff.id === "shield") {
            p.activeBuff = null;
          }
        }
        if (stormDmg > 0) {
          p.hpEv = Math.max(0, Number((p.hpEv - stormDmg).toFixed(3)));
        }

        if (p.stormHitSoundCooldown <= 0) {
          p.stormHitSoundCooldown = STORM_HIT_SFX_INTERVAL;
          room.sfxQueue.push({
            type: "storm_hit",
            playerId: p.id,
            x: Math.round(p.x),
            y: Math.round(p.y)
          });
        }

        if (p.hpEv <= 0) {
          p.alive = false;
          p.respawnTimer = 3.0;
          p.charging = false;
          p.chargeEv = 0;
          p.activeBuff = null;
          p.shieldEv = 0;
          room.sfxQueue.push({
            type: "player_eliminated",
            playerId: p.id,
            attackerId: null,
            x: p.x,
            y: p.y
          });
          burstEliminatedPlayerPhotons(room, p);
        }
      }
    }
  }

  // 6. Update Photons & Magnetic Pickup Pull
  for (let i = room.photons.length - 1; i >= 0; i--) {
    const ph = room.photons[i];
    ph.x += ph.vx * dt;
    ph.y += ph.vy * dt;
    ph.vx *= 0.96;
    ph.vy *= 0.96;

    const cPos = clampToOctagon(ph.x, ph.y, 18);
    ph.x = cPos.x;
    ph.y = cPos.y;

    let collectedBy = null;
    let bestPullPlayer = null;
    let bestPullDist = Infinity;

    for (const p of room.players.values()) {
      if (!p.alive) continue;
      const effectiveCap =
        room.settings.carriedCapEv + (p.activeBuff && p.activeBuff.id === "overcharge" ? 15 : 0);
      if (p.carriedEv >= effectiveCap - 0.01) continue;

      const d = Math.hypot(p.x - ph.x, p.y - ph.y);
      const pullRadius = p.activeBuff && p.activeBuff.id === "magnet" ? 345 : 115;

      if (d <= PLAYER_RADIUS + ph.r + 4) {
        collectedBy = p;
        break;
      }
      if (d < pullRadius && d < bestPullDist) {
        bestPullDist = d;
        bestPullPlayer = p;
      }
    }

    if (collectedBy) {
      const effectiveCap =
        room.settings.carriedCapEv +
        (collectedBy.activeBuff && collectedBy.activeBuff.id === "overcharge" ? 15 : 0);
      const added = Math.min(ph.ev, effectiveCap - collectedBy.carriedEv);
      collectedBy.carriedEv = Number((collectedBy.carriedEv + added).toFixed(2));

      room.sfxQueue.push({
        type: "photon_pickup",
        playerId: collectedBy.id,
        ev: ph.ev,
        tierId: ph.tierId,
        x: ph.x,
        y: ph.y
      });
      room.photons.splice(i, 1);
      continue;
    }

    if (bestPullPlayer) {
      const dx = bestPullPlayer.x - ph.x;
      const dy = bestPullPlayer.y - ph.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const isMagnet = bestPullPlayer.activeBuff && bestPullPlayer.activeBuff.id === "magnet";
      const pullSpeed = isMagnet ? 620 : 280;
      ph.vx += (dx / dist) * pullSpeed * dt * 8;
      ph.vy += (dy / dist) * pullSpeed * dt * 8;
    }
  }

  // 7. Update Fired Sinusoidal Photon Beams, Swept Collision, Ricochet Wall Bounces, Repel Deflection & Tornado Suction
  for (let i = room.beams.length - 1; i >= 0; i--) {
    const bm = room.beams[i];
    const prevX = bm.x;
    const prevY = bm.y;
    const stepX = bm.vx * dt;
    const stepY = bm.vy * dt;
    bm.x += stepX;
    bm.y += stepY;
    bm.traveled += Math.hypot(stepX, stepY);

    // Tornado Bullet Power-Up: Centripetal + slight tangential suction pull on nearby enemies & loose photons
    if (bm.isTornado && bm.vortexRadius > 0) {
      for (const p of room.players.values()) {
        if (p.id === bm.ownerId || !p.alive || p.invulnTimer > 0) continue;
        if (p.activeBuff && p.activeBuff.id === "repel") continue;
        const dx = bm.x - p.x;
        const dy = bm.y - p.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 6 && dist < bm.vortexRadius) {
          const nx = dx / dist;
          const ny = dy / dist;
          const tx = -ny;
          const ty = nx;
          const factor = 1 - dist / bm.vortexRadius;
          const pull = TORNADO_SUCTION_SPEED * (0.45 + 0.55 * factor);
          p.vx += (nx * 0.85 + tx * 0.25) * pull * dt * 4.5;
          p.vy += (ny * 0.85 + ty * 0.25) * pull * dt * 4.5;
          p.x += (nx * 0.85 + tx * 0.25) * pull * dt * 0.4;
          p.y += (ny * 0.85 + ty * 0.25) * pull * dt * 0.4;
          const cl = clampToOctagon(p.x, p.y, PLAYER_RADIUS + 4);
          p.x = cl.x;
          p.y = cl.y;
        }
      }
      for (let j = 0; j < room.photons.length; j++) {
        const ph = room.photons[j];
        const dx = bm.x - ph.x;
        const dy = bm.y - ph.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 4 && dist < bm.vortexRadius) {
          ph.vx += (dx / dist) * TORNADO_SUCTION_SPEED * dt * 4.5;
          ph.vy += (dy / dist) * TORNADO_SUCTION_SPEED * dt * 4.5;
        }
      }
    }

    // Repel Field Power-Up: Deflect incoming enemy beams radially outward and flip ownerId
    let deflected = false;
    for (const p of room.players.values()) {
      if (p.id === bm.ownerId || !p.alive) continue;
      if (p.activeBuff && p.activeBuff.id === "repel") {
        const dist = pointSegmentDistance(p.x, p.y, prevX, prevY, bm.x, bm.y);
        if (dist <= REPEL_RADIUS) {
          const prevOwner = bm.ownerId;
          const dx = bm.x - p.x;
          const dy = bm.y - p.y;
          const dNow = Math.hypot(dx, dy);
          const nx = dNow > 1 ? dx / dNow : -Math.cos(bm.angle);
          const ny = dNow > 1 ? dy / dNow : -Math.sin(bm.angle);
          bm.vx = nx * BEAM_SPEED;
          bm.vy = ny * BEAM_SPEED;
          bm.angle = Math.atan2(bm.vy, bm.vx);
          bm.ownerId = p.id;
          bm.ownerColorId = p.colorId;
          bm.x = p.x + nx * (REPEL_RADIUS + 6);
          bm.y = p.y + ny * (REPEL_RADIUS + 6);
          bm.startX = bm.x;
          bm.startY = bm.y;
          bm.traveled = 0;
          room.sfxQueue.push({
            type: "shield_deflect",
            playerId: p.id,
            attackerId: prevOwner,
            x: Math.round(bm.x),
            y: Math.round(bm.y)
          });
          deflected = true;
          break;
        }
      }
    }
    if (deflected) continue;

    // Check octagon boundary hit & Ricochet Photons wall reflection
    let hitWall = false;
    let bouncedNormal = null;
    for (let k = 0; k < 8; k++) {
      const n = OCTAGON_NORMALS[k];
      const proj = bm.x * n.nx + bm.y * n.ny;
      if (proj > OCTAGON_APOTHEM - 8) {
        hitWall = true;
        bouncedNormal = n;
        break;
      }
    }

    if (hitWall) {
      if (bm.bouncesLeft > 0 && bouncedNormal) {
        const n = bouncedNormal;
        const dot = bm.vx * n.nx + bm.vy * n.ny;
        if (dot > 0) {
          bm.vx -= 2 * dot * n.nx;
          bm.vy -= 2 * dot * n.ny;
        }
        bm.angle = Math.atan2(bm.vy, bm.vx);
        const clampedPos = clampToOctagon(bm.x, bm.y, 10);
        bm.x = clampedPos.x;
        bm.y = clampedPos.y;
        bm.startX = bm.x;
        bm.startY = bm.y;
        bm.bouncesLeft -= 1;
        room.sfxQueue.push({
          type: "ricochet_bounce",
          playerId: bm.ownerId,
          x: Math.round(bm.x),
          y: Math.round(bm.y)
        });
      } else {
        room.beams.splice(i, 1);
        continue;
      }
    }

    if (bm.traveled >= bm.maxDist) {
      room.beams.splice(i, 1);
      continue;
    }

    // Swept continuous collision check against rival players (prevents fast-beam tunneling)
    let hitVictim = null;
    for (const p of room.players.values()) {
      if (p.id === bm.ownerId || !p.alive) continue;
      const d = pointSegmentDistance(p.x, p.y, prevX, prevY, bm.x, bm.y);
      if (d <= PLAYER_RADIUS + bm.radius) {
        hitVictim = p;
        break;
      }
    }

    if (hitVictim) {
      const attacker = room.players.get(bm.ownerId);
      if (hitVictim.invulnTimer > 0) {
        room.sfxQueue.push({
          type: "shield_deflect",
          playerId: hitVictim.id,
          attackerId: bm.ownerId,
          x: hitVictim.x,
          y: hitVictim.y
        });
      } else {
        let dmg = bm.ev;
        if (hitVictim.shieldEv > 0) {
          const absorbed = Math.min(hitVictim.shieldEv, dmg);
          hitVictim.shieldEv = Number((hitVictim.shieldEv - absorbed).toFixed(2));
          dmg = Number((dmg - absorbed).toFixed(2));
          if (hitVictim.shieldEv <= 0 && hitVictim.activeBuff && hitVictim.activeBuff.id === "shield") {
            hitVictim.activeBuff = null;
          }
          room.sfxQueue.push({
            type: "shield_deflect",
            playerId: hitVictim.id,
            attackerId: bm.ownerId,
            x: hitVictim.x,
            y: hitVictim.y
          });
        }

        if (dmg > 0) {
          hitVictim.hpEv = Math.max(0, Number((hitVictim.hpEv - dmg).toFixed(2)));
          if (attacker) {
            attacker.damageDealt = Number((attacker.damageDealt + dmg).toFixed(2));
          }
          room.sfxQueue.push({
            type: "beam_hit",
            playerId: hitVictim.id,
            attackerId: bm.ownerId,
            dmg,
            x: hitVictim.x,
            y: hitVictim.y
          });
        }

        if (hitVictim.hpEv <= 0) {
          hitVictim.alive = false;
          hitVictim.respawnTimer = 3.0;
          hitVictim.charging = false;
          hitVictim.chargeEv = 0;
          hitVictim.activeBuff = null;
          hitVictim.shieldEv = 0;
          if (attacker) {
            attacker.eliminations += 1;
          }
          room.sfxQueue.push({
            type: "player_eliminated",
            playerId: hitVictim.id,
            attackerId: bm.ownerId,
            x: hitVictim.x,
            y: hitVictim.y
          });
          burstEliminatedPlayerPhotons(room, hitVictim);
        }
      }

      room.beams.splice(i, 1);
    }
  }

  // 8. Broadcast Reliable SFX Events & Volatile Compact 20Hz State Snapshot
  if (room.tickCount % SNAPSHOT_INTERVAL === 0) {
    if (room.sfxQueue.length > 0) {
      io.to(room.code).emit("arena:sfx", room.sfxQueue);
      room.sfxQueue = [];
    }
    const snapshot = buildArenaSnapshot(room);
    io.to(room.code).volatile.emit("arena:state", snapshot);
  }
}

// ============================================================================
// SOCKET.IO CONNECTION & EVENT HANDLERS
// ============================================================================
io.on("connection", (socket) => {
  let currentRoomCode = null;
  let currentPlayerId = null;
  let isHostSocket = false;

  // Latency ping check
  socket.on("net:ping", (clientTime, cb) => {
    if (typeof cb === "function") cb(clientTime);
  });

  // Host creates or reconnects to a room
  socket.on("host:createRoom", (payload = {}, cb) => {
    let room = null;
    if (payload.roomCode && rooms.has(payload.roomCode.toUpperCase())) {
      const candidate = rooms.get(payload.roomCode.toUpperCase());
      if (!payload.hostToken || candidate.hostToken === payload.hostToken) {
        room = candidate;
        room.hostSocketId = socket.id;
      }
    }
    if (!room) {
      room = createRoom(socket.id);
    }

    currentRoomCode = room.code;
    isHostSocket = true;
    socket.join(room.code);
    syncBotsInRoom(room);

    if (typeof cb === "function") {
      cb({
        ok: true,
        roomCode: room.code,
        hostToken: room.hostToken,
        roomState: room.state,
        lobby: serializeLobbyState(room),
        bases: HOME_BASES,
        snapshot: room.state === "playing" ? buildArenaSnapshot(room) : null,
        winnerInfo: room.state === "ended" ? room.winnerInfo : null
      });
    }
    if (room.state === "lobby") {
      broadcastLobbyState(room);
    }
  });

  // Host updates match settings
  socket.on("host:updateSettings", (newSettings = {}, cb) => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;

    if (typeof newSettings.matchDurationSec === "number") {
      room.settings.matchDurationSec = Math.min(600, Math.max(60, Math.round(newSettings.matchDurationSec / 30) * 30));
    }
    if (typeof newSettings.unlimitedTimer === "boolean") {
      room.settings.unlimitedTimer = newSettings.unlimitedTimer;
    }
    if (typeof newSettings.targetWinEv === "number") {
      room.settings.targetWinEv = Math.min(300, Math.max(50, Math.round(newSettings.targetWinEv)));
    }
    if (typeof newSettings.maxHpEv === "number") {
      room.settings.maxHpEv = Math.min(50, Math.max(10, Math.round(newSettings.maxHpEv)));
    }
    if (typeof newSettings.carriedCapEv === "number") {
      room.settings.carriedCapEv = Math.min(50, Math.max(10, Math.round(newSettings.carriedCapEv)));
    }
    if (typeof newSettings.powerUpsEnabled === "boolean") {
      room.settings.powerUpsEnabled = newSettings.powerUpsEnabled;
    }
    if (typeof newSettings.fillWithBots === "boolean") {
      room.settings.fillWithBots = newSettings.fillWithBots;
    }

    syncBotsInRoom(room);
    broadcastLobbyState(room);
    if (typeof cb === "function") cb({ ok: true, settings: room.settings });
  });

  // Host kicks a player or bot
  socket.on("host:kickPlayer", ({ playerId } = {}) => {
    const room = rooms.get(currentRoomCode);
    if (!room || !playerId) return;
    const target = room.players.get(playerId);
    if (!target) return;

    if (target.socketId) {
      io.to(target.socketId).emit("player:kicked");
    }
    room.players.delete(playerId);
    broadcastLobbyState(room);
  });

  // Host starts the match
  socket.on("host:startMatch", (payload = {}, cb) => {
    const room = rooms.get(currentRoomCode);
    if (!room) {
      if (typeof cb === "function") cb({ ok: false, error: "Room not found" });
      return;
    }

    syncBotsInRoom(room);
    if (room.players.size === 0) {
      // Auto-spawn 2 bots if host starts an empty room for quick demo
      room.settings.fillWithBots = true;
      syncBotsInRoom(room);
    }

    room.state = "countdown";
    room.countdownTimer = 3.0;
    room.lastCountdownInt = 4;
    broadcastLobbyState(room);
    if (typeof cb === "function") cb({ ok: true });
  });

  // Host returns everyone to the Pre-Game Lobby
  socket.on("host:returnToLobby", (payload = {}, cb) => {
    const room = rooms.get(currentRoomCode);
    if (!room) return;
    room.state = "lobby";
    room.winnerInfo = null;
    for (const p of room.players.values()) {
      p.ready = p.isBot ? true : false;
    }
    syncBotsInRoom(room);
    io.to(room.code).emit("match:returnedToLobby", serializeLobbyState(room));
    broadcastLobbyState(room);
    if (typeof cb === "function") cb({ ok: true });
  });

  // Host / Dev helper triggers for instant live demoing of Excitation Regions, Sudden Storms & Power-Ups
  socket.on("host:triggerExcitation", () => {
    const room = rooms.get(currentRoomCode);
    if (room && room.state === "playing") {
      triggerExcitationRegion(room);
    }
  });

  socket.on("host:triggerStorm", () => {
    const room = rooms.get(currentRoomCode);
    if (room && room.state === "playing") {
      triggerSuddenStorm(room);
    }
  });

  socket.on("host:spawnPowerUp", ({ typeId } = {}) => {
    const room = rooms.get(currentRoomCode);
    if (room && room.state === "playing") {
      const idx = (room.nextPowerUpId - 1) % POWERUP_TYPES.length;
      const pType = POWERUP_TYPES.find((t) => t.id === typeId) || POWERUP_TYPES[idx];
      if (room.powerUps.length >= MAX_POWERUPS_ON_MAP) {
        room.powerUps.shift();
      }
      spawnSinglePowerUp(room, pType);
    }
  });

  socket.on("host:demoAction", ({ action } = {}) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state !== "playing") return;
    if (action === "timer3s") {
      room.settings.unlimitedTimer = false;
      room.timeRemaining = 3.0;
    } else if (action === "winEnergy") {
      const firstPlayer = Array.from(room.players.values())[0];
      if (firstPlayer) {
        firstPlayer.bankedEv = room.settings.targetWinEv;
        finishMatch(room, "target_energy", firstPlayer);
      }
    }
  });

  // Mobile player joins or reconnects via Room Code & sessionToken
  socket.on("player:joinRoom", (payload = {}, cb) => {
    const code = (payload.roomCode || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room) {
      if (typeof cb === "function") {
        cb({ ok: false, error: "Room code not found. Check the 4-letter code on the Host screen." });
      }
      return;
    }

    const sessionToken = payload.sessionToken || crypto.randomBytes(10).toString("hex");
    let player = null;

    // 1. Check if sessionToken matches an existing player in the room (seamless mobile reconnect!)
    for (const existing of room.players.values()) {
      if (!existing.isBot && existing.sessionToken === sessionToken) {
        player = existing;
        player.socketId = socket.id;
        player.connected = true;
        break;
      }
    }

    // 2. New player joining
    if (!player) {
      // If room is full because of AI bots, replace one AI bot to make room for a human player
      if (room.players.size >= MAX_PLAYERS) {
        let botToRemove = null;
        for (const existing of room.players.values()) {
          if (existing.isBot) {
            botToRemove = existing;
          }
        }
        if (botToRemove) {
          room.players.delete(botToRemove.id);
        } else {
          if (typeof cb === "function") {
            cb({ ok: false, error: "This Quantum Octagon room is full (4/4 players)." });
          }
          return;
        }
      }

      const slot = getFirstAvailableSlot(room);
      const colorId = getFirstAvailableColorId(room, true);
      // If an AI bot was holding this colorId, give the bot another free color
      for (const existing of room.players.values()) {
        if (existing.isBot && existing.colorId === colorId) {
          existing.colorId = getFirstAvailableColorId(room, false);
        }
      }

      const pid = "p_" + crypto.randomBytes(6).toString("hex");
      const cleanName = (payload.name || "").trim().slice(0, 14) || `Photon-${slot + 1}`;
      player = createPlayerObject(room, {
        id: pid,
        sessionToken,
        socketId: socket.id,
        name: cleanName,
        colorId,
        slot,
        isBot: false
      });
      room.players.set(pid, player);
    }

    currentRoomCode = room.code;
    currentPlayerId = player.id;
    socket.join(room.code);

    if (typeof cb === "function") {
      cb({
        ok: true,
        roomCode: room.code,
        roomState: room.state,
        playerId: player.id,
        sessionToken: player.sessionToken,
        slot: player.slot,
        name: player.name,
        colorId: player.colorId,
        ready: player.ready,
        lobby: serializeLobbyState(room),
        bases: HOME_BASES,
        snapshot: room.state === "playing" ? buildArenaSnapshot(room) : null,
        winnerInfo: room.state === "ended" ? room.winnerInfo : null
      });
    }

    if (room.state === "lobby" || room.state === "countdown") {
      broadcastLobbyState(room);
    } else {
      io.to(room.code).emit("room:playerStatus", {
        playerId: player.id,
        connected: true
      });
    }
  });

  // Player updates Custom Name or Exclusive Custom Color in Pre-Game Lobby
  socket.on("player:updateProfile", (payload = {}, cb) => {
    const room = rooms.get(currentRoomCode);
    if (!room || !currentPlayerId) return;
    const player = room.players.get(currentPlayerId);
    if (!player) return;

    // Players can only edit name or swap colors while not Ready
    if (player.ready) {
      if (typeof cb === "function") {
        cb({ ok: false, error: "Uncheck READY UP first to change your name or color." });
      }
      return;
    }

    if (typeof payload.name === "string") {
      const trimmed = payload.name.trim().slice(0, 14);
      if (trimmed.length > 0) {
        player.name = trimmed;
      }
    }

    if (typeof payload.colorId === "string") {
      const validColor = QUANTUM_COLORS.find((c) => c.id === payload.colorId);
      if (validColor) {
        // Check if another human player already locked this color
        let lockedByHuman = false;
        let heldByBot = null;
        for (const other of room.players.values()) {
          if (other.id !== player.id && other.colorId === validColor.id) {
            if (other.isBot) {
              heldByBot = other;
            } else {
              lockedByHuman = true;
            }
          }
        }

        if (lockedByHuman) {
          if (typeof cb === "function") {
            cb({ ok: false, error: `${validColor.name} is already taken by another player.` });
          }
          return;
        }

        if (heldByBot) {
          const prevColor = player.colorId;
          player.colorId = validColor.id;
          heldByBot.colorId = prevColor || getFirstAvailableColorId(room, false);
        } else {
          player.colorId = validColor.id;
        }
      }
    }

    broadcastLobbyState(room);
    if (typeof cb === "function") {
      cb({
        ok: true,
        name: player.name,
        colorId: player.colorId
      });
    }
  });

  // Player toggles Ready Up in Pre-Game Lobby
  socket.on("player:toggleReady", (payload = {}, cb) => {
    const room = rooms.get(currentRoomCode);
    if (!room || !currentPlayerId) return;
    const player = room.players.get(currentPlayerId);
    if (!player) return;

    if (typeof payload.ready === "boolean") {
      player.ready = payload.ready;
    } else {
      player.ready = !player.ready;
    }

    broadcastLobbyState(room);
    if (typeof cb === "function") {
      cb({ ok: true, ready: player.ready });
    }
  });

  // High-frequency 60Hz Player Input Packet (Movement + Aim/Charge/Fire/Cancel)
  socket.on("player:input", (pkt = {}) => {
    const room = rooms.get(currentRoomCode);
    if (!room || room.state !== "playing" || !currentPlayerId) return;
    const player = room.players.get(currentPlayerId);
    if (!player || !player.alive) return;

    room.lastActivity = Date.now();

    if (typeof pkt.mx === "number" && typeof pkt.my === "number") {
      player.input.moveX = Math.max(-1, Math.min(1, pkt.mx));
      player.input.moveY = Math.max(-1, Math.min(1, pkt.my));
    }

    if (typeof pkt.aimAngle === "number") {
      player.input.aimAngle = pkt.aimAngle;
    }

    // Cancel beam charge without spending energy
    if (typeof pkt.cancelSeq === "number" && pkt.cancelSeq > player.lastCancelSeq) {
      player.lastCancelSeq = pkt.cancelSeq;
      player.input.aiming = false;
      player.charging = false;
      player.chargeEv = 0;
      return;
    }

    // Release to fire beam
    if (typeof pkt.fireSeq === "number" && pkt.fireSeq > player.lastFireSeq) {
      player.lastFireSeq = pkt.fireSeq;
      const fireAngle = typeof pkt.aimAngle === "number" ? pkt.aimAngle : player.aimAngle;
      firePlayerBeam(room, player, fireAngle);
      player.input.aiming = false;
      return;
    }

    player.input.aiming = !!pkt.aiming;
  });

  socket.on("disconnect", () => {
    if (!currentRoomCode || !rooms.has(currentRoomCode)) return;
    const room = rooms.get(currentRoomCode);
    room.lastActivity = Date.now();

    if (currentPlayerId && room.players.has(currentPlayerId)) {
      const p = room.players.get(currentPlayerId);
      p.connected = false;
      p.input.moveX = 0;
      p.input.moveY = 0;
      p.input.aiming = false;
      if (room.state === "lobby" || room.state === "countdown") {
        broadcastLobbyState(room);
      } else {
        io.to(room.code).emit("room:playerStatus", {
          playerId: p.id,
          connected: false
        });
      }
    }
  });
});

// ============================================================================
// REAL-TIME FIXED-TIMESTEP ACCUMULATOR 60Hz GAME LOOP & EMPTY ROOM GC
// ============================================================================
let lastTickMs = Date.now();
let tickAccumulator = 0;

setInterval(() => {
  const now = Date.now();
  const frameDt = Math.min(0.1, Math.max(0, (now - lastTickMs) / 1000));
  lastTickMs = now;
  tickAccumulator += frameDt;

  let steps = 0;
  while (tickAccumulator >= DT && steps < 4) {
    tickAccumulator -= DT;
    steps++;
    for (const room of rooms.values()) {
      // Skip idle rooms in lobby/ended or with zero connected humans and no live host socket
      if (room.state === "lobby" || room.state === "ended") continue;
      const anyHumanConnected = Array.from(room.players.values()).some((p) => !p.isBot && p.connected);
      const hostAlive = room.hostSocketId && io.sockets.sockets.has(room.hostSocketId);
      if (!anyHumanConnected && !hostAlive) continue;
      updateRoomTick(room, DT);
    }
  }
}, 1000 / TICK_RATE);

// Clean up abandoned rooms periodically
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms.entries()) {
    const anyHumanConnected = Array.from(room.players.values()).some((p) => !p.isBot && p.connected);
    const hostAlive = room.hostSocketId && io.sockets.sockets.has(room.hostSocketId);
    if (!anyHumanConnected && !hostAlive && now - room.lastActivity > 10 * 60 * 1000) {
      rooms.delete(code);
    }
  }
}, 30000);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[Photon Arena] Quantum Multiplayer Server listening on http://0.0.0.0:${PORT}`);
  console.log(`[Photon Arena] LAN IPv4: http://${getLanIp()}:${PORT}/host`);
});
