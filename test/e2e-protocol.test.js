// Headless end-to-end protocol test for Photon Arena (run with Node >= 22 which has global WebSocket)
"use strict";
process.env.PORT = process.env.PORT || "3299";
require("../server.js");

const URL = `ws://127.0.0.1:${process.env.PORT}/socket.io/?EIO=4&transport=websocket`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log("[test]", ...a);
let failures = 0;
const check = (cond, msg) => {
  if (cond) log("PASS", msg);
  else {
    failures++;
    log("FAIL", msg);
  }
};

function client() {
  return new Promise((resolve) => {
    const ws = new WebSocket(URL);
    const handlers = {};
    const acks = {};
    let ackId = 1;
    const api = {
      last: {},
      on(e, fn) {
        (handlers[e] = handlers[e] || []).push(fn);
      },
      emit(e, d) {
        return new Promise((res) => {
          const a = ackId++;
          acks[a] = res;
          ws.send(JSON.stringify({ t: "e", e, d, a }));
          setTimeout(() => res(undefined), 1500);
        });
      },
      send(e, d) {
        ws.send(JSON.stringify({ t: "e", e, d }));
      },
      close() {
        ws.close();
      }
    };
    ws.onmessage = (ev) => {
      const p = JSON.parse(ev.data);
      if (p.t === "open") resolve(api);
      else if (p.t === "e") {
        api.last[p.e] = p.d;
        (handlers[p.e] || []).forEach((f) => f(p.d));
      } else if (p.t === "a" && acks[p.a]) {
        acks[p.a](p.d);
        delete acks[p.a];
      }
    };
  });
}

(async () => {
  await sleep(400);
  const host = await client();
  const created = await host.emit("host:createRoom", {});
  check(created && created.ok && /^[A-Z0-9]{4}$/.test(created.roomCode), `room created ${created && created.roomCode}`);
  const code = created.roomCode;

  await host.emit("host:updateSettings", { matchDurationSec: 210, targetWinEv: 60, fillWithBots: true });
  const s = host.last["room:lobbyState"].settings;
  check(s.matchDurationSec === 210 && s.targetWinEv === 60, "settings timer 3:30 & target 60 eV applied");
  check(host.last["room:lobbyState"].totalCount === 8, "AI bots fill 8 slots");

  const p1 = await client();
  const p2 = await client();
  const j1 = await p1.emit("player:joinRoom", { roomCode: code, sessionToken: "tokA", name: "Alice" });
  const j2 = await p2.emit("player:joinRoom", { roomCode: code, sessionToken: "tokB", name: "Bob" });
  check(j1.ok && j2.ok && j1.playerId !== j2.playerId, "two players joined (bots replaced)");

  const c1 = await p1.emit("player:updateProfile", { colorId: "magenta", name: "Alice Q" });
  check(c1.ok && c1.colorId === "magenta", "Alice claims Magenta");
  const c2 = await p2.emit("player:updateProfile", { colorId: "magenta" });
  check(c2 && c2.ok === false, `Bob blocked from Magenta: ${c2 && c2.error}`);
  const c3 = await p2.emit("player:updateProfile", { colorId: "lime" });
  check(c3.ok && c3.colorId === "lime", "Bob claims Electric Lime");
  const lobby = host.last["room:lobbyState"];
  const colors = lobby.players.map((p) => p.colorId);
  check(new Set(colors).size === colors.length, "all colors exclusive across 8 slots");

  await p1.emit("player:toggleReady", { ready: true });
  const lock = await p1.emit("player:updateProfile", { colorId: "gold" });
  check(lock && lock.ok === false, "ready player cannot change color");
  await p2.emit("player:toggleReady", { ready: true });
  check(host.last["room:lobbyState"].readyHumanCount === 2, "2/2 humans ready");

  // Reconnect with same session token keeps slot
  const p1b = await client();
  const rj = await p1b.emit("player:joinRoom", { roomCode: code, sessionToken: "tokA" });
  check(rj.ok && rj.playerId === j1.playerId && rj.slot === j1.slot, "sessionToken reconnect restores slot");

  const counts = [];
  p1b.on("match:countdown", (d) => counts.push(d.count));
  await host.emit("host:startMatch", {});
  await sleep(3400);
  check(counts.join(",") === "3,2,1", `countdown ${counts.join(",")}`);
  check(!!p1b.last["match:started"], "match started");

  await sleep(300);
  let st = host.last["arena:state"];
  check(st && st.photons.length >= 50 && st.players.length === 8, `snapshot: ${st.photons.length} photons, ${st.players.length} players`);
  check(st.timeRemaining <= 210 && st.timeRemaining > 205, `timer ${st.timeRemaining}`);

  // Snapshot rate
  let n = 0;
  host.on("arena:state", () => n++);
  await sleep(1000);
  check(n >= 25, `snapshot rate ~${n}/s`);

  // Move Alice toward the center and collect photons
  const me0 = st.players.find((p) => p.id === j1.playerId);
  const sfxSeen = new Set();
  host.on("arena:state", (d) => d.sfx.forEach((e) => sfxSeen.add(e.type)));
  for (let i = 0; i < 240; i++) {
    const cur = host.last["arena:state"].players.find((p) => p.id === j1.playerId);
    const ph = host.last["arena:state"].photons;
    let tx = 0, ty = 0, best = 1e9;
    for (const [, x, y] of ph) {
      const d = Math.hypot(x - cur.x, y - cur.y);
      if (d < best) { best = d; tx = x; ty = y; }
    }
    const dx = tx - cur.x, dy = ty - cur.y, m = Math.hypot(dx, dy) || 1;
    p1b.send("player:input", { mx: dx / m, my: dy / m, aiming: false, aimAngle: 0 });
    await sleep(16);
  }
  st = host.last["arena:state"];
  const me1 = st.players.find((p) => p.id === j1.playerId);
  check(Math.hypot(me1.x - me0.x, me1.y - me0.y) > 200, "Alice moved via input");
  check(me1.carriedEv > 0 || me1.bankedEv > 0, `Alice collected photons: carried ${me1.carriedEv} eV`);

  // Charge & fire beam
  if (me1.carriedEv >= 1.5) {
    const before = me1.carriedEv;
    for (let i = 0; i < 25; i++) {
      p1b.send("player:input", { mx: 0, my: 0, aiming: true, aimAngle: 0 });
      await sleep(16);
    }
    const charging = host.last["arena:state"].players.find((p) => p.id === j1.playerId);
    check(charging.charging && charging.chargeEv >= 1.5, `charging ${charging.chargeEv} eV`);
    p1b.send("player:input", { mx: 0, my: 0, aiming: false, aimAngle: 0, fireSeq: 1 });
    await sleep(120);
    const after = host.last["arena:state"].players.find((p) => p.id === j1.playerId);
    check(after.carriedEv < before, `beam fired: carried ${before} -> ${after.carriedEv} eV`);
    check(sfxSeen.has("beam_fire"), "beam_fire sfx event");
    // cancel test
    for (let i = 0; i < 10; i++) {
      p1b.send("player:input", { mx: 0, my: 0, aiming: true, aimAngle: 0 });
      await sleep(16);
    }
    const pre = host.last["arena:state"].players.find((p) => p.id === j1.playerId).carriedEv;
    p1b.send("player:input", { mx: 0, my: 0, aiming: false, aimAngle: 0, cancelSeq: 1 });
    await sleep(120);
    const post = host.last["arena:state"].players.find((p) => p.id === j1.playerId).carriedEv;
    check(post >= pre - 0.05, `cancel spends no eV (${pre} -> ${post})`);
  }

  // Power-ups: spawn all 5 types
  for (let i = 0; i < 5; i++) host.send("host:spawnPowerUp", {});
  await sleep(150);
  const pus = host.last["arena:state"].powerUps.map((p) => p.typeId);
  check(pus.length === 3, `power-up cap respected (${pus.join(",")})`);

  host.send("host:triggerExcitation", {});
  await sleep(150);
  check(host.last["arena:state"].excitation && host.last["arena:state"].excitation.phase === "telegraph", "excitation telegraph");
  await sleep(3200);
  check(host.last["arena:state"].excitation && host.last["arena:state"].excitation.phase === "active", "excitation burst active");

  // Let bots fight a bit to see combat events
  await sleep(4000);
  log("sfx types seen:", [...sfxSeen].join(", "));
  check(sfxSeen.has("photon_pickup"), "photon_pickup events");

  // Timer win condition
  host.send("host:demoAction", { action: "timer3s" });
  await sleep(3600);
  const end1 = host.last["match:ended"];
  check(end1 && end1.reason === "timer_expired" && end1.standings.length === 8, `timer win: ${end1 && end1.winner.name}`);

  await host.emit("host:returnToLobby", {});
  await sleep(100);
  check(host.last["room:lobbyState"].state === "lobby" && p2.last["match:returnedToLobby"], "return to lobby");
  check(host.last["room:lobbyState"].readyHumanCount === 0, "ready reset after return");

  // Energy win condition
  await host.emit("host:startMatch", {});
  await sleep(3400);
  host.send("host:demoAction", { action: "winEnergy" });
  await sleep(200);
  const end2 = host.last["match:ended"];
  check(end2 && end2.reason === "target_energy", `target eV win: ${end2 && end2.winner.name} ${end2 && end2.winner.bankedEv} eV`);

  log(failures === 0 ? "ALL TESTS PASSED" : `${failures} FAILURES`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
