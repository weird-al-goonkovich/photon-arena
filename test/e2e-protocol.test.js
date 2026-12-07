// Headless end-to-end protocol test for Photon Arena (netcode, reconnects, storm, power-ups, combat, win conditions)
"use strict";
process.env.PORT = process.env.PORT || "3299";
require("../server.js");

const WS_URL = `ws://127.0.0.1:${process.env.PORT}/socket.io/?EIO=4&transport=websocket`;
const HTTP_BASE = `http://127.0.0.1:${process.env.PORT}`;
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
    const ws = new WebSocket(WS_URL);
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
  await sleep(350);

  // 1. HTTP endpoints
  for (const route of ["/health", "/", "/host", "/play"]) {
    const r = await fetch(HTTP_BASE + route);
    check(r.status === 200, `HTTP 200 ${route}`);
  }

  // 2. Host room & settings
  const host = await client();
  const created = await host.emit("host:createRoom", {});
  check(created && created.ok && /^[A-Z0-9]{4}$/.test(created.roomCode), `room created ${created && created.roomCode}`);
  const code = created.roomCode;
  const bases = created.bases;

  await host.emit("host:updateSettings", { matchDurationSec: 210, targetWinEv: 60, fillWithBots: true });
  const s = host.last["room:lobbyState"].settings;
  check(s.matchDurationSec === 210 && s.targetWinEv === 60, "settings timer 3:30 & target 60 eV applied");
  check(host.last["room:lobbyState"].totalCount === 4, "AI bots fill 4 slots");
  check(bases.length === 4, "4 symmetrically spaced Home Bases");

  // 3. Exclusive colors & Ready Up
  const p1 = await client();
  const p2 = await client();
  const j1 = await p1.emit("player:joinRoom", { roomCode: code, sessionToken: "tokA", name: "Alice" });
  const j2 = await p2.emit("player:joinRoom", { roomCode: code, sessionToken: "tokB", name: "Bob" });
  check(j1.ok && j2.ok && j1.playerId !== j2.playerId, "two players joined (bots replaced)");

  const c1 = await p1.emit("player:updateProfile", { colorId: "magenta", name: "Alice Q" });
  check(c1.ok && c1.colorId === "magenta", "Alice claims Magenta");
  const c2 = await p2.emit("player:updateProfile", { colorId: "magenta" });
  check(c2 && c2.ok === false, "Bob blocked from Magenta");
  const c3 = await p2.emit("player:updateProfile", { colorId: "lime" });
  check(c3.ok && c3.colorId === "lime", "Bob claims Electric Lime");

  await p1.emit("player:toggleReady", { ready: true });
  await p2.emit("player:toggleReady", { ready: true });
  check(host.last["room:lobbyState"].readyHumanCount === 2, "2/2 humans ready");

  // 4. Countdown & Match Start
  const counts = [];
  p1.on("match:countdown", (d) => counts.push(d.count));
  await host.emit("host:startMatch", {});
  await sleep(3400);
  check(counts.join(",") === "3,2,1", `countdown ${counts.join(",")}`);
  check(!!p1.last["match:started"], "match started");

  // 5. Verify 20Hz volatile arena:state (no sfx field) + reliable arena:sfx
  const sfxSeen = new Set();
  host.on("arena:sfx", (list) => list.forEach((e) => sfxSeen.add(e.type)));
  let snapCount = 0;
  host.on("arena:state", () => snapCount++);
  await sleep(1000);
  let st = host.last["arena:state"];
  check(snapCount >= 16 && snapCount <= 24, `20Hz snapshot rate (${snapCount}/s)`);
  check(st && st.sfx === undefined, "arena:state omits sfx (sent reliably via arena:sfx)");

  // 6. Seamless Mid-Match Reconnect for Mobile Player & Host
  const p1Reconn = await client();
  const rjMid = await p1Reconn.emit("player:joinRoom", { roomCode: code, sessionToken: "tokA" });
  check(
    rjMid.ok && rjMid.roomState === "playing" && rjMid.playerId === j1.playerId && !!rjMid.snapshot,
    "mid-match player reconnect returns roomState=playing & snapshot"
  );

  const hostReconn = await client();
  const rhMid = await hostReconn.emit("host:createRoom", { roomCode: code, hostToken: created.hostToken });
  check(
    rhMid.ok && rhMid.roomState === "playing" && !!rhMid.snapshot,
    "mid-match host reconnect returns roomState=playing & snapshot"
  );

  // 7. New Power-Ups (ricochet, repel, tornado — MAX_POWERUPS_ON_MAP = 2)
  const seenPowerUps = new Set();
  for (const typeId of ["ricochet", "repel", "tornado"]) {
    hostReconn.send("host:spawnPowerUp", { typeId });
    await sleep(120);
    (host.last["arena:state"].powerUps || []).forEach((p) => seenPowerUps.add(p.typeId));
  }
  const activePuCount = (host.last["arena:state"].powerUps || []).length;
  check(
    activePuCount <= 2 && ["ricochet", "repel", "tornado"].every((id) => seenPowerUps.has(id)),
    `3 new power-ups verified with map cap <= 2 (${[...seenPowerUps].join(",")})`
  );

  // 8. Sudden Storm + Home Base Exclusion Guarantee (>= 185 + 92 + 65 = 342)
  hostReconn.send("host:triggerStorm", {});
  await sleep(200);
  const storm = host.last["arena:state"].storm;
  const minDist = storm ? Math.min(...bases.map((b) => Math.hypot(storm.x - b.x, storm.y - b.y))) : 0;
  check(
    storm && storm.phase === "telegraph" && minDist >= 185 + 92 + 65 - 1,
    `storm telegraph safe from all 4 bases (minDist=${minDist.toFixed(1)})`
  );
  await sleep(3650);
  const stormActive = host.last["arena:state"].storm;
  check(stormActive && stormActive.phase === "active", "storm transitioned telegraph -> active");

  // 9. Excitation Region
  hostReconn.send("host:triggerExcitation", {});
  await sleep(200);
  check(
    host.last["arena:state"].excitation && host.last["arena:state"].excitation.phase === "telegraph",
    "excitation telegraph active"
  );

  // 10. Timer win condition + reliable match_victory SFX + Return to Lobby
  hostReconn.send("host:demoAction", { action: "timer3s" });
  await sleep(3500);
  const end1 = host.last["match:ended"];
  check(end1 && end1.reason === "timer_expired" && end1.standings.length === 4, `timer win: ${end1 && end1.winner.name}`);
  check(sfxSeen.has("match_victory"), "match_victory SFX reliably flushed on arena:sfx");

  await hostReconn.emit("host:returnToLobby", {});
  await sleep(150);
  check(host.last["room:lobbyState"].state === "lobby" && p2.last["match:returnedToLobby"], "return to lobby");

  // 11. Target eV win condition
  await hostReconn.emit("host:startMatch", {});
  await sleep(3400);
  hostReconn.send("host:demoAction", { action: "winEnergy" });
  await sleep(250);
  const end2 = host.last["match:ended"];
  check(end2 && end2.reason === "target_energy", `target eV win: ${end2 && end2.winner.name} ${end2 && end2.winner.bankedEv} eV`);

  log("sfx types seen:", [...sfxSeen].join(", "));
  log(failures === 0 ? "ALL TESTS PASSED" : `${failures} FAILURES`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
