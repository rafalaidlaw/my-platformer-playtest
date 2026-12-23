/*
 * Kotachomp VS in a browser: the .nes in jsnes, for playtesting and for itch.io.
 *
 * WHY IT LOOKS LIKE A GB STUDIO EXPORT FROM THE OUTSIDE. The playtest site's Playtile
 * layer (playtile/playtile.js there) was written for GB Studio's web export and talks to
 * three globals: `emulator`, with setJoypUp(bool) and its seven siblings and an `audio`
 * that has startPlayback() and `started`; `vm`, whose `volume` it zeroes to mute; and a
 * canvas inside #game. This page provides exactly those, so that script drives an NES
 * game unchanged and nothing on the site had to learn a second kind of player.
 *
 * THE CONTROLS ARE GB STUDIO'S WEB BUILD'S, key for key (its script.js): arrows or WASD,
 * Alt / Z / J for A, Ctrl / K / X for B, Enter for Start, Shift for Select, its
 * on-screen pad on a touch screen and its gamepad mapping. Its
 * rewind and palette keys have no counterpart here.
 * TWO PLAYERS SHARE THAT SET, because a Game Boy page never had to seat two: in a
 * two-player round the left half (WASD, Z, X) is player 2 and the rest stays player 1.
 * The page knows which round it is by the game's own `cpu` and `state`, at the addresses
 * tools/make_web.py takes from the linker's labels. In the menus the game listens to
 * both pads alike, so the split only matters while playing.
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
        // Samples only ever pile up - a hitch, a phone that held the sound back - and what has
        // piled up is delay: 170 ms of it, for the rest of the session. Past 85 it is cut to 50.
        if (((this.wr - this.rd) & (this.size - 1)) > this.ctx.sampleRate * 0.085) {
          this.rd = (this.wr - Math.round(this.ctx.sampleRate * 0.05) + this.size) & (this.size - 1);
        }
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
    arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right",
    w: "Up", s: "Down", a: "Left", d: "Right",
    alt: "A", z: "A", j: "A", control: "B", x: "B", k: "B", enter: "Start", shift: "Select",
  };
  const LEFT_HALF = "wasdzx";
  const RAM = window.KOTA_RAM || {};
  const twoUp = () => nes.cpu.mem[RAM.state] === 1 && nes.cpu.mem[RAM.cpu] === 0;
  // What each physical key is holding. It is let go of by where it is and not by what it
  // types: a round can end, or Shift go down, while it is held.
  const down = new Map();
  function keyDown(e) {
    const k = e.key.toLowerCase();
    if (k === "w" && (e.metaKey || e.ctrlKey)) return; // the browser's own close-tab
    const name = KEYS[k];
    if (!name && k !== " ") return;
    e.preventDefault();
    showPad(false);
    audio.startPlayback();
    if (e.repeat || down.has(e.code)) return;
    if (!name) return; // Space: only kept from scrolling the page
    const player = LEFT_HALF.includes(k) && twoUp() ? 1 : 0;
    down.set(e.code, [player, name]);
    press(player, name, e.code, true);
  }
  function letGo(code) {
    const d = down.get(code);
    if (!d) return false;
    down.delete(code);
    press(d[0], d[1], code, false);
    return true;
  }
  addEventListener("keydown", keyDown);
  addEventListener("keyup", (e) => { if (letGo(e.code)) e.preventDefault(); });
  addEventListener("blur", () => { for (const code of [...down.keys()]) letGo(code); });
  // an itch.io page holds the game in a frame, which hears no key until it is clicked
  addEventListener("pointerdown", () => { window.focus(); audio.startPlayback(); });

  // ---- the on-screen pad: GB Studio's, shown once the screen is touched ------------------
  const pad = document.getElementById("controller");
  function showPad(on) { pad.style.display = on ? "block" : "none"; }
  showPad("ontouchstart" in document.documentElement);
  addEventListener("touchstart", () => showPad(true));
  addEventListener("touchend", () => audio.startPlayback()); // where iOS lets sound begin
  for (const [id, name] of [["a", "A"], ["b", "B"], ["start", "Start"], ["select", "Select"]]) {
    const el = document.getElementById(`controller_${id}`);
    const set = (on) => (e) => { press(0, name, "pad", on); el.classList.toggle("btnPressed", on); e.preventDefault(); };
    el.addEventListener("touchstart", set(true));
    el.addEventListener("touchend", set(false));
    el.addEventListener("touchcancel", set(false));
  }
  const dpad = document.getElementById("controller_dpad");
  function steer(want) { for (const n of ["Up", "Down", "Left", "Right"]) press(0, n, "pad", n === want); }
  function dpadTouch(e) {
    const r = dpad.getBoundingClientRect(), t = e.targetTouches[0];
    const x = (2 * (t.clientX - r.left)) / r.width - 1, y = (2 * (t.clientY - r.top)) / r.height - 1;
    const far = Math.max(Math.abs(x), Math.abs(y));
    if (far > 0.1) steer(Math.abs(x) > Math.abs(y) ? (x < 0 ? "Left" : "Right") : (y < 0 ? "Up" : "Down"));
    else steer(null);
    e.preventDefault();
  }
  dpad.addEventListener("touchstart", dpadTouch);
  dpad.addEventListener("touchmove", dpadTouch);
  for (const t of ["touchend", "touchcancel"]) dpad.addEventListener(t, (e) => { steer(null); e.preventDefault(); });

  // ---- gamepads: GB Studio's two mappings; the first is player 1, the second player 2 ----
  const STANDARD = { B: 0, A: 1, Select: 8, Start: 9, Up: 12, Down: 13, Left: 14, Right: 15 };
  const OTHER = { A: 0, B: 1, Select: 2, Start: 3 };
  function gamepads() {
    const all = navigator.getGamepads ? [...navigator.getGamepads()].filter((g) => g && g.connected &&
      (g.mapping === "standard" || (g.axes.length >= 2 && g.buttons.length >= 4))) : [];
    for (let p = 0; p < 2; p++) {
      const g = all[p], std = g && g.mapping === "standard", map = std ? STANDARD : OTHER;
      for (const name in BTN) {
        let on = false;
        if (g && name in map) on = !!(g.buttons[map[name]] && g.buttons[map[name]].pressed);
        else if (g) on = { Left: g.axes[0] < -0.5, Right: g.axes[0] > 0.5, Up: g.axes[1] < -0.5, Down: g.axes[1] > 0.5 }[name];
        press(p, name, "gamepad", on);
      }
    }
  }

  // ---- Game Genie: ?gg=CODE,CODE patches the ROM as it loads (tools/genie.js makes codes) ----
  function genie(rom, list) {
    const done = [];
    for (const code of (list || "").toUpperCase().split(/[ ,+]+/)) {
      const n = [...code].map((c) => "APZLGITYEOXUKSVN".indexOf(c)), long = n.length === 8;
      if ((n.length !== 6 && !long) || n.includes(-1)) continue;
      const a = ((n[3] & 7) << 12) | ((n[5] & 7) << 8) | ((n[4] & 8) << 8) | ((n[2] & 7) << 4) | ((n[1] & 8) << 4) | (n[4] & 7) | (n[3] & 8);
      const v = ((n[1] & 7) << 4) | ((n[0] & 8) << 4) | (n[0] & 7) | (n[long ? 7 : 5] & 8);
      const was = ((n[7] & 7) << 4) | ((n[6] & 8) << 4) | (n[6] & 7) | (n[5] & 8);
      for (const bank of a >= 0x4000 ? [3] : [0, 1, 2]) {
        const at = 16 + bank * 0x4000 + (a & 0x3FFF);
        if (!long || rom[at] === was) rom[at] = v;
      }
      done.push(code);
    }
    return done;
  }

  // ---- the loop: emulated frames at the console's rate, whatever the screen's is ---------
  let last = 0, owed = 0;
  function tick(now) {
    requestAnimationFrame(tick);
    if (!last) last = now;
    owed += (now - last) * FPS / 1000;
    last = now;
    if (owed > 4) owed = 4; // came back from a hidden tab: do not sprint to catch up
    gamepads();
    let drew = false;
    while (owed >= 1) { owed -= 1; nes.frame(); drew = true; }
    if (drew) ctx2d.putImageData(image, 0, 0);
  }

  const v = encodeURIComponent((window.PLAYTILE_BUILD && window.PLAYTILE_BUILD.build) || Date.now());
  fetch(`rom/kotachomp-vs.nes?v=${v}`).then((r) => { if (!r.ok) throw new Error("no ROM"); return r.arrayBuffer(); }).then((rom) => {
    const bytes = new Uint8Array(rom);
    const cheats = genie(bytes, new URLSearchParams(location.search).get("gg"));
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    nes.loadROM(s);
    if (note) note.textContent = cheats.length ? `Game Genie: ${cheats.join(" ")}` : "Arrows or WASD to turn, Z or J to hop, X or K to lick, Enter to start and pause";
    requestAnimationFrame(tick);
  }).catch((e) => { if (note) note.textContent = `Could not start: ${e.message}`; });

  window.kotachompVs = { nes, press, held, genie };
})();
