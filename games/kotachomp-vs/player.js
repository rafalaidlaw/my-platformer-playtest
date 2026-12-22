/*
 * Kotachomp VS in a browser: the .nes in jsnes, for playtesting.
 *
 * WHY IT LOOKS LIKE A GB STUDIO EXPORT FROM THE OUTSIDE. The playtest site's Playtile
 * layer (playtile/playtile.js there) was written for GB Studio's web export and talks to
 * three globals: `emulator`, with setJoypUp(bool) and its seven siblings and an `audio`
 * that has startPlayback() and `started`; `vm`, whose `volume` it zeroes to mute; and a
 * canvas inside #game. This page provides exactly those, so that script drives an NES
 * game unchanged and nothing on the site had to learn a second kind of player.
 *
 * ONE TILE IS ONE PLAYER. The tile (and the arrow keys) are player 1; the game's own
 * menu opens on one player, where the cartridge steers the second cat itself. Player 2's
 * keys (WASD, G to hop) are for the two-player game on a keyboard.
 */
"use strict";

var emulator = null; // the Playtile layer looks these two up by name
var vm = { volume: 1 };

(function () {
  const W = 256, H = 240, TOP = 8, SHOWN = 224; // an NTSC set hides the top and bottom rows
  const FPS = 60.0988;
  const B = jsnes.Controller;
  const BTN = { A: B.BUTTON_A, B: B.BUTTON_B, Select: B.BUTTON_SELECT, Start: B.BUTTON_START,
    Up: B.BUTTON_UP, Down: B.BUTTON_DOWN, Left: B.BUTTON_LEFT, Right: B.BUTTON_RIGHT };
  const canvas = document.getElementById("mainCanvas");
  const ctx2d = canvas.getContext("2d");
  const image = ctx2d.createImageData(W, SHOWN);
  const pixels = new Uint32Array(image.data.buffer);
  const note = document.getElementById("note");

  // ---- sound: the emulator's samples through a ring buffer -----------------------------
  const audio = {
    ctx: null, started: false, node: null,
    size: 8192, l: new Float32Array(8192), r: new Float32Array(8192), rd: 0, wr: 0,
    push(a, b) {
      this.l[this.wr] = a; this.r[this.wr] = b;
      this.wr = (this.wr + 1) & (this.size - 1);
      if (this.wr === this.rd) this.rd = (this.rd + 1) & (this.size - 1); // full: drop the oldest
    },
    startPlayback() {
      if (this.started) { if (this.ctx.state !== "running") this.ctx.resume(); return; }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.node = this.ctx.createScriptProcessor(1024, 0, 2);
      this.node.onaudioprocess = (e) => {
        const L = e.outputBuffer.getChannelData(0), R = e.outputBuffer.getChannelData(1);
        const v = vm.volume;
        for (let i = 0; i < L.length; i++) {
          if (this.rd === this.wr) { L[i] = R[i] = 0; continue; } // ran dry: silence, not a stutter
          L[i] = this.l[this.rd] * v; R[i] = this.r[this.rd] * v;
          this.rd = (this.rd + 1) & (this.size - 1);
        }
      };
      this.node.connect(this.ctx.destination);
      this.started = true;
      nes.opts.sampleRate = this.ctx.sampleRate;
      if (nes.papu && nes.papu.setSampleRate) nes.papu.setSampleRate(this.ctx.sampleRate, false);
    },
  };

  const nes = new jsnes.NES({
    onFrame(buf) {
      for (let y = 0; y < SHOWN; y++) {
        const src = (y + TOP) * W, dst = y * W;
        for (let x = 0; x < W; x++) pixels[dst + x] = 0xFF000000 | buf[src + x];
      }
    },
    onAudioSample(l, r) { if (audio.started) audio.push(l, r); },
    sampleRate: 48000,
  });

  // ---- buttons ---------------------------------------------------------------------------
  // Each source (tile, keys) holds its own set, and a button is down while any
  // source holds it: letting go on one must not release what another still has.
  const held = [new Map(), new Map()]; // per player: button -> set of sources
  function press(player, name, source, down) {
    const m = held[player];
    let s = m.get(name);
    if (!s) m.set(name, (s = new Set()));
    const was = s.size > 0;
    if (down) s.add(source); else s.delete(source);
    if ((s.size > 0) === was) return;
    if (s.size) nes.buttonDown(player + 1, BTN[name]); else nes.buttonUp(player + 1, BTN[name]);
  }
  const joyp = (name) => (down) => press(0, name, "tile", !!down);
  emulator = {
    audio,
    setJoypUp: joyp("Up"), setJoypDown: joyp("Down"), setJoypLeft: joyp("Left"), setJoypRight: joyp("Right"),
    setJoypA: joyp("A"), setJoypB: joyp("B"), setJoypStart: joyp("Start"), setJoypSelect: joyp("Select"),
  };

  const KEYS = {
    ArrowUp: [0, "Up"], ArrowDown: [0, "Down"], ArrowLeft: [0, "Left"], ArrowRight: [0, "Right"],
    KeyX: [0, "A"], KeyZ: [0, "B"], Enter: [0, "Start"], ShiftRight: [0, "Select"],
    KeyW: [1, "Up"], KeyS: [1, "Down"], KeyA: [1, "Left"], KeyD: [1, "Right"],
    KeyG: [1, "A"], KeyF: [1, "B"],
  };
  function key(e, down) {
    const k = KEYS[e.code];
    if (!k) return;
    e.preventDefault();
    if (down) audio.startPlayback();
    press(k[0], k[1], "keys", down);
  }
  addEventListener("keydown", (e) => { if (!e.repeat) key(e, true); });
  addEventListener("keyup", (e) => key(e, false));
  addEventListener("blur", () => { for (const m of held) for (const [n, s] of m) if (s.delete("keys") && !s.size) nes.buttonUp(held.indexOf(m) + 1, BTN[n]); });

  // ---- the loop: emulated frames at the console's rate, whatever the screen's is ---------
  let last = 0, owed = 0;
  function tick(now) {
    requestAnimationFrame(tick);
    if (!last) last = now;
    owed += (now - last) * FPS / 1000;
    last = now;
    if (owed > 4) owed = 4; // came back from a hidden tab: do not sprint to catch up
    let drew = false;
    while (owed >= 1) { owed -= 1; nes.frame(); drew = true; }
    if (drew) ctx2d.putImageData(image, 0, 0);
  }

  const v = encodeURIComponent((window.PLAYTILE_BUILD && window.PLAYTILE_BUILD.build) || Date.now());
  fetch(`rom/kotachomp-vs.nes?v=${v}`).then((r) => { if (!r.ok) throw new Error("no ROM"); return r.arrayBuffer(); }).then((rom) => {
    const bytes = new Uint8Array(rom);
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    nes.loadROM(s);
    if (note) note.textContent = "Up / Down chooses 1 or 2 players. Player 2: W A S D, G to hop";
    requestAnimationFrame(tick);
  }).catch((e) => { if (note) note.textContent = `Could not start: ${e.message}`; });

  window.kotachompVs = { nes, press, held };
})();
