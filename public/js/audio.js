/* ============================================================================
 * Photon Arena — Procedural Web Audio API Sound Synthesizer (Zero Dependencies)
 * Supports automatic iOS/Android first-tap unlock, Mute toggle, and Smart Split
 * between Host Spectator View (arena-wide SFX) and Mobile Controller (player SFX)
 * ============================================================================ */
(function (global) {
  "use strict";

  let ctx = null;
  let masterGain = null;
  let chargeOsc = null;
  let chargeGain = null;
  let unlocked = false;
  let muted = localStorage.getItem("photon_arena_muted") === "true";
  let bankArpIndex = 0;

  function ensureContext() {
    if (!ctx) {
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return null;
      ctx = new AudioCtx();
      masterGain = ctx.createGain();
      masterGain.gain.value = muted ? 0 : 0.42;
      masterGain.connect(ctx.destination);
    }
    if (ctx && ctx.state === "suspended") {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function unlockAudio() {
    const c = ensureContext();
    if (!c || unlocked) return;
    try {
      const buf = c.createBuffer(1, 1, 22050);
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(c.destination);
      src.start(0);
      unlocked = true;
    } catch (_e) {}
  }

  ["pointerdown", "touchstart", "mousedown", "click", "keydown"].forEach((evt) => {
    global.addEventListener(evt, unlockAudio, { passive: true });
  });

  function setMuted(val) {
    muted = Boolean(val);
    localStorage.setItem("photon_arena_muted", String(muted));
    if (masterGain && ctx) {
      masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, ctx.currentTime, 0.02);
    }
    if (muted) {
      updateChargeHum(false);
    }
    return muted;
  }

  function toggleMute() {
    unlockAudio();
    return setMuted(!muted);
  }

  function isMuted() {
    return muted;
  }

  function playTone(freqStart, freqEnd, duration, type = "sine", gainVal = 0.25, delay = 0) {
    if (muted) return;
    const c = ensureContext();
    if (!c) return;
    const now = c.currentTime + delay;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freqStart), now);
    if (freqEnd && freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
    }
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(gainVal, now + Math.min(0.015, duration * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0008, now + duration);
    osc.connect(g);
    g.connect(masterGain);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  // 1. Photon Pickup: Pitch-mapped crystalline chime scaled to photon energy (1.8 eV -> 3.4 eV)
  function playPickup(ev = 1.8) {
    const norm = Math.max(0, Math.min(1, (ev - 1.8) / 1.6));
    const baseFreq = 520 + norm * 660;
    playTone(baseFreq, baseFreq * 1.25, 0.14, "sine", 0.24, 0);
    playTone(baseFreq * 1.5, baseFreq * 2.0, 0.16, "triangle", 0.14, 0.03);
  }

  // 2. Base Banking: Rapid ascending harmonic arpeggio as carried energy streams into Home Base
  const ARP_RATIOS = [1, 1.25, 1.5, 1.875, 2.0, 2.5];
  function playBankTick(bankedEv = 0) {
    const ratio = ARP_RATIOS[bankArpIndex % ARP_RATIOS.length];
    bankArpIndex++;
    const root = 380 + Math.min(320, bankedEv * 2.2);
    playTone(root * ratio, root * ratio * 1.12, 0.11, "triangle", 0.2, 0);
  }

  // 3. Beam Charging: Smooth rising synth hum sweeping up in frequency with chargeEv
  function updateChargeHum(active, chargeEv = 1.5, maxCap = 20) {
    if (muted || !active) {
      if (chargeGain && ctx) {
        try {
          chargeGain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.03);
        } catch (_e) {}
      }
      return;
    }
    const c = ensureContext();
    if (!c) return;
    if (!chargeOsc) {
      chargeOsc = c.createOscillator();
      chargeGain = c.createGain();
      chargeOsc.type = "sawtooth";
      chargeGain.gain.value = 0.0001;

      const filter = c.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = 1100;

      chargeOsc.connect(filter);
      filter.connect(chargeGain);
      chargeGain.connect(masterGain);
      chargeOsc.start();
    }
    const frac = Math.max(0, Math.min(1, chargeEv / Math.max(5, maxCap)));
    const targetFreq = 160 + frac * 520;
    chargeOsc.frequency.setTargetAtTime(targetFreq, c.currentTime, 0.04);
    chargeGain.gain.setTargetAtTime(0.09 + frac * 0.08, c.currentTime, 0.04);
  }

  // 4. Beam Fire: Crisp high-energy laser blast scaled with charged eV
  function playBeamFire(ev = 2.0) {
    updateChargeHum(false);
    const power = Math.max(0, Math.min(1, (ev - 1.5) / 16));
    const startFreq = 920 + power * 680;
    const endFreq = 140 - power * 50;
    const dur = 0.19 + power * 0.12;
    playTone(startFreq, endFreq, dur, "sawtooth", 0.3 + power * 0.15, 0);
    playTone(startFreq * 1.4, 240, dur * 0.8, "square", 0.16, 0.01);
  }

  // 5. Hit & Shield Deflect
  function playHit(ev = 2.0) {
    const intensity = Math.min(1, ev / 10);
    playTone(240 + intensity * 120, 58, 0.16, "sawtooth", 0.34, 0);
    playTone(130, 42, 0.18, "triangle", 0.32, 0.01);
  }

  function playShieldDeflect() {
    playTone(1250, 1880, 0.12, "triangle", 0.26, 0);
    playTone(1880, 960, 0.16, "sine", 0.22, 0.04);
  }

  // 6. Elimination & Respawn
  function playElimination() {
    updateChargeHum(false);
    playTone(480, 55, 0.42, "sawtooth", 0.38, 0);
    playTone(320, 42, 0.46, "square", 0.25, 0.04);
    playTone(740, 110, 0.32, "triangle", 0.22, 0.08);
  }

  function playRespawn() {
    playTone(260, 520, 0.18, "sine", 0.22, 0);
    playTone(390, 780, 0.22, "triangle", 0.24, 0.07);
    playTone(520, 1040, 0.26, "sine", 0.22, 0.14);
  }

  // 7. Power-Up Collected: Bright upward synth chord shimmer
  function playPowerUp() {
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((n, idx) => {
      playTone(n, n * 1.06, 0.22, "triangle", 0.22, idx * 0.045);
    });
  }

  // 8. Excitation Region Alert & Burst
  function playExcitationAlert() {
    playTone(580, 860, 0.22, "sine", 0.24, 0);
    playTone(580, 860, 0.22, "sine", 0.24, 0.26);
  }

  function playExcitationBurst() {
    playTone(220, 880, 0.35, "triangle", 0.28, 0);
    playTone(440, 1320, 0.38, "sine", 0.22, 0.05);
  }

  // 9. Lobby & Match Cues
  function playUiClick() {
    playTone(680, 880, 0.06, "sine", 0.18, 0);
  }

  function playCountdown(count) {
    if (count > 0) {
      playTone(520, 520, 0.14, "triangle", 0.28, 0);
    } else {
      playTone(784, 1046.5, 0.32, "triangle", 0.34, 0);
      playTone(1046.5, 1318.5, 0.34, "sine", 0.26, 0.04);
    }
  }

  function playTimerTick(seconds) {
    const urgent = seconds <= 5;
    playTone(urgent ? 880 : 660, urgent ? 940 : 660, 0.08, "sine", urgent ? 0.26 : 0.18, 0);
  }

  function playVictory() {
    updateChargeHum(false);
    const fanfare = [
      { f: 523.25, d: 0.16, t: 0 },
      { f: 659.25, d: 0.16, t: 0.14 },
      { f: 783.99, d: 0.18, t: 0.28 },
      { f: 1046.5, d: 0.45, t: 0.44 }
    ];
    fanfare.forEach((n) => {
      playTone(n.f, n.f * 1.02, n.d, "triangle", 0.3, n.t);
      playTone(n.f * 0.5, n.f * 0.5, n.d, "sine", 0.2, n.t);
    });
  }

  // Sudden Quantum Storm warning siren
  function playStormAlert() {
    if (!canPlay()) return;
    const now = ctx.currentTime;
    [0, 0.28, 0.56].forEach((offset) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const t0 = now + offset;
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(280, t0);
      osc.frequency.exponentialRampToValueAtTime(520, t0 + 0.12);
      osc.frequency.exponentialRampToValueAtTime(240, t0 + 0.24);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.18, t0 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.25);
      osc.connect(gain);
      gain.connect(masterGain);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    });
  }

  // Periodic ionizing zap when taking storm damage
  function playStormZap() {
    if (!canPlay()) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.11);
    gain.gain.setValueAtTime(0.19, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(gain);
    gain.connect(masterGain);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  // Crisp crystalline ping when a Ricochet Photon beam bounces off an octagon wall
  function playRicochetBounce() {
    if (!canPlay()) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(1180, now);
    osc.frequency.exponentialRampToValueAtTime(1820, now + 0.09);
    gain.gain.setValueAtTime(0.20, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);
    osc.connect(gain);
    gain.connect(masterGain);
    osc.start(now);
    osc.stop(now + 0.12);
  }

  // Subtle swirling whoosh cue when firing a Tornado Bullet
  function playTornadoWhoosh() {
    if (!canPlay()) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(180, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.16);
    osc.frequency.exponentialRampToValueAtTime(140, now + 0.34);

    filter.type = "bandpass";
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(1100, now + 0.18);
    filter.Q.value = 3.2;

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.22, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(masterGain);
    osc.start(now);
    osc.stop(now + 0.36);
  }

  // Smart Audio Split Processor for server sfxQueue
  function processServerSfx(sfxList, role = "host", myPlayerId = null) {
    if (!Array.isArray(sfxList) || sfxList.length === 0) return;
    const isHost = role === "host";

    sfxList.forEach((ev) => {
      const involvesMe =
        myPlayerId &&
        (ev.playerId === myPlayerId || ev.attackerId === myPlayerId || ev.shooterId === myPlayerId);

      switch (ev.type) {
        case "photon_pickup":
        case "pickup":
          if (isHost || ev.playerId === myPlayerId) playPickup(ev.ev);
          break;
        case "base_bank":
        case "bank_tick":
          if (isHost || ev.playerId === myPlayerId) playBankTick(ev.bankedEv);
          break;
        case "beam_fire":
          if (isHost || ev.playerId === myPlayerId) playBeamFire(ev.ev);
          break;
        case "tornado_fire":
          if (isHost || ev.playerId === myPlayerId) {
            playBeamFire(ev.ev);
            playTornadoWhoosh();
          }
          break;
        case "beam_hit":
        case "hit":
          if (isHost || involvesMe) playHit(ev.dmg || ev.ev);
          break;
        case "shield_deflect":
          if (isHost || involvesMe) playShieldDeflect();
          break;
        case "ricochet_bounce":
          if (isHost || involvesMe) playRicochetBounce();
          break;
        case "storm_alert":
        case "storm_active":
          playStormAlert();
          break;
        case "storm_hit":
          if (isHost || ev.playerId === myPlayerId) playStormZap();
          break;
        case "player_eliminated":
        case "elimination":
          if (isHost || involvesMe) playElimination();
          break;
        case "player_respawn":
        case "respawn":
          if (isHost || ev.playerId === myPlayerId) playRespawn();
          break;
        case "powerup_pickup":
        case "powerup":
          if (isHost || ev.playerId === myPlayerId) playPowerUp();
          break;
        case "excitation_alert":
          playExcitationAlert();
          break;
        case "excitation_burst":
          playExcitationBurst();
          break;
        case "timer_tick":
          playTimerTick(ev.sec || ev.seconds);
          break;
        case "match_victory":
          playVictory();
          break;
        default:
          break;
      }
    });
  }

  global.QuantumAudio = {
    unlock: unlockAudio,
    unlockAudio,
    toggleMute,
    setMuted,
    isMuted,
    playPickup,
    playPhotonPickup: playPickup,
    playBankTick,
    playBaseBank: playBankTick,
    updateChargeHum,
    updateBeamCharge: updateChargeHum,
    stopBeamCharge: () => updateChargeHum(false, 0, 20),
    playBeamFire,
    playHit,
    playBeamHit: playHit,
    playShieldDeflect,
    playRicochetBounce,
    playStormAlert,
    playStormZap,
    playStormTick: playStormZap,
    playTornadoWhoosh,
    playElimination,
    playRespawn,
    playPowerUp,
    playExcitationAlert,
    playExcitationBurst,
    playUiClick,
    playCountdown,
    playCountdownBeep: playCountdown,
    playTimerTick,
    playVictory,
    playVictoryFanfare: playVictory,
    processServerSfx,
    processArenaSfx: processServerSfx
  };
})(window);
