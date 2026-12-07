/**
 * Mobile Player Pre-Game Lobby, Exclusive Custom Color Picker,
 * Dual-Thumb 60 FPS Touch Controller & Client Interpolation Engine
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
  const TAB_TOKEN_KEY = "photon_arena_tab_session_token";
  const PERSIST_TOKEN_KEY = "photon_arena_mobile_session_token";
  const SAVED_NAME_KEY = "photon_arena_saved_name";
  const connBanner = document.getElementById("connBanner");

  let lastHudTimer = "";
  let lastHudHp = "";
  let lastHudHpColor = "";
  let lastHudCarried = "";
  let lastHudBanked = "";
  let lastHudBuff = "";
  let lastToastText = "";
  let lastRadarDrawMs = 0;
  let lastVictorySoundMs = 0;
  let overlayWasActive = true;

  // Delta-throttled 25Hz input sender tracker
  const lastSentInput = { mx: 0, my: 0, aiming: false, aimAngle: 0, time: 0 };

  function getOrCreateSessionToken() {
    let tabTok = sessionStorage.getItem(TAB_TOKEN_KEY);
    if (tabTok) return tabTok;
    // Generate a unique token per browser tab so multiple test tabs in one browser join as separate players,
    // while reloading the same tab preserves its exact sessionToken!
    tabTok = "tok_" + Math.random().toString(36).slice(2) + "_" + Date.now().toString(36);
    sessionStorage.setItem(TAB_TOKEN_KEY, tabTok);
    localStorage.setItem(PERSIST_TOKEN_KEY, tabTok);
    return tabTok;
  }

  let sessionToken = getOrCreateSessionToken();
  let roomCode = new URLSearchParams(window.location.search).get("room") || "";
  roomCode = roomCode.trim().toUpperCase();

  let myPlayerId = null;
  let mySlot = 0;
  let myColorId = "cyan";
  let myName = localStorage.getItem(SAVED_NAME_KEY) || "";
  let isReady = false;
  let latestLobby = null;
  let latestArenaState = null;

  let pingMs = 0;
  let fpsCount = 0;
  let fpsValue = 60;
  let lastFpsTime = performance.now();
  let lastFrameTime = performance.now();

  // Dual-Thumb Touch Input State
  const moveStick = {
    active: false,
    pointerId: null,
    originX: 0,
    originY: 0,
    curX: 0,
    curY: 0,
    mx: 0,
    my: 0,
    maxRadius: 56
  };

  const aimPad = {
    active: false,
    pointerId: null,
    originX: 0,
    originY: 0,
    curX: 0,
    curY: 0,
    angle: 0,
    dist: 0,
    canceled: false,
    maxRadius: 64,
    cancelRadius: 18,
    fireSeq: 0,
    cancelSeq: 0
  };

  // Desktop Mouse Aim & Keyboard Control State
  const keysDown = new Set();
  const mouseAim = {
    visible: false,
    clientX: window.innerWidth * 0.5,
    clientY: window.innerHeight * 0.5,
    charging: false,
    canceled: false,
    spaceCharging: false,
    spaceCanceled: false
  };

  let isTouchMode =
    "ontouchstart" in window ||
    (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0);

  // DOM Elements
  const joinCodeScreen = document.getElementById("joinCodeScreen");
  const mobileJoinForm = document.getElementById("mobileJoinForm");
  const inputRoomCode = document.getElementById("inputRoomCode");
  const joinErrorMsg = document.getElementById("joinErrorMsg");

  const mobileLobbyScreen = document.getElementById("mobileLobbyScreen");
  const lobbyRoomBadge = document.getElementById("lobbyRoomBadge");
  const lobbyPingBadge = document.getElementById("lobbyPingBadge");
  const orbPreviewCircle = document.getElementById("orbPreviewCircle");
  const previewNameText = document.getElementById("previewNameText");
  const previewReadyPill = document.getElementById("previewReadyPill");
  const previewColorBaseText = document.getElementById("previewColorBaseText");
  const inputPlayerName = document.getElementById("inputPlayerName");
  const colorPickerGrid = document.getElementById("colorPickerGrid");
  const lobbyFeedbackMsg = document.getElementById("lobbyFeedbackMsg");
  const btnReadyToggle = document.getElementById("btnReadyToggle");
  const mobileRosterCount = document.getElementById("mobileRosterCount");
  const mobileRosterList = document.getElementById("mobileRosterList");
  const mobileSettingsSummary = document.getElementById("mobileSettingsSummary");

  const mobileArenaScreen = document.getElementById("mobileArenaScreen");
  const playArenaCanvas = document.getElementById("playArenaCanvas");
  const controlsOverlayCanvas = document.getElementById("controlsOverlayCanvas");
  const controlsCtx = controlsOverlayCanvas.getContext("2d");
  const miniRadarCanvas = document.getElementById("miniRadarCanvas");
  const touchZonesOverlay = document.getElementById("touchZonesOverlay");
  const touchZoneLeft = document.getElementById("touchZoneLeft");
  const touchZoneRight = document.getElementById("touchZoneRight");
  const leftHintLabel = document.getElementById("leftHintLabel");
  const rightHintLabel = document.getElementById("rightHintLabel");

  // Adaptive Controls Guide DOM
  const btnLobbyControlsToggle = document.getElementById("btnLobbyControlsToggle");
  const lobbyControlsGuide = document.getElementById("lobbyControlsGuide");
  const lobbyControlsModePill = document.getElementById("lobbyControlsModePill");
  const lobbyControlsGuideText = document.getElementById("lobbyControlsGuideText");
  const btnCloseLobbyControls = document.getElementById("btnCloseLobbyControls");

  const btnArenaControlsToggle = document.getElementById("btnArenaControlsToggle");
  const arenaControlsGuide = document.getElementById("arenaControlsGuide");
  const arenaControlsModePill = document.getElementById("arenaControlsModePill");
  const arenaControlsGuideText = document.getElementById("arenaControlsGuideText");
  const btnCloseArenaControls = document.getElementById("btnCloseArenaControls");

  const MOBILE_GUIDE_TEXT =
    "Left Thumb: Move Joystick • Right Thumb: Drag to Aim & Charge, Release to Fire, Drag to Center to Cancel";
  const DESKTOP_GUIDE_TEXT =
    "WASD / Arrows: Move • Mouse: Aim • Hold Left-Click / Space: Charge & Release to Fire • Right-Click / Esc: Cancel";

  function updateControlsGuideMode(touchDetected) {
    isTouchMode = !!touchDetected;
    const pillLabel = isTouchMode ? "Mobile Touch" : "Laptop / Desktop";
    const guideText = isTouchMode ? MOBILE_GUIDE_TEXT : DESKTOP_GUIDE_TEXT;

    if (lobbyControlsModePill) lobbyControlsModePill.textContent = pillLabel;
    if (lobbyControlsGuideText) lobbyControlsGuideText.textContent = guideText;
    if (arenaControlsModePill) arenaControlsModePill.textContent = pillLabel;
    if (arenaControlsGuideText) arenaControlsGuideText.textContent = guideText;

    if (leftHintLabel) {
      leftHintLabel.style.display = isTouchMode ? "" : "none";
      leftHintLabel.textContent = "Left Thumb: 360° Glide Joystick";
    }
    if (rightHintLabel) {
      rightHintLabel.style.display = isTouchMode ? "" : "none";
      rightHintLabel.textContent = "Right Thumb: Drag to Aim & Charge • Center to Cancel";
    }
  }
  updateControlsGuideMode(isTouchMode);

  if (btnLobbyControlsToggle && lobbyControlsGuide) {
    btnLobbyControlsToggle.addEventListener("click", () => {
      QuantumAudio.playUiClick();
      lobbyControlsGuide.classList.toggle("hidden");
    });
  }
  if (btnCloseLobbyControls && lobbyControlsGuide) {
    btnCloseLobbyControls.addEventListener("click", () => {
      lobbyControlsGuide.classList.add("hidden");
    });
  }
  if (btnArenaControlsToggle && arenaControlsGuide) {
    btnArenaControlsToggle.addEventListener("click", () => {
      QuantumAudio.playUiClick();
      arenaControlsGuide.classList.toggle("hidden");
    });
  }
  if (btnCloseArenaControls && arenaControlsGuide) {
    btnCloseArenaControls.addEventListener("click", () => {
      arenaControlsGuide.classList.add("hidden");
    });
  }

  const hudMobileTimer = document.getElementById("hudMobileTimer");
  const hudMobileHp = document.getElementById("hudMobileHp");
  const hudMobileCarried = document.getElementById("hudMobileCarried");
  const hudMobileBanked = document.getElementById("hudMobileBanked");
  const hudBuffPill = document.getElementById("hudBuffPill");
  const hudMobilePingFps = document.getElementById("hudMobilePingFps");
  const mobileEventToast = document.getElementById("mobileEventToast");

  const mobileCountdownModal = document.getElementById("mobileCountdownModal");
  const mobileCountdownNum = document.getElementById("mobileCountdownNum");
  const mobilePodiumModal = document.getElementById("mobilePodiumModal");
  const mobPodiumReason = document.getElementById("mobPodiumReason");
  const mobPodiumWinner = document.getElementById("mobPodiumWinner");
  const mobPodiumMyRank = document.getElementById("mobPodiumMyRank");
  const mobPodiumBody = document.getElementById("mobPodiumBody");

  const renderer = new QuantumShared.ArenaRenderer(playArenaCanvas, "follow");

  // Audio Mute Toggles
  const btnMobileLobbyMute = document.getElementById("btnMobileLobbyMute");
  const mobileLobbyMuteIcon = document.getElementById("mobileLobbyMuteIcon");
  const btnMobileArenaMute = document.getElementById("btnMobileArenaMute");
  const mobileArenaMuteIcon = document.getElementById("mobileArenaMuteIcon");

  function syncMuteIcons() {
    const m = QuantumAudio.isMuted();
    mobileLobbyMuteIcon.innerHTML = m ? "&#128263;" : "&#128266;";
    mobileArenaMuteIcon.innerHTML = m ? "&#128263;" : "&#128266;";
  }
  syncMuteIcons();

  btnMobileLobbyMute.addEventListener("click", () => {
    QuantumAudio.toggleMute();
    syncMuteIcons();
  });
  btnMobileArenaMute.addEventListener("click", () => {
    QuantumAudio.toggleMute();
    syncMuteIcons();
  });

  function triggerHaptic(pattern) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(pattern);
      } catch (_) {}
    }
  }

  function resizeOverlayCanvas() {
    const maxDpr = window.innerWidth < 900 ? 1.5 : 2;
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    const w = window.innerWidth;
    const h = window.innerHeight;
    controlsOverlayCanvas.width = Math.round(w * dpr);
    controlsOverlayCanvas.height = Math.round(h * dpr);
    controlsCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    renderer.resize();
  }
  window.addEventListener("resize", resizeOverlayCanvas);
  resizeOverlayCanvas();

  // Join Room Helper
  function attemptJoinRoom(codeToJoin) {
    const cleanCode = (codeToJoin || "").trim().toUpperCase();
    if (cleanCode.length !== 4) {
      joinCodeScreen.style.display = "flex";
      mobileLobbyScreen.style.display = "none";
      return;
    }

    socket.emit(
      "player:joinRoom",
      {
        roomCode: cleanCode,
        sessionToken,
        name: myName
      },
      (res) => {
        if (!res || !res.ok) {
          joinCodeScreen.style.display = "flex";
          mobileLobbyScreen.style.display = "none";
          joinErrorMsg.style.display = "block";
          joinErrorMsg.textContent = (res && res.error) || "Could not join room.";
          return;
        }

        joinErrorMsg.style.display = "none";
        roomCode = res.roomCode;
        myPlayerId = res.playerId;
        mySlot = res.slot;
        myName = res.name;
        myColorId = res.colorId;
        isReady = !!res.ready;

        // Update URL query string cleanly without reload
        const newUrl = `${window.location.pathname}?room=${encodeURIComponent(roomCode)}`;
        window.history.replaceState({}, "", newUrl);

        inputPlayerName.value = myName;
        joinCodeScreen.style.display = "none";

        if (res.lobby) {
          updateLobbyUI(res.lobby);
        }

        // Seamless mid-match & post-match reconnect handling across all 4 states
        const rState = res.roomState || (res.lobby && res.lobby.state) || "lobby";
        if (rState === "playing") {
          mobileLobbyScreen.style.display = "none";
          mobileCountdownModal.classList.remove("active");
          mobilePodiumModal.classList.remove("active");
          mobileArenaScreen.classList.add("active");
          resizeOverlayCanvas();
          if (res.snapshot) {
            handleArenaSnapshot(res.snapshot);
          }
        } else if (rState === "countdown") {
          mobileLobbyScreen.style.display = "flex";
          mobileCountdownModal.classList.add("active");
          if (res.lobby && res.lobby.countdownTimer) {
            mobileCountdownNum.textContent = res.lobby.countdownTimer;
          }
        } else if (rState === "ended") {
          mobileLobbyScreen.style.display = "none";
          mobileCountdownModal.classList.remove("active");
          mobileArenaScreen.classList.add("active");
          if (res.winnerInfo) {
            showMobilePodium(res.winnerInfo, false);
          }
        } else {
          mobileLobbyScreen.style.display = "flex";
        }
      }
    );
  }

  socket.on("disconnect", () => {
    if (connBanner) connBanner.classList.add("active");
    // Immediately zero out active inputs & audio so nothing gets stuck while reconnecting
    moveStick.active = false;
    moveStick.pointerId = null;
    moveStick.mx = 0;
    moveStick.my = 0;
    aimPad.active = false;
    aimPad.pointerId = null;
    mouseAim.charging = false;
    mouseAim.canceled = false;
    mouseAim.spaceCharging = false;
    mouseAim.spaceCanceled = false;
    keysDown.clear();
    QuantumAudio.stopBeamCharge();
  });

  socket.on("connect_error", () => {
    if (connBanner) connBanner.classList.add("active");
  });

  socket.on("connect", () => {
    if (connBanner) connBanner.classList.remove("active");
    if (roomCode && roomCode.length === 4) {
      attemptJoinRoom(roomCode);
    } else {
      joinCodeScreen.style.display = "flex";
    }
  });

  mobileJoinForm.addEventListener("submit", (e) => {
    e.preventDefault();
    QuantumAudio.unlock();
    QuantumAudio.playUiClick();
    attemptJoinRoom(inputRoomCode.value);
  });

  // Update Pre-Game Lobby UI (Exclusive Color Picker, Orb Preview, Ready Up State)
  function updateLobbyUI(lobby) {
    latestLobby = lobby;
    lobbyRoomBadge.textContent = lobby.roomCode;

    // Find my player record
    const me = (lobby.players || []).find((p) => p.id === myPlayerId);
    if (me) {
      mySlot = me.slot;
      myName = me.name;
      myColorId = me.colorId;
      isReady = !!me.ready;
      if (document.activeElement !== inputPlayerName) {
        inputPlayerName.value = myName;
      }
    }

    const col = QuantumShared.getColorInfo(myColorId);
    orbPreviewCircle.style.background = col.hex;
    orbPreviewCircle.style.boxShadow = `0 0 22px ${col.hex}`;
    previewNameText.textContent = myName;
    previewColorBaseText.textContent = `${col.name} • Assigned to Home Base #${mySlot + 1}`;

    previewReadyPill.className = "ready-pill " + (isReady ? "is-ready" : "not-ready");
    previewReadyPill.innerHTML = isReady ? "READY &#10003;" : "Not Ready";

    inputPlayerName.disabled = isReady;
    btnReadyToggle.className = "btn " + (isReady ? "btn-ready" : "btn-primary");
    btnReadyToggle.innerHTML = isReady
      ? "&#10003; READY! (Tap to Edit Name / Color)"
      : "READY UP";

    // Build 12 Exclusive Neon Quantum Color Swatches
    const takenMap = lobby.takenColors || {};
    colorPickerGrid.innerHTML = "";
    QuantumShared.QUANTUM_COLORS.forEach((c) => {
      const holder = takenMap[c.id];
      const isMine = c.id === myColorId;
      const isTakenByOtherHuman = holder && holder.playerId !== myPlayerId && !holder.isBot;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "color-swatch-btn" +
        (isMine ? " selected" : "") +
        (isTakenByOtherHuman ? " taken" : "");
      btn.disabled = isTakenByOtherHuman || isReady;

      btn.innerHTML = `
        <span class="swatch-dot" style="background:${c.hex}; box-shadow: 0 0 10px ${c.hex};"></span>
        <span>${c.name}</span>
        ${
          isMine
            ? '<span style="font-size:9px; color:#7aff88;">YOURS</span>'
            : isTakenByOtherHuman
              ? '<span class="taken-badge">TAKEN</span>'
              : '<span style="font-size:9px; color:var(--text-muted);">OPEN</span>'
        }
      `;

      btn.addEventListener("click", () => {
        if (isReady) {
          lobbyFeedbackMsg.textContent = "Tap READY button first to unlock color switching.";
          return;
        }
        QuantumAudio.playUiClick();
        socket.emit("player:updateProfile", { colorId: c.id }, (res) => {
          if (res && !res.ok && res.error) {
            lobbyFeedbackMsg.textContent = res.error;
          } else {
            lobbyFeedbackMsg.textContent = "";
          }
        });
      });

      colorPickerGrid.appendChild(btn);
    });

    // Room Roster Chips
    const players = lobby.players || [];
    const readyCount = players.filter((p) => p.ready).length;
    mobileRosterCount.textContent = `${readyCount} / ${players.length} Ready`;
    mobileRosterList.innerHTML = players
      .map(
        (p) => `
        <div style="display:inline-flex; align-items:center; gap:6px; padding:4px 9px; border-radius:999px; background:var(--panel-inner); border:1px solid ${p.ready ? "rgba(56,255,75,0.45)" : "rgba(140,210,255,0.16)"}; font-size:11.5px;">
          <span style="width:9px; height:9px; border-radius:50%; background:${p.colorHex};"></span>
          <strong style="color:#fff;">${escapeHtml(p.name)}</strong>
          <span style="color:${p.ready ? "#7aff88" : "#ffd46b"};">${p.ready ? "✓" : "..."}</span>
        </div>
      `
      )
      .join("");

    if (lobby.settings) {
      const s = lobby.settings;
      const tStr = s.unlimitedTimer
        ? "Unlimited"
        : QuantumShared.formatTimeMMSS(s.matchDurationSec);
      mobileSettingsSummary.textContent = `Timer: ${tStr} • Target Win: ${s.targetWinEv} eV • Max HP: ${s.maxHpEv} eV • Cap: ${s.carriedCapEv} eV`;
    }

    // Screen transitions across all 4 room states
    if (lobby.state === "lobby") {
      mobileArenaScreen.classList.remove("active");
      mobileCountdownModal.classList.remove("active");
      mobilePodiumModal.classList.remove("active");
      if (myPlayerId) {
        mobileLobbyScreen.style.display = "flex";
      }
    } else if (lobby.state === "countdown") {
      mobileCountdownModal.classList.add("active");
      mobileCountdownNum.textContent = lobby.countdownTimer || 3;
    } else if (lobby.state === "playing") {
      joinCodeScreen.style.display = "none";
      mobileLobbyScreen.style.display = "none";
      mobileCountdownModal.classList.remove("active");
      mobilePodiumModal.classList.remove("active");
      mobileArenaScreen.classList.add("active");
      resizeOverlayCanvas();
    } else if (lobby.state === "ended") {
      mobileCountdownModal.classList.remove("active");
      mobilePodiumModal.classList.add("active");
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

  socket.on("room:lobbyState", updateLobbyUI);

  // Live Custom Name updates
  let nameDebounce = null;
  inputPlayerName.addEventListener("input", () => {
    const val = inputPlayerName.value.slice(0, 14);
    previewNameText.textContent = val || myName;
    localStorage.setItem(SAVED_NAME_KEY, val.trim());
    clearTimeout(nameDebounce);
    nameDebounce = setTimeout(() => {
      if (!isReady && val.trim().length > 0) {
        socket.emit("player:updateProfile", { name: val.trim() });
      }
    }, 160);
  });

  // READY UP Toggle Button
  btnReadyToggle.addEventListener("click", () => {
    QuantumAudio.unlock();
    QuantumAudio.playUiClick();
    lobbyFeedbackMsg.textContent = "";
    const nextReady = !isReady;
    // Save name first if transitioning to Ready
    const trimmedName = inputPlayerName.value.trim().slice(0, 14);
    if (nextReady && trimmedName && trimmedName !== myName) {
      socket.emit("player:updateProfile", { name: trimmedName }, () => {
        socket.emit("player:toggleReady", { ready: true });
      });
    } else {
      socket.emit("player:toggleReady", { ready: nextReady });
    }
  });

  socket.on("player:kicked", () => {
    alert("You were removed from the room by the Host.");
    window.location.href = "/";
  });

  // Match Countdown, Start, State & Podium
  socket.on("match:countdown", ({ count }) => {
    mobileCountdownModal.classList.add("active");
    mobileCountdownNum.textContent = count;
    QuantumAudio.playCountdownBeep(count);
  });

  socket.on("match:started", () => {
    QuantumAudio.playCountdownBeep(0);
    mobileCountdownModal.classList.remove("active");
    mobilePodiumModal.classList.remove("active");
    mobileLobbyScreen.style.display = "none";
    mobileArenaScreen.classList.add("active");
    resizeOverlayCanvas();
  });

  // Reliable SFX & Visual Effects Channel
  function processSfxAndHaptics(sfxList) {
    if (!Array.isArray(sfxList) || sfxList.length === 0) return;
    if (sfxList.some((e) => e.type === "match_victory")) {
      lastVictorySoundMs = Date.now();
    }
    renderer.effects.ingestSfxEvents(sfxList);
    QuantumAudio.processArenaSfx(sfxList, "player", myPlayerId);

    sfxList.forEach((ev) => {
      if (ev.playerId === myPlayerId) {
        if (ev.type === "beam_hit") triggerHaptic(45);
        else if (ev.type === "storm_hit") triggerHaptic(35);
        else if (ev.type === "player_eliminated") triggerHaptic([80, 40, 120]);
        else if (ev.type === "powerup_pickup") triggerHaptic(30);
      }
    });
  }

  socket.on("arena:sfx", processSfxAndHaptics);

  function handleArenaSnapshot(snapshot) {
    latestArenaState = snapshot;
    renderer.ingestSnapshot(snapshot);
    if (snapshot.sfx && snapshot.sfx.length > 0) {
      processSfxAndHaptics(snapshot.sfx);
    }

    // Update Compact Mobile Top HUD (only write DOM when values change)
    const nextTimer = snapshot.unlimitedTimer
      ? "∞"
      : QuantumShared.formatTimeMMSS(snapshot.timeRemaining);
    if (nextTimer !== lastHudTimer) {
      lastHudTimer = nextTimer;
      hudMobileTimer.textContent = nextTimer;
      hudMobileTimer.style.color =
        !snapshot.unlimitedTimer && snapshot.timeRemaining <= 15 ? "#ff4d63" : "#ffffff";
    }

    const me = (snapshot.players || []).find((p) => p.id === myPlayerId);
    if (me) {
      const effCap =
        (snapshot.carriedCapEv || 20) + (me.buff && me.buff.id === "overcharge" ? 15 : 0);
      const nextHp = `${me.hpEv.toFixed(1)} / ${me.maxHpEv}`;
      const nextHpColor =
        me.hpEv > me.maxHpEv * 0.45 ? "#28f06a" : me.hpEv > me.maxHpEv * 0.22 ? "#ffbe18" : "#ff2e44";
      if (nextHp !== lastHudHp) {
        lastHudHp = nextHp;
        hudMobileHp.textContent = nextHp;
      }
      if (nextHpColor !== lastHudHpColor) {
        lastHudHpColor = nextHpColor;
        hudMobileHp.style.color = nextHpColor;
      }

      const nextCarried = `${me.carriedEv.toFixed(1)} / ${effCap} eV`;
      if (nextCarried !== lastHudCarried) {
        lastHudCarried = nextCarried;
        hudMobileCarried.textContent = nextCarried;
      }

      const nextBanked = `${me.bankedEv.toFixed(1)} / ${snapshot.targetWinEv} eV`;
      if (nextBanked !== lastHudBanked) {
        lastHudBanked = nextBanked;
        hudMobileBanked.textContent = nextBanked;
      }

      // Active Power-Up Pill
      const nextBuff =
        me.buff && me.buff.timer > 0
          ? `${me.buff.icon} ${me.buff.name} (${me.buff.timer.toFixed(1)}s)`
          : "";
      if (nextBuff !== lastHudBuff) {
        lastHudBuff = nextBuff;
        if (nextBuff) {
          hudBuffPill.style.display = "inline-block";
          hudBuffPill.style.borderColor = me.buff.hex || "#ffee2e";
          hudBuffPill.textContent = nextBuff;
        } else {
          hudBuffPill.style.display = "none";
        }
      }

      // Sync continuous beam charging audio synth
      const isChargingNow =
        me.alive &&
        me.carriedEv >= 1.5 &&
        ((aimPad.active && !aimPad.canceled && aimPad.dist >= aimPad.cancelRadius) ||
          (mouseAim.charging && !mouseAim.canceled) ||
          (mouseAim.spaceCharging && !mouseAim.spaceCanceled));
      QuantumAudio.updateBeamCharge(isChargingNow, me.chargeEv || 1.5, effCap);
    }

    let nextToast = "";
    let isStormToast = false;
    if (snapshot.storm) {
      isStormToast = true;
      nextToast =
        snapshot.storm.phase === "telegraph"
          ? `⛈️ SUDDEN STORM IN ${snapshot.storm.timer.toFixed(1)}s — EVACUATE!`
          : `⛈️ QUANTUM STORM ACTIVE (${snapshot.storm.timer.toFixed(1)}s) — 4.5 eV/s!`;
    } else if (snapshot.excitation) {
      nextToast =
        snapshot.excitation.phase === "telegraph"
          ? `⚡ EXCITATION SURGE IN ${snapshot.excitation.timer.toFixed(1)}s`
          : `⚡ EXCITATION SURGE ACTIVE (${snapshot.excitation.timer.toFixed(1)}s)!`;
    }

    if (nextToast !== lastToastText) {
      lastToastText = nextToast;
      if (nextToast) {
        mobileEventToast.style.display = "block";
        mobileEventToast.classList.toggle("storm-alert", isStormToast);
        mobileEventToast.textContent = nextToast;
      } else {
        mobileEventToast.style.display = "none";
        mobileEventToast.classList.remove("storm-alert");
      }
    }

    // Throttle Mini-Radar rendering to max 12Hz (80ms)
    const nowMs = performance.now();
    if (nowMs - lastRadarDrawMs >= 80) {
      lastRadarDrawMs = nowMs;
      renderer.drawMiniRadar(miniRadarCanvas, snapshot, myPlayerId);
    }
  }

  socket.on("arena:state", handleArenaSnapshot);

  function showMobilePodium(info, playSound = true) {
    if (!info) return;
    QuantumAudio.stopBeamCharge();
    if (playSound && Date.now() - lastVictorySoundMs > 1000) {
      lastVictorySoundMs = Date.now();
      QuantumAudio.playVictory();
    }
    mobilePodiumModal.classList.add("active");
    mobPodiumReason.textContent =
      info.reason === "target_energy"
        ? `TARGET WIN ENERGY (${info.targetWinEv} eV) REACHED!`
        : "TIMER EXPIRED (00:00) — MOST BANKED ENERGY WINS!";

    if (info.winner) {
      mobPodiumWinner.textContent = `🏆 Winner: ${info.winner.name}`;
      mobPodiumWinner.style.color = info.winner.colorHex;
    }

    const standings = info.standings || [];
    const myRankIdx = standings.findIndex((s) => s.id === myPlayerId);
    if (myRankIdx !== -1) {
      const myRec = standings[myRankIdx];
      mobPodiumMyRank.textContent = `Your Rank: #${myRankIdx + 1} (${myRec.bankedEv.toFixed(1)} eV Banked • ${myRec.eliminations} Elims)`;
    }

    mobPodiumBody.innerHTML = standings
      .map(
        (s, i) => `
        <tr style="${s.id === myPlayerId ? "background:rgba(78,242,255,0.12);" : ""}">
          <td>#${i + 1}</td>
          <td>
            <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${s.colorHex}; margin-right:5px;"></span>
            <strong style="color:#fff;">${escapeHtml(s.name)}</strong>
          </td>
          <td style="color:${s.colorHex}; font-weight:800;">${s.bankedEv.toFixed(1)} eV</td>
          <td>${s.eliminations}</td>
          <td>${s.damageDealt.toFixed(1)}</td>
        </tr>
      `
      )
      .join("");
  }

  socket.on("match:ended", (info) => showMobilePodium(info, true));

  socket.on("match:returnedToLobby", (lobby) => {
    QuantumAudio.stopBeamCharge();
    updateLobbyUI(lobby);
  });

  // ==========================================================================
  // DUAL-THUMB TOUCH CONTROLS & LAPTOP / DESKTOP MOUSE + KEYBOARD CONTROLS
  // ==========================================================================
  function getCurrentMoveVector() {
    if (moveStick.active) {
      return { mx: moveStick.mx, my: moveStick.my };
    }
    let kx = 0;
    let ky = 0;
    if (keysDown.has("KeyW") || keysDown.has("ArrowUp")) ky -= 1;
    if (keysDown.has("KeyS") || keysDown.has("ArrowDown")) ky += 1;
    if (keysDown.has("KeyA") || keysDown.has("ArrowLeft")) kx -= 1;
    if (keysDown.has("KeyD") || keysDown.has("ArrowRight")) kx += 1;
    const km = Math.hypot(kx, ky);
    if (km > 0) {
      return { mx: kx / km, my: ky / km };
    }
    return { mx: 0, my: 0 };
  }

  function updateMouseWorldAimAngle() {
    if (!mouseAim.visible || !latestArenaState) return;
    const interpMe = renderer.getInterpolatedPlayer(myPlayerId);
    const me = interpMe || (latestArenaState.players || []).find((p) => p.id === myPlayerId);
    if (!me) return;
    const world = renderer.screenToWorld(mouseAim.clientX, mouseAim.clientY);
    const px = typeof me.rx === "number" ? me.rx : me.x;
    const py = typeof me.ry === "number" ? me.ry : me.y;
    aimPad.angle = Math.atan2(world.y - py, world.x - px);
  }

  function emitBeamFire() {
    const mv = getCurrentMoveVector();
    QuantumAudio.stopBeamCharge();
    aimPad.fireSeq++;
    socket.emit("player:input", {
      mx: mv.mx,
      my: mv.my,
      aiming: false,
      aimAngle: aimPad.angle,
      fireSeq: aimPad.fireSeq
    });
  }

  function emitBeamCancel() {
    const mv = getCurrentMoveVector();
    QuantumAudio.stopBeamCharge();
    aimPad.cancelSeq++;
    socket.emit("player:input", {
      mx: mv.mx,
      my: mv.my,
      aiming: false,
      aimAngle: aimPad.angle,
      cancelSeq: aimPad.cancelSeq
    });
  }

  // Prevent right-click context menu on the arena so Right-Click cleanly cancels charge
  touchZonesOverlay.addEventListener("contextmenu", (e) => {
    e.preventDefault();
  });

  // Desktop Mouse Aiming, Left-Click Charge/Fire & Right-Click Safe Cancel
  touchZonesOverlay.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    if (isTouchMode) updateControlsGuideMode(false);
    mouseAim.visible = true;
    mouseAim.clientX = e.clientX;
    mouseAim.clientY = e.clientY;
    updateMouseWorldAimAngle();
  });

  touchZonesOverlay.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "mouse") return;
    e.preventDefault();
    QuantumAudio.unlock();
    if (isTouchMode) updateControlsGuideMode(false);
    mouseAim.visible = true;
    mouseAim.clientX = e.clientX;
    mouseAim.clientY = e.clientY;
    updateMouseWorldAimAngle();

    if (e.button === 2) {
      // Right-Click cancels any active mouse/spacebar charge without spending eV
      if (mouseAim.charging || mouseAim.spaceCharging) {
        mouseAim.canceled = true;
        mouseAim.charging = false;
        mouseAim.spaceCanceled = true;
        mouseAim.spaceCharging = false;
        emitBeamCancel();
      }
      return;
    }

    if (e.button === 0) {
      mouseAim.charging = true;
      mouseAim.canceled = false;
    }
  });

  window.addEventListener("pointerup", (e) => {
    if (e.pointerType !== "mouse") return;
    if (e.button === 0 && mouseAim.charging) {
      const shouldFire = !mouseAim.canceled;
      mouseAim.charging = false;
      mouseAim.canceled = false;
      if (shouldFire) {
        updateMouseWorldAimAngle();
        emitBeamFire();
      }
    }
  });

  // Left Half: Touch Floating 360° Movement Joystick
  touchZoneLeft.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    e.preventDefault();
    QuantumAudio.unlock();
    if (!isTouchMode) updateControlsGuideMode(true);
    mouseAim.visible = false;
    touchZoneLeft.setPointerCapture(e.pointerId);
    moveStick.active = true;
    moveStick.pointerId = e.pointerId;
    moveStick.originX = e.clientX;
    moveStick.originY = e.clientY;
    moveStick.curX = e.clientX;
    moveStick.curY = e.clientY;
    moveStick.mx = 0;
    moveStick.my = 0;
  });

  touchZoneLeft.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") return;
    if (!moveStick.active || e.pointerId !== moveStick.pointerId) return;
    e.preventDefault();
    const dx = e.clientX - moveStick.originX;
    const dy = e.clientY - moveStick.originY;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(moveStick.maxRadius, dist);
    const angle = Math.atan2(dy, dx);
    moveStick.curX = moveStick.originX + Math.cos(angle) * clampedDist;
    moveStick.curY = moveStick.originY + Math.sin(angle) * clampedDist;
    moveStick.mx = dist > 4 ? (dx / Math.max(dist, moveStick.maxRadius)) : 0;
    moveStick.my = dist > 4 ? (dy / Math.max(dist, moveStick.maxRadius)) : 0;
  });

  function releaseMoveStick(e) {
    if (!moveStick.active || (e && e.pointerId !== moveStick.pointerId)) return;
    moveStick.active = false;
    moveStick.pointerId = null;
    moveStick.mx = 0;
    moveStick.my = 0;
  }
  touchZoneLeft.addEventListener("pointerup", releaseMoveStick);
  touchZoneLeft.addEventListener("pointercancel", releaseMoveStick);

  // Right Half: Touch-and-drag Aim & Charge Beam Pad
  touchZoneRight.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse") return;
    e.preventDefault();
    QuantumAudio.unlock();
    if (!isTouchMode) updateControlsGuideMode(true);
    mouseAim.visible = false;
    touchZoneRight.setPointerCapture(e.pointerId);
    aimPad.active = true;
    aimPad.pointerId = e.pointerId;
    aimPad.originX = e.clientX;
    aimPad.originY = e.clientY;
    aimPad.curX = e.clientX;
    aimPad.curY = e.clientY;
    aimPad.dist = 0;
    aimPad.canceled = false;
  });

  touchZoneRight.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") return;
    if (!aimPad.active || e.pointerId !== aimPad.pointerId) return;
    e.preventDefault();
    const dx = e.clientX - aimPad.originX;
    const dy = e.clientY - aimPad.originY;
    const dist = Math.hypot(dx, dy);
    const clampedDist = Math.min(aimPad.maxRadius, dist);
    const angle = Math.atan2(dy, dx);

    aimPad.curX = aimPad.originX + Math.cos(angle) * clampedDist;
    aimPad.curY = aimPad.originY + Math.sin(angle) * clampedDist;
    aimPad.dist = dist;

    if (dist >= aimPad.cancelRadius) {
      aimPad.angle = angle;
      aimPad.canceled = false;
    } else if (dist < aimPad.cancelRadius) {
      // Dragged back to center -> safe cancel!
      aimPad.canceled = true;
    }
  });

  function releaseAimPad(e) {
    if (!aimPad.active || (e && e.pointerId !== aimPad.pointerId)) return;
    const shouldFire = !aimPad.canceled && aimPad.dist >= aimPad.cancelRadius;
    aimPad.active = false;
    aimPad.pointerId = null;

    if (shouldFire) {
      emitBeamFire();
    } else {
      emitBeamCancel();
    }
  }
  touchZoneRight.addEventListener("pointerup", releaseAimPad);
  touchZoneRight.addEventListener("pointercancel", releaseAimPad);

  // Desktop Keyboard Controls (WASD / Arrows to glide, Spacebar to charge & fire, Esc/C to cancel, H for Controls Guide)
  window.addEventListener("keydown", (e) => {
    if (!mobileArenaScreen.classList.contains("active")) return;
    if (isTouchMode) updateControlsGuideMode(false);

    if (
      e.code === "ArrowUp" ||
      e.code === "ArrowDown" ||
      e.code === "ArrowLeft" ||
      e.code === "ArrowRight" ||
      e.code === "Space"
    ) {
      e.preventDefault();
    }

    if (e.code === "KeyH" && arenaControlsGuide) {
      arenaControlsGuide.classList.toggle("hidden");
      return;
    }

    if (e.code === "Escape" || e.code === "KeyC") {
      if (mouseAim.charging || mouseAim.spaceCharging) {
        mouseAim.canceled = true;
        mouseAim.charging = false;
        mouseAim.spaceCanceled = true;
        mouseAim.spaceCharging = false;
        emitBeamCancel();
      }
      return;
    }

    if (e.code === "Space") {
      if (!mouseAim.spaceCharging) {
        mouseAim.spaceCharging = true;
        mouseAim.spaceCanceled = false;
      }
    }

    keysDown.add(e.code);
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "Space") {
      keysDown.delete("Space");
      const shouldFire = mouseAim.spaceCharging && !mouseAim.spaceCanceled;
      mouseAim.spaceCharging = false;
      mouseAim.spaceCanceled = false;
      if (shouldFire) {
        updateMouseWorldAimAngle();
        emitBeamFire();
      }
      return;
    }
    keysDown.delete(e.code);
  });

  // Transmit 25Hz (40ms) Delta-Throttled Input Packets to Server (fireSeq/cancelSeq remain immediate)
  setInterval(() => {
    if (!mobileArenaScreen.classList.contains("active")) return;

    const mv = getCurrentMoveVector();
    if (mouseAim.visible) {
      updateMouseWorldAimAngle();
    } else if (!aimPad.active && (mv.mx !== 0 || mv.my !== 0)) {
      aimPad.angle = Math.atan2(mv.my, mv.mx);
    }

    const isAiming =
      (aimPad.active && !aimPad.canceled && aimPad.dist >= aimPad.cancelRadius) ||
      (mouseAim.charging && !mouseAim.canceled) ||
      (mouseAim.spaceCharging && !mouseAim.spaceCanceled);

    const now = Date.now();
    const changed =
      Math.abs(mv.mx - lastSentInput.mx) > 0.015 ||
      Math.abs(mv.my - lastSentInput.my) > 0.015 ||
      isAiming !== lastSentInput.aiming ||
      (isAiming && Math.abs(aimPad.angle - lastSentInput.aimAngle) > 0.025) ||
      now - lastSentInput.time >= 250;

    if (!changed) return;

    lastSentInput.mx = mv.mx;
    lastSentInput.my = mv.my;
    lastSentInput.aiming = isAiming;
    lastSentInput.aimAngle = aimPad.angle;
    lastSentInput.time = now;

    socket.emit("player:input", {
      mx: mv.mx,
      my: mv.my,
      aiming: isAiming,
      aimAngle: aimPad.angle
    });
  }, 40);

  // ==========================================================================
  // DRAW FLOATING JOYSTICK, CHARGE GAUGE & OFF-SCREEN DIRECTIONAL POINTERS
  // ==========================================================================
  function renderControlsOverlay() {
    const ctx = controlsCtx;
    const w = window.innerWidth;
    const h = window.innerHeight;

    const me =
      latestArenaState &&
      (latestArenaState.players || []).find((p) => p.id === myPlayerId);

    const isDesktopAimVisible = !!(mouseAim.visible && !isTouchMode && me && me.alive);
    const effCap =
      ((latestArenaState && latestArenaState.carriedCapEv) || 20) +
      (me && me.buff && me.buff.id === "overcharge" ? 15 : 0);
    const hasBasePointer = !!(
      me &&
      me.alive &&
      latestArenaState &&
      (me.carriedEv >= effCap * 0.75 ||
        (me.carriedEv >= 2 && me.bankedEv + me.carriedEv >= latestArenaState.targetWinEv))
    );
    const hasEventPointer = !!(
      me &&
      me.alive &&
      latestArenaState &&
      (latestArenaState.excitation || latestArenaState.storm)
    );
    const anythingActive =
      moveStick.active || aimPad.active || isDesktopAimVisible || hasBasePointer || hasEventPointer;

    if (!anythingActive) {
      if (overlayWasActive) {
        ctx.clearRect(0, 0, w, h);
        overlayWasActive = false;
      }
      return;
    }
    overlayWasActive = true;
    ctx.clearRect(0, 0, w, h);

    // 1. Left Floating Movement Joystick
    if (moveStick.active) {
      ctx.save();
      ctx.strokeStyle = "rgba(78, 242, 255, 0.45)";
      ctx.fillStyle = "rgba(8, 18, 42, 0.45)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(moveStick.originX, moveStick.originY, moveStick.maxRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#4ef2ff";
      ctx.beginPath();
      ctx.arc(moveStick.curX, moveStick.curY, 22, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 2. Right Touch-and-Drag Aim & Charge Beam Pad
    if (aimPad.active) {
      const chargeEv = me ? me.chargeEv || 1.5 : 1.5;
      const maxCharge = me ? Math.max(1.5, me.carriedEv) : 20;
      const chargeFrac = Math.min(1, chargeEv / maxCharge);
      const spec = QuantumShared.getBeamSpectrum(chargeEv);

      ctx.save();
      // Outer pad ring
      ctx.strokeStyle = aimPad.canceled ? "rgba(255, 120, 140, 0.5)" : `rgba(${spec.rgb}, 0.55)`;
      ctx.fillStyle = "rgba(8, 16, 38, 0.48)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(aimPad.originX, aimPad.originY, aimPad.maxRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Inner Safe Cancel Zone ring
      ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(aimPad.originX, aimPad.originY, aimPad.cancelRadius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Circular eV Charge Gauge around pad
      if (!aimPad.canceled && me && me.carriedEv >= 1.5) {
        ctx.strokeStyle = spec.hex;
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.arc(
          aimPad.originX,
          aimPad.originY,
          aimPad.maxRadius + 7,
          -Math.PI / 2,
          -Math.PI / 2 + chargeFrac * Math.PI * 2
        );
        ctx.stroke();
      }

      // Thumb knob
      ctx.fillStyle = aimPad.canceled ? "#ff6b81" : spec.hex;
      ctx.beginPath();
      ctx.arc(aimPad.curX, aimPad.curY, 20, 0, Math.PI * 2);
      ctx.fill();

      // Status caption above pad
      ctx.font = "800 12px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      const padLabel =
        me && me.carriedEv < 1.5
          ? "NEED ≥ 1.5 eV TO FIRE"
          : aimPad.canceled
            ? "CANCELED (NO eV SPENT)"
            : `CHARGING ${chargeEv.toFixed(1)} eV • RELEASE TO FIRE`;
      ctx.fillText(padLabel, aimPad.originX, aimPad.originY - aimPad.maxRadius - 16);
      ctx.restore();
    }

    // 2b. Desktop Quantum Crosshair Reticle at Mouse Cursor
    if (mouseAim.visible && !isTouchMode && me && me.alive) {
      const isMouseCharging =
        (mouseAim.charging && !mouseAim.canceled) ||
        (mouseAim.spaceCharging && !mouseAim.spaceCanceled);
      const chargeEv = me.chargeEv || 1.5;
      const maxCharge = Math.max(1.5, me.carriedEv || 1.5);
      const spec = QuantumShared.getBeamSpectrum(chargeEv);
      const cx = mouseAim.clientX;
      const cy = mouseAim.clientY;

      ctx.save();
      ctx.strokeStyle = isMouseCharging && me.carriedEv >= 1.5 ? spec.hex : "rgba(78, 242, 255, 0.85)";
      ctx.lineWidth = 1.8;

      // Crosshair outer ring
      ctx.beginPath();
      ctx.arc(cx, cy, 13, 0, Math.PI * 2);
      ctx.stroke();

      // Crosshair ticks
      ctx.beginPath();
      ctx.moveTo(cx - 20, cy);
      ctx.lineTo(cx - 8, cy);
      ctx.moveTo(cx + 8, cy);
      ctx.lineTo(cx + 20, cy);
      ctx.moveTo(cx, cy - 20);
      ctx.lineTo(cx, cy - 8);
      ctx.moveTo(cx, cy + 8);
      ctx.lineTo(cx, cy + 20);
      ctx.stroke();

      // Center dot
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.arc(cx, cy, 2.2, 0, Math.PI * 2);
      ctx.fill();

      // Spectral charge arc around reticle while charging (or dim low-energy hint)
      if (isMouseCharging && me.carriedEv >= 1.5) {
        const frac = Math.min(1, chargeEv / maxCharge);
        ctx.strokeStyle = spec.hex;
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(cx, cy, 19, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2);
        ctx.stroke();

        ctx.font = "800 11px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = spec.hex;
        ctx.textAlign = "center";
        ctx.fillText(`${chargeEv.toFixed(1)} eV`, cx, cy - 25);
      } else if (isMouseCharging && me.carriedEv < 1.5) {
        ctx.font = "700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillStyle = "rgba(255, 170, 185, 0.85)";
        ctx.textAlign = "center";
        ctx.fillText("NEED >= 1.5 eV", cx, cy + 28);
      }
      ctx.restore();
    }

    if (!me || !me.alive || !latestArenaState) return;

    // 3. Edge-of-Screen Arrow pointing to Home Base when Carried Energy >= 75% (or enough to win!)
    const shouldPointBase =
      me.carriedEv >= effCap * 0.75 ||
      (me.carriedEv >= 2 && me.bankedEv + me.carriedEv >= latestArenaState.targetWinEv);

    if (shouldPointBase) {
      const myBase = QuantumShared.HOME_BASES[me.slot] || QuantumShared.HOME_BASES[0];
      const distBase = Math.hypot(myBase.x - me.x, myBase.y - me.y);
      if (distBase > 180) {
        const col = QuantumShared.getColorInfo(me.colorId);
        drawEdgePointer(
          ctx,
          w,
          h,
          Math.atan2(myBase.y - me.y, myBase.x - me.x),
          col.hex,
          `HOME BASE (${Math.round(distBase)}m) • BANK eV!`
        );
      }
    }

    // 4. Off-Screen Directional Pointer for Excitation Region
    if (latestArenaState.excitation) {
      const exc = latestArenaState.excitation;
      const distExc = Math.hypot(exc.x - me.x, exc.y - me.y);
      if (distExc > 320) {
        drawEdgePointer(
          ctx,
          w,
          h,
          Math.atan2(exc.y - me.y, exc.x - me.x),
          "#c86bff",
          `⚡ EXCITATION (${Math.round(distExc)}m)`
        );
      }
    }

    // 5. Off-Screen Directional Warning Pointer for Sudden Quantum Storm
    if (latestArenaState.storm) {
      const st = latestArenaState.storm;
      const distStorm = Math.hypot(st.x - me.x, st.y - me.y);
      if (distStorm > 320) {
        drawEdgePointer(
          ctx,
          w,
          h,
          Math.atan2(st.y - me.y, st.x - me.x),
          st.phase === "active" ? "#ff3b5c" : "#ffaa2e",
          `⛈️ STORM (${Math.round(distStorm)}m)`
        );
      }
    }
  }

  function drawEdgePointer(ctx, w, h, angle, hexColor, label) {
    const cx = w * 0.5;
    const cy = h * 0.5;
    const radiusX = Math.min(w * 0.42, 280);
    const radiusY = Math.min(h * 0.36, 210);
    const px = cx + Math.cos(angle) * radiusX;
    const py = cy + Math.sin(angle) * radiusY;

    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(angle);

    ctx.fillStyle = hexColor;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(-10, -9);
    ctx.lineTo(-6, 0);
    ctx.lineTo(-10, 9);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.rotate(-angle);
    ctx.font = "800 11px Inter, -apple-system, sans-serif";
    ctx.fillStyle = hexColor;
    ctx.textAlign = "center";
    ctx.fillText(label, 0, -14);
    ctx.restore();
  }

  // Ping & FPS telemetry
  setInterval(() => {
    const t0 = Date.now();
    socket.emit("net:ping", t0, () => {
      pingMs = Date.now() - t0;
      lobbyPingBadge.textContent = `${pingMs} ms`;
      hudMobilePingFps.textContent = `${pingMs} ms • ${fpsValue} FPS`;
    });
  }, 2500);

  // 60 FPS Mobile Client Render Loop
  function animate(now) {
    const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
    lastFrameTime = now;

    fpsCount++;
    if (now - lastFpsTime >= 1000) {
      fpsValue = fpsCount;
      fpsCount = 0;
      lastFpsTime = now;
      hudMobilePingFps.textContent = `${pingMs} ms • ${fpsValue} FPS`;
    }

    if (mobileArenaScreen.classList.contains("active")) {
      if (mouseAim.visible) {
        updateMouseWorldAimAngle();
      }
      const localAim = {
        aiming:
          (aimPad.active && !aimPad.canceled && aimPad.dist >= aimPad.cancelRadius) ||
          (mouseAim.charging && !mouseAim.canceled) ||
          (mouseAim.spaceCharging && !mouseAim.spaceCanceled),
        angle: aimPad.angle
      };
      const localInput = getCurrentMoveVector();
      renderer.render(dt, latestArenaState, myPlayerId, localAim, localInput);
      renderControlsOverlay();
    }

    requestAnimationFrame(animate);
  }

  requestAnimationFrame(animate);
})();
