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
 * ONE TILE IS ONE PLAYER, AND THE GAME IS FOR TWO. So the tile (and the arrow keys) are
 * player 1, and player 2 is a keyboard (WASD) or, until somebody touches those keys, a
 * stand-in that steers it: see `bot` below. ?p2=off leaves player 2 alone; ?p2=bot keeps
 * the stand-in whatever is pressed.
 *
 * The stand-in is NOT part of the game. It reads the cartridge's RAM by the addresses in
 * labels.json (written by tools/make_web.py from the linker's own label file) and holds
 * player 2's d-pad, which is all a second person could do.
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
  const params = new URLSearchParams(location.search);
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
  // Each source (tile, keys, stand-in) holds its own set, and a button is down while any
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
  let p2 = params.get("p2") || "auto"; // auto: the stand-in until player 2's keys are touched
  function key(e, down) {
    const k = KEYS[e.code];
    if (!k) return;
    e.preventDefault();
    if (down) audio.startPlayback();
    if (k[0] === 1 && p2 === "auto") { p2 = "keys"; botRelease(); say(); }
    press(k[0], k[1], "keys", down);
  }
  addEventListener("keydown", (e) => { if (!e.repeat) key(e, true); });
  addEventListener("keyup", (e) => key(e, false));
  addEventListener("blur", () => { for (const m of held) for (const [n, s] of m) if (s.delete("keys") && !s.size) nes.buttonUp(held.indexOf(m) + 1, BTN[n]); });

  // ---- player 2's stand-in ---------------------------------------------------------------
  // Straight on unless the cell ahead is taken, and towards the nearest sardine when a turn
  // is free. It looks one cell ahead and no further, so it boxes itself in and walks into
  // bites: a sparring partner, not an opponent.
  let lab = null, T = null, BD = null;
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1], DIRN = ["Right", "Down", "Left", "Up"];
  const ram = (a) => nes.cpu.mem[a];
  function open(x, y) {
    if (x < 0 || x >= BD.w) { if (y < BD.hole_y0 || y > BD.hole_y1) return null; x = (x + BD.w) % BD.w; }
    if (y < 0 || y >= BD.h) { if (x < BD.hole_x0 || x > BD.hole_x1) return null; y = (y + BD.h) % BD.h; }
    const t = ram(lab.board + y * BD.w + x);
    const free = t === T.floor || t === T.fish_l || t === T.fish_r || (t >= T.arch1 && t < T.font);
    return free ? { x, y } : null;
  }
  function fishDistance(c) {
    let best = 99;
    for (let i = 0; i < lab.fish_n; i++) {
      if (!ram(lab.fish_on + i)) continue;
      const d = Math.abs(ram(lab.fish_x + i) - c.x) + Math.abs(ram(lab.fish_y + i) - c.y);
      if (d < best) best = d;
    }
    return best;
  }
  let botHeld = null;
  function botRelease() { if (botHeld) press(1, botHeld, "bot", false); botHeld = null; }
  function bot() {
    if (!lab || p2 === "keys" || p2 === "off") return;
    botRelease();
    if (ram(lab.state) !== 1 || ram(lab.paused) || ram(lab.bphase + 1) || ram(lab.jpos + 1)) return;
    const x = ram(lab.hx + 1), y = ram(lab.hy + 1), d = ram(lab.dir + 1);
    let pick = -1, score = 1e9;
    for (const turn of [0, 1, 3]) { // straight, then each side; never back onto the neck
      const nd = (d + turn) & 3;
      const c = open(x + DX[nd], y + DY[nd]);
      if (!c) continue;
      const s = fishDistance(c) * 2 + (turn ? 1 : 0);
      if (s < score) { score = s; pick = nd; }
    }
    if (pick >= 0 && pick !== d) { botHeld = DIRN[pick]; press(1, botHeld, "bot", true); }
  }

  function say() {
    if (!note) return;
    note.textContent = p2 === "keys" ? "Player 2: W A S D, G to hop"
      : p2 === "off" ? "Player 2 is not being steered"
      : "Player 2 is a stand-in (press W A S D to take it over)";
  }

  // ---- the loop: emulated frames at the console's rate, whatever the screen's is ---------
  let last = 0, owed = 0;
  function tick(now) {
    requestAnimationFrame(tick);
    if (!last) last = now;
    owed += (now - last) * FPS / 1000;
    last = now;
    if (owed > 4) owed = 4; // came back from a hidden tab: do not sprint to catch up
    let drew = false;
    while (owed >= 1) { owed -= 1; bot(); nes.frame(); drew = true; }
    if (drew) ctx2d.putImageData(image, 0, 0);
  }

  const v = encodeURIComponent((window.PLAYTILE_BUILD && window.PLAYTILE_BUILD.build) || Date.now());
  Promise.all([
    fetch(`rom/kotachomp-vs.nes?v=${v}`).then((r) => { if (!r.ok) throw new Error("no ROM"); return r.arrayBuffer(); }),
    fetch(`labels.json?v=${v}`).then((r) => r.json()),
  ]).then(([rom, info]) => {
    const bytes = new Uint8Array(rom);
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    nes.loadROM(s);
    lab = info.labels; T = info.tiles; BD = info.board;
    say();
    requestAnimationFrame(tick);
  }).catch((e) => { if (note) note.textContent = `Could not start: ${e.message}`; });

  window.kotachompVs = { nes, press, held, get p2() { return p2; } };
})();
