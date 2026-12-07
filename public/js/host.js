/**
 * Host Command Dashboard, QR Code Generator, Match Settings & 60 FPS Spectator View
 */
(function () {
  "use strict";

  const socket = io({
    transports: ["websocket", "polling"],
    upgrade: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 400,
    reconnectionDelayMax: 2500
  });
  const HOST_STORAGE_KEY = "photon_arena_host_session";
  const connBanner = document.getElementById("connBanner");

  let roomCode = null;
  let hostToken = null;
  let lanIpInfo = null;
  let latestLobby = null;
  let latestArenaState = null;
  let pingMs = 0;
  let fpsCount = 0;
  let fpsValue = 60;
  let lastFpsTime = performance.now();
  let lastFrameTime = performance.now();
  let lastLeaderboardUpdateMs = 0;
  let lastLeaderboardHtml = "";
  let lastTimerText = "";
  let lastTargetText = "";
  let lastToastText = "";
  let lastVictorySoundMs = 0;

  // DOM References
  const hostLobbyView = document.getElementById("hostLobbyView");
  const hostSpectatorView = document.getElementById("hostSpectatorView");
  const hostArenaCanvas = document.getElementById("hostArenaCanvas");
  const renderer = new QuantumShared.ArenaRenderer(hostArenaCanvas, "overview");

  const qrCanvas = document.getElementById("qrCanvas");
  const qrModalCanvas = document.getElementById("qrModalCanvas");
  const roomCodeDisplay = document.getElementById("roomCodeDisplay");
  const hudRoomCode = document.getElementById("hudRoomCode");
  const modalRoomCode = document.getElementById("modalRoomCode");
  const joinUrlText = document.getElementById("joinUrlText");
  const modalJoinUrl = document.getElementById("modalJoinUrl");
  const btnCopyInvite = document.getElementById("btnCopyInvite");
  const btnOpenTestTab = document.getElementById("btnOpenTestTab");

  const slotsGrid = document.getElementById("slotsGrid");
  const readyCountBadge = document.getElementById("readyCountBadge");
  const startHintText = document.getElementById("startHintText");
  const btnStartMatch = document.getElementById("btnStartMatch");

  // Settings controls
  const sliderDuration = document.getElementById("sliderDuration");
  const valDuration = document.getElementById("valDuration");
  const chkUnlimitedTimer = document.getElementById("chkUnlimitedTimer");
  const sliderTargetEv = document.getElementById("sliderTargetEv");
  const valTargetEv = document.getElementById("valTargetEv");
  const sliderMaxHp = document.getElementById("sliderMaxHp");
  const valMaxHp = document.getElementById("valMaxHp");
  const sliderCarriedCap = document.getElementById("sliderCarriedCap");
  const valCarriedCap = document.getElementById("valCarriedCap");
  const chkPowerUps = document.getElementById("chkPowerUps");
  const chkFillBots = document.getElementById("chkFillBots");

  // Spectator HUD & Modals
  const hostTimerBanner = document.getElementById("hostTimerBanner");
  const hostTimerClock = document.getElementById("hostTimerClock");
  const hostTargetSub = document.getElementById("hostTargetSub");
  const hostLeaderboardList = document.getElementById("hostLeaderboardList");
  const hostEventToast = document.getElementById("hostEventToast");
  const hostNetStats = document.getElementById("hostNetStats");
  const specFpsPing = document.getElementById("specFpsPing");

  const countdownModal = document.getElementById("countdownModal");
  const countdownNum = document.getElementById("countdownNum");
  const qrOverlayModal = document.getElementById("qrOverlayModal");
  const podiumModal = document.getElementById("podiumModal");
  const podiumReasonTag = document.getElementById("podiumReasonTag");
  const podiumWinnerTitle = document.getElementById("podiumWinnerTitle");
  const podiumWinnerSub = document.getElementById("podiumWinnerSub");
  const podiumTableBody = document.getElementById("podiumTableBody");

  // Audio Mute Buttons
  const btnLobbyMute = document.getElementById("btnLobbyMute");
  const lobbyMuteIcon = document.getElementById("lobbyMuteIcon");
  const lobbyMuteLabel = document.getElementById("lobbyMuteLabel");
  const btnSpectatorMute = document.getElementById("btnSpectatorMute");
  const specMuteIcon = document.getElementById("specMuteIcon");

  function syncMuteUI() {
    const m = QuantumAudio.isMuted();
    lobbyMuteIcon.innerHTML = m ? "&#128263;" : "&#128266;";
    lobbyMuteLabel.textContent = m ? "Muted" : "Sound On";
    specMuteIcon.innerHTML = m ? "&#128263;" : "&#128266;";
  }
  syncMuteUI();

  btnLobbyMute.addEventListener("click", () => {
    QuantumAudio.toggleMute();
    syncMuteUI();
  });

  btnSpectatorMute.addEventListener("click", () => {
    QuantumAudio.toggleMute();
    syncMuteUI();
  });

  // Build Join URL dynamically from window.location.origin + '/?room=' + roomCode
  function getInviteUrl(code) {
    return `${window.location.origin}/?room=${encodeURIComponent(code)}`;
  }

  function updateQrAndInviteDisplay(code) {
    const inviteUrl = getInviteUrl(code);
    roomCodeDisplay.textContent = code;
    hudRoomCode.textContent = code;
    modalRoomCode.textContent = code;
    joinUrlText.textContent = inviteUrl;
    modalJoinUrl.textContent = inviteUrl;
    btnOpenTestTab.href = `/play?room=${encodeURIComponent(code)}`;

    QuantumQR.renderToCanvas(qrCanvas, inviteUrl, { size: 220 });
    QuantumQR.renderToCanvas(qrModalCanvas, inviteUrl, { size: 210 });
  }

  btnCopyInvite.addEventListener("click", () => {
    if (!roomCode) return;
    const url = getInviteUrl(roomCode);
    navigator.clipboard.writeText(url).then(() => {
      const orig = btnCopyInvite.innerHTML;
      btnCopyInvite.innerHTML = "<span>&#10003;</span> Copied Invite Link!";
      setTimeout(() => {
        btnCopyInvite.innerHTML = orig;
      }, 1800);
    });
  });

  // Fetch LAN IP info for local development convenience
  fetch("/api/network-info")
    .then((r) => r.json())
    .then((info) => {
      lanIpInfo = info;
    })
    .catch(() => {});

  // Connection Status Banner & Create/Restore Host Room on connect
  socket.on("disconnect", () => {
    if (connBanner) connBanner.classList.add("active");
  });

  socket.on("connect_error", () => {
    if (connBanner) connBanner.classList.add("active");
  });

  socket.on("connect", () => {
    if (connBanner) connBanner.classList.remove("active");
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(HOST_STORAGE_KEY) || "null");
    } catch (_) {}

    socket.emit("host:createRoom", saved || {}, (res) => {
      if (!res || !res.ok) return;
      roomCode = res.roomCode;
      hostToken = res.hostToken;
      sessionStorage.setItem(HOST_STORAGE_KEY, JSON.stringify({ roomCode, hostToken }));
      updateQrAndInviteDisplay(roomCode);
      if (res.lobby) {
        renderLobbyState(res.lobby);
      }
      if (res.roomState === "playing") {
        countdownModal.classList.remove("active");
        podiumModal.classList.remove("active");
        hostLobbyView.style.display = "none";
        hostSpectatorView.classList.add("active");
        renderer.resize();
        if (res.snapshot) {
          handleArenaSnapshot(res.snapshot);
        }
      } else if (res.roomState === "ended" && res.winnerInfo) {
        hostLobbyView.style.display = "none";
        hostSpectatorView.classList.add("active");
        renderer.resize();
        showPodium(res.winnerInfo, false);
      }
    });
  });

  // Render 8 Player Slots and Settings in Host Lobby
  function renderLobbyState(lobby) {
    latestLobby = lobby;
    if (lobby.roomCode && lobby.roomCode !== roomCode) {
      roomCode = lobby.roomCode;
      updateQrAndInviteDisplay(roomCode);
    }

    // Sync view mode based on room state
    if (lobby.state === "lobby") {
      hostLobbyView.style.display = "block";
      hostSpectatorView.classList.remove("active");
      countdownModal.classList.remove("active");
      podiumModal.classList.remove("active");
    } else if (lobby.state === "countdown") {
      countdownModal.classList.add("active");
      countdownNum.textContent = lobby.countdownTimer || 3;
    } else if (lobby.state === "playing") {
      countdownModal.classList.remove("active");
      podiumModal.classList.remove("active");
      hostLobbyView.style.display = "none";
      hostSpectatorView.classList.add("active");
      renderer.resize();
    }

    // Sync settings UI controls
    const s = lobby.settings;
    if (s) {
      sliderDuration.value = s.matchDurationSec;
      sliderDuration.disabled = s.unlimitedTimer;
      valDuration.textContent = s.unlimitedTimer
        ? "UNLIMITED"
        : QuantumShared.formatTimeMMSS(s.matchDurationSec);
      chkUnlimitedTimer.checked = !!s.unlimitedTimer;

      sliderTargetEv.value = s.targetWinEv;
      valTargetEv.textContent = `${s.targetWinEv} eV`;

      sliderMaxHp.value = s.maxHpEv;
      valMaxHp.textContent = `${s.maxHpEv} eV`;

      sliderCarriedCap.value = s.carriedCapEv;
      valCarriedCap.textContent = `${s.carriedCapEv} eV`;

      chkPowerUps.checked = !!s.powerUpsEnabled;
      chkFillBots.checked = !!s.fillWithBots;
    }

    // Build 4 slots
    const slotMap = {};
    (lobby.players || []).forEach((p) => {
      slotMap[p.slot] = p;
    });

    slotsGrid.innerHTML = "";
    for (let slot = 0; slot < 4; slot++) {
      const p = slotMap[slot];
      const div = document.createElement("div");
      div.className = "player-slot" + (p ? " occupied" : "");

      if (p) {
        div.innerHTML = `
          <div class="slot-left">
            <div class="orb-avatar" style="background:${p.colorHex}; box-shadow: 0 0 14px ${p.colorHex};"></div>
            <div style="min-width:0;">
              <div class="slot-name">${escapeHtml(p.name)} ${p.isBot ? '<span style="font-size:10px; color:var(--cyan);">[AI]</span>' : ""}</div>
              <div class="slot-sub">Base ${slot + 1} &bull; ${p.colorName}</div>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:6px;">
            <span class="ready-pill ${p.ready ? "is-ready" : "not-ready"}">
              ${p.ready ? "READY &#10003;" : "Waiting..."}
            </span>
            <button type="button" class="btn btn-sm btn-danger btn-kick" data-id="${p.id}" title="Remove from slot">&times;</button>
          </div>
        `;
      } else {
        div.innerHTML = `
          <div class="slot-left">
            <div class="orb-avatar" style="background:rgba(20,34,68,0.6); border-color:rgba(130,180,235,0.28);"></div>
            <div>
              <div class="slot-name" style="color:var(--text-muted);">Slot ${slot + 1} &mdash; Open</div>
              <div class="slot-sub">Scan QR code to join Base ${slot + 1}</div>
            </div>
          </div>
          <span class="mono" style="font-size:11px; color:var(--text-muted);">Empty</span>
        `;
      }
      slotsGrid.appendChild(div);
    }

    slotsGrid.querySelectorAll(".btn-kick").forEach((btn) => {
      btn.addEventListener("click", () => {
        QuantumAudio.playUiClick();
        socket.emit("host:kickPlayer", { playerId: btn.dataset.id });
      });
    });

    // Update Ready Status Badge
    const hCount = lobby.humanCount || 0;
    const rCount = lobby.readyHumanCount || 0;
    const total = lobby.totalCount || 0;
    readyCountBadge.textContent = `${rCount} / ${hCount} Humans Ready (${total}/4 Total)`;

    if (total === 0) {
      startHintText.textContent = "Join with a mobile tab or enable 'Fill Empty Slots with AI Bots' to start.";
    } else if (hCount > 0 && rCount < hCount) {
      startHintText.textContent = `${rCount} of ${hCount} players ready. Host can launch whenever ready.`;
    } else {
      startHintText.textContent = "All players ready for Quantum Octagon deployment!";
    }
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (m) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[m]));
  }

  socket.on("room:lobbyState", renderLobbyState);

  // Settings change handlers
  function pushSettingsUpdate() {
    QuantumAudio.playUiClick();
    socket.emit("host:updateSettings", {
      matchDurationSec: parseInt(sliderDuration.value, 10),
      unlimitedTimer: chkUnlimitedTimer.checked,
      targetWinEv: parseInt(sliderTargetEv.value, 10),
      maxHpEv: parseInt(sliderMaxHp.value, 10),
      carriedCapEv: parseInt(sliderCarriedCap.value, 10),
      powerUpsEnabled: chkPowerUps.checked,
      fillWithBots: chkFillBots.checked
    });
  }

  sliderDuration.addEventListener("input", () => {
    valDuration.textContent = QuantumShared.formatTimeMMSS(parseInt(sliderDuration.value, 10));
  });
  sliderDuration.addEventListener("change", pushSettingsUpdate);
  chkUnlimitedTimer.addEventListener("change", pushSettingsUpdate);

  sliderTargetEv.addEventListener("input", () => {
    valTargetEv.textContent = `${sliderTargetEv.value} eV`;
  });
  sliderTargetEv.addEventListener("change", pushSettingsUpdate);

  sliderMaxHp.addEventListener("input", () => {
    valMaxHp.textContent = `${sliderMaxHp.value} eV`;
  });
  sliderMaxHp.addEventListener("change", pushSettingsUpdate);

  sliderCarriedCap.addEventListener("input", () => {
    valCarriedCap.textContent = `${sliderCarriedCap.value} eV`;
  });
  sliderCarriedCap.addEventListener("change", pushSettingsUpdate);

  chkPowerUps.addEventListener("change", pushSettingsUpdate);
  chkFillBots.addEventListener("change", pushSettingsUpdate);

  // Host Start Match button
  btnStartMatch.addEventListener("click", () => {
    QuantumAudio.unlock();
    QuantumAudio.playUiClick();
    socket.emit("host:startMatch");
  });

  // Countdown & Match Lifecycle Events
  socket.on("match:countdown", ({ count }) => {
    countdownModal.classList.add("active");
    countdownNum.textContent = count;
    QuantumAudio.playCountdownBeep(count);
  });

  socket.on("match:started", ({ settings }) => {
    QuantumAudio.playCountdownBeep(0);
    countdownModal.classList.remove("active");
    podiumModal.classList.remove("active");
    hostLobbyView.style.display = "none";
    hostSpectatorView.classList.add("active");
    renderer.resize();
    hostTargetSub.textContent = `Target Win Energy: ${settings.targetWinEv} eV`;
  });

  // Reliable SFX & Visual Effects Channel (never dropped by volatile state updates)
  socket.on("arena:sfx", (sfxList) => {
    if (!Array.isArray(sfxList) || sfxList.length === 0) return;
    if (sfxList.some((e) => e.type === "match_victory")) {
      lastVictorySoundMs = Date.now();
    }
    renderer.effects.ingestSfxEvents(sfxList);
    QuantumAudio.processArenaSfx(sfxList, "host", null);
  });

  function handleArenaSnapshot(snapshot) {
    latestArenaState = snapshot;
    renderer.ingestSnapshot(snapshot);
    if (snapshot.sfx && snapshot.sfx.length > 0) {
      QuantumAudio.processArenaSfx(snapshot.sfx, "host", null);
    }

    // Update Timer Clock only when text changes
    const nextTimerText = snapshot.unlimitedTimer
      ? "∞"
      : QuantumShared.formatTimeMMSS(snapshot.timeRemaining);
    if (nextTimerText !== lastTimerText) {
      lastTimerText = nextTimerText;
      hostTimerClock.textContent = nextTimerText;
    }
    const isUrgent = !snapshot.unlimitedTimer && snapshot.timeRemaining <= 15 && snapshot.timeRemaining > 0;
    hostTimerBanner.classList.toggle("urgent", isUrgent);

    const nextTargetText = `Target Win Energy: ${snapshot.targetWinEv} eV`;
    if (nextTargetText !== lastTargetText) {
      lastTargetText = nextTargetText;
      hostTargetSub.textContent = nextTargetText;
    }

    // Sudden Storm & Excitation Region Banner Toast
    let nextToast = "";
    let isStormToast = false;
    if (snapshot.storm) {
      isStormToast = true;
      nextToast =
        snapshot.storm.phase === "telegraph"
          ? `⛈️ SUDDEN QUANTUM STORM IN ${snapshot.storm.timer.toFixed(1)}s — EVACUATE DANGER ZONE!`
          : `⛈️ SUDDEN QUANTUM STORM ACTIVE (${snapshot.storm.timer.toFixed(1)}s) — 4.5 eV/s IONIZING DAMAGE!`;
    } else if (snapshot.excitation) {
      nextToast =
        snapshot.excitation.phase === "telegraph"
          ? `⚡ EXCITATION REGION IN ${snapshot.excitation.timer.toFixed(1)}s — PREPARE FOR HIGH-ENERGY SURGE!`
          : `⚡ EXCITATION REGION ACTIVE (${snapshot.excitation.timer.toFixed(1)}s) — GREEN / BLUE / VIOLET PHOTONS!`;
    }

    if (nextToast !== lastToastText) {
      lastToastText = nextToast;
      if (nextToast) {
        hostEventToast.style.display = "block";
        hostEventToast.classList.toggle("storm-alert", isStormToast);
        hostEventToast.textContent = nextToast;
      } else {
        hostEventToast.style.display = "none";
        hostEventToast.classList.remove("storm-alert");
      }
    }

    // Throttle Leaderboard DOM updates to max 8Hz (125ms) and skip identical writes
    const nowMs = performance.now();
    if (nowMs - lastLeaderboardUpdateMs >= 125) {
      lastLeaderboardUpdateMs = nowMs;
      const sorted = [...(snapshot.players || [])].sort((a, b) => {
        if (b.bankedEv !== a.bankedEv) return b.bankedEv - a.bankedEv;
        return b.carriedEv - a.carriedEv;
      });

      const nextHtml = sorted
        .map((p, idx) => {
          const col = QuantumShared.getColorInfo(p.colorId);
          return `
          <div class="lb-row mono">
            <div style="display:flex; align-items:center; gap:7px; min-width:0;">
              <span style="color:var(--text-muted); width:16px;">#${idx + 1}</span>
              <span style="width:10px; height:10px; border-radius:50%; background:${col.hex}; display:inline-block; flex-shrink:0;"></span>
              <span style="color:#fff; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                ${escapeHtml(p.name)}
              </span>
            </div>
            <div style="text-align:right; flex-shrink:0;">
              <strong style="color:${col.hex};">${p.bankedEv.toFixed(1)}</strong>
              <span style="color:var(--text-muted); font-size:11px;">/${snapshot.targetWinEv} eV</span>
            </div>
          </div>
        `;
        })
        .join("");

      if (nextHtml !== lastLeaderboardHtml) {
        lastLeaderboardHtml = nextHtml;
        hostLeaderboardList.innerHTML = nextHtml;
      }
    }
  }

  socket.on("arena:state", handleArenaSnapshot);

  function showPodium(info, playSound = true) {
    if (!info) return;
    if (playSound && Date.now() - lastVictorySoundMs > 1000) {
      lastVictorySoundMs = Date.now();
      QuantumAudio.playVictory();
    }
    podiumModal.classList.add("active");
    podiumReasonTag.textContent =
      info.reason === "target_energy"
        ? `TARGET WIN ENERGY (${info.targetWinEv} eV) REACHED!`
        : "MATCH TIMER EXPIRED (00:00) — MOST BANKED ENERGY WINS!";

    if (info.winner) {
      podiumWinnerTitle.textContent = `🏆 Winner: ${info.winner.name}`;
      podiumWinnerTitle.style.color = info.winner.colorHex;
      podiumWinnerSub.textContent = `${info.winner.bankedEv.toFixed(1)} eV Banked • ${info.winner.eliminations} Eliminations • ${info.winner.damageDealt.toFixed(1)} eV Damage`;
    }

    podiumTableBody.innerHTML = (info.standings || [])
      .map(
        (s, i) => `
        <tr>
          <td>#${i + 1}</td>
          <td>
            <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:${s.colorHex}; margin-right:6px;"></span>
            <strong style="color:#fff;">${escapeHtml(s.name)}</strong>
          </td>
          <td style="color:${s.colorHex}; font-weight:800;">${s.bankedEv.toFixed(1)} eV</td>
          <td>${s.carriedEv.toFixed(1)} eV</td>
          <td>${s.eliminations}</td>
          <td>${s.damageDealt.toFixed(1)} eV</td>
          <td>${s.powerUpsCollected}</td>
        </tr>
      `
      )
      .join("");
  }

  socket.on("match:ended", (info) => showPodium(info, true));

  socket.on("match:returnedToLobby", (lobby) => {
    renderLobbyState(lobby);
  });

  // Spectator controls
  document.getElementById("btnShowQrModal").addEventListener("click", () => {
    qrOverlayModal.classList.add("active");
  });

  document.getElementById("btnCloseQrModal").addEventListener("click", () => {
    qrOverlayModal.classList.remove("active");
  });

  document.getElementById("btnHostEndToLobby").addEventListener("click", () => {
    socket.emit("host:returnToLobby");
  });

  document.getElementById("btnReturnLobby").addEventListener("click", () => {
    QuantumAudio.playUiClick();
    socket.emit("host:returnToLobby");
  });

  document.getElementById("btnTriggerExcitation").addEventListener("click", () => {
    socket.emit("host:triggerExcitation");
  });

  document.getElementById("btnTriggerStorm").addEventListener("click", () => {
    socket.emit("host:triggerStorm");
  });

  document.getElementById("btnSpawnPowerUp").addEventListener("click", () => {
    socket.emit("host:spawnPowerUp");
  });

  document.getElementById("btnDemoTimer3s").addEventListener("click", () => {
    socket.emit("host:demoAction", { action: "timer3s" });
  });

  document.getElementById("btnDemoWinEnergy").addEventListener("click", () => {
    socket.emit("host:demoAction", { action: "winEnergy" });
  });

  window.addEventListener("resize", () => {
    renderer.resize();
  });

  // Ping loop
  setInterval(() => {
    const t0 = Date.now();
    socket.emit("net:ping", t0, () => {
      pingMs = Date.now() - t0;
      hostNetStats.textContent = `Ping: ${pingMs} ms | ${fpsValue} FPS`;
      specFpsPing.textContent = `${pingMs} ms • ${fpsValue} FPS`;
    });
  }, 2500);

  // 60 FPS Spectator Render Loop
  function renderLoop(now) {
    const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    fpsCount++;
    if (now - lastFpsTime >= 1000) {
      fpsValue = fpsCount;
      fpsCount = 0;
      lastFpsTime = now;
      hostNetStats.textContent = `Ping: ${pingMs} ms | ${fpsValue} FPS`;
      specFpsPing.textContent = `${pingMs} ms • ${fpsValue} FPS`;
    }

    if (hostSpectatorView.classList.contains("active")) {
      renderer.render(dt, latestArenaState, null, null);
    }

    requestAnimationFrame(renderLoop);
  }

  requestAnimationFrame(renderLoop);
})();
