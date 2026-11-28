// HELIX DROP — a hyper-casual 3D helix-jump built on Three.js
// Pure procedural geometry. No external assets.
import * as THREE from 'three';

// ---------------------------------------------------------------- config
const CFG = {
  R: 3.25,            // platform radius
  TH: 0.5,            // platform thickness
  DY: 2.75,           // vertical spacing between platforms
  BR: 0.44,           // ball radius
  BALL_R: 1.72,       // ball distance from tower axis
  GRAV: 30,           // gravity (units/s^2)
  FALL_KICK: 4.0,     // initial downward velocity when a gap opens
  MAX_FALL: 15,       // terminal fall speed
  ROT_SENS: 0.0125,   // radians per pixel dragged
  AHEAD: 26,          // platforms kept below the ball
  TRAIL: 22,          // trail length
};

const GAP_SIZES = [1.75, 1.55, 1.36, 1.18, 1.02, 0.88, 0.76]; // descending
const RED_HW = 0.33;   // red arc half-width (radians)
const TWO_PI = Math.PI * 2;

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const norm = (a) => { a %= TWO_PI; if (a > Math.PI) a -= TWO_PI; if (a < -Math.PI) a += TWO_PI; return a; };
const angDist = (a, b) => Math.abs(norm(a - b));
const rand = (a, b) => a + Math.random() * (b - a);

// ---------------------------------------------------------------- audio
class Synth {
  constructor() { this.ctx = null; this.on = true; }
  resume() {
    if (!this.on) return;
    if (!this.ctx) { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { this.on = false; return; } }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }
  _tone(freq, dur, type = 'sine', gain = 0.08, slide = 0) {
    if (!this.on || !this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.ctx.destination); o.start(t); o.stop(t + dur + 0.02);
  }
  blip(step = 0) { this._tone(420 + step * 40, 0.09, 'triangle', 0.06, 220); }
  land() { this._tone(160, 0.12, 'square', 0.05, -40); }
  die() {
    if (!this.on || !this.ctx) return;
    this._tone(300, 0.5, 'sawtooth', 0.09, -220);
    this._tone(90, 0.6, 'square', 0.06, -40);
  }
  combo() { this._tone(660, 0.14, 'triangle', 0.07, 260); this._tone(990, 0.16, 'sine', 0.05, 200); }
}

// ---------------------------------------------------------------- game
class Game {
  constructor() {
    this.canvas = document.getElementById('c');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1020);
    this.scene.fog = new THREE.Fog(0x0b1020, 26, 62);

    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);

    // lights
    this.scene.add(new THREE.HemisphereLight(0xbfd4ff, 0x1a2140, 1.15));
    const dir = new THREE.DirectionalLight(0xffffff, 1.5);
    dir.position.set(6, 14, 8);
    this.scene.add(dir);
    const rim = new THREE.DirectionalLight(0x88aaff, 0.6);
    rim.position.set(-8, 6, -10);
    this.scene.add(rim);

    this.tower = new THREE.Group();
    this.scene.add(this.tower);

    this.buildGeometries();
    this.buildBall();
    this.buildParticles();
    this.buildStars();

    this.synth = new Synth();
    this.state = 'idle';
    this.shake = 0; this.shakeT = 0;
    this.camY = 0;
    this.time = 0;
    this.combo = 0; this.comboTimer = 0; this.bestCombo = 0;

    this.best = parseInt(localStorage.getItem('helixdrop_best') || '0', 10);

    this.bindInput();
    this.onResize();
    window.addEventListener('resize', () => this.onResize());
    document.addEventListener('visibilitychange', () => { this.last = performance.now(); });
    document.getElementById('play').addEventListener('click', () => this.start());
    document.getElementById('again').addEventListener('click', () => this.start());
    // tap anywhere on an overlay to start
    document.getElementById('overlay').addEventListener('pointerdown', (e) => { if (e.target.id !== 'play') this.start(); });
    document.getElementById('gameover').addEventListener('pointerdown', (e) => { if (e.target.id !== 'again') this.start(); });
    // mute toggle
    this.muteBtn = document.getElementById('mute');
    if (this.muteBtn) {
      this.muteBtn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        this.synth.on = !this.synth.on;
        this.muteBtn.textContent = this.synth.on ? '♪' : '∅';
        this.muteBtn.classList.toggle('off', !this.synth.on);
        if (this.synth.on) this.synth.resume();
      });
    }
    document.getElementById('obest').textContent = this.best;
    document.getElementById('best').textContent = 'BEST ' + this.best;

    this.reset();
    this.loop = this.loop.bind(this);
    this.last = performance.now();
    requestAnimationFrame(this.loop);
  }

  // -------------------------------------------------- geometry factories
  buildGeometries() {
    const { R, TH } = CFG;
    const seg = 56;
    this.geoBase = GAP_SIZES.map((g) => {
      const geo = new THREE.CylinderGeometry(R, R, TH, seg, 1, false, g / 2, TWO_PI - g);
      geo.userData = { gap: g };
      return geo;
    });
    this.geoRed = new THREE.CylinderGeometry(R * 0.995, R * 0.995, TH + 0.05, 28, 1, false, 0, RED_HW * 2);
    // inlay ring under the ball gets emissive highlight when gap is near
    this.matCache = new Map();
    this.matRed = new THREE.MeshStandardMaterial({ color: 0xff3355, emissive: 0x7a0018, roughness: 0.45, metalness: 0.1, flatShading: false });
    this.matRed.hue = -1;
  }

  matFor(hue) {
    hue = ((hue % 1) + 1) % 1;
    const key = Math.round(hue * 36);
    if (this.matCache.has(key)) return this.matCache.get(key);
    const col = new THREE.Color().setHSL(hue, 0.72, 0.55);
    const mat = new THREE.MeshStandardMaterial({
      color: col, roughness: 0.55, metalness: 0.12,
      emissive: col.clone().multiplyScalar(0.12),
    });
    this.matCache.set(key, mat);
    return mat;
  }

  buildBall() {
    const g = new THREE.SphereGeometry(CFG.BR, 28, 22);
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0x77ccff, emissiveIntensity: 0.5, roughness: 0.25, metalness: 0.2 });
    this.ball = new THREE.Mesh(g, m);
    this.ballGlow = new THREE.Sprite(new THREE.SpriteMaterial({ color: 0x7fd8ff, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.ballGlow.scale.set(3.2, 3.2, 1);
    this.scene.add(this.ballGlow);
    this.scene.add(this.ball);

    // trail (points)
    this.trailGeo = new THREE.BufferGeometry();
    this.trailPos = new Float32Array(CFG.TRAIL * 3);
    this.trailCol = new Float32Array(CFG.TRAIL * 3);
    this.trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    this.trailGeo.setAttribute('color', new THREE.BufferAttribute(this.trailCol, 3));
    this.trail = new THREE.Points(this.trailGeo, new THREE.PointsMaterial({ size: 0.34, vertexColors: true, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.trail.frustumCulled = false;
    this.scene.add(this.trail);
    this.trailHist = [];
  }

  buildParticles() {
    this.pCount = 260;
    this.pPos = new Float32Array(this.pCount * 3);
    this.pCol = new Float32Array(this.pCount * 3);
    this.pGeo = new THREE.BufferGeometry();
    this.pGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    this.pGeo.setAttribute('color', new THREE.BufferAttribute(this.pCol, 3));
    this.points = new THREE.Points(this.pGeo, new THREE.PointsMaterial({ size: 0.4, vertexColors: true, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.points.frustumCulled = false;
    this.scene.add(this.points);
    this.parts = []; // {i, vx,vy,vz, life, max, r,g,b}
    for (let i = 0; i < this.pCount; i++) this.pPos[i * 3 + 1] = -999;
  }

  buildStars() {
    const N = 520;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const c = new THREE.Color();
    for (let i = 0; i < N; i++) {
      const r = 26 + Math.random() * 70;
      const a = Math.random() * TWO_PI;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = 40 - Math.random() * 460;
      pos[i * 3 + 2] = Math.sin(a) * r;
      c.setHSL(0.55 + Math.random() * 0.12, 0.5, 0.55 + Math.random() * 0.3);
      col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.5, vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false, fog: false }));
    this.stars.frustumCulled = false;
    this.scene.add(this.stars);
  }

  // -------------------------------------------------- platform lifecycle
  acquirePlatform() {
    if (this.freeP.length) return this.freeP.pop();
    const group = new THREE.Group();
    const base = new THREE.Mesh(this.geoBase[0], this.matRed);
    group.add(base);
    group.userData.base = base;
    group.userData.reds = [];
    return group;
  }

  spawnPlatform(idx) {
    const g = this.acquirePlatform();
    const d = clamp((idx - 4) / 70, 0, 1);               // difficulty 0..1
    const deepBias = clamp((idx - 4) / 40, 0, 1);

    // gap bucket: bigger gaps early, tiny later
    const maxI = GAP_SIZES.length - 1;
    const lo = Math.min(maxI, Math.floor(deepBias * maxI * 0.9));
    const gi = lo + Math.floor(Math.random() * (maxI - lo + 1));
    const geo = this.geoBase[gi];
    const gap = GAP_SIZES[gi];
    const base = g.userData.base;
    base.geometry = geo;
    base.material = this.matFor(0.55 + idx * 0.035);
    base.rotation.y = idx === 0 ? Math.PI : Math.random() * TWO_PI;
    const gapCenter = base.rotation.y;

    // red arcs
    const reds = [];
    const wantRed = d > 0.08 ? (Math.random() < 0.30 + 0.42 * d ? 1 : 0) + (d > 0.45 && Math.random() < 0.30 ? 1 : 0) : 0;
    const minSep = gap / 2 + RED_HW + 0.22;
    for (let k = 0; k < wantRed; k++) {
      let placed = null;
      for (let t = 0; t < 12; t++) {
        const c = Math.random() * TWO_PI;
        if (angDist(c, gapCenter) < gap / 2 + RED_HW + 0.12) continue;
        let ok = true;
        for (const r of reds) if (angDist(c, r.c) < RED_HW * 2 + 0.35) { ok = false; break; }
        if (ok) { placed = c; break; }
      }
      if (placed !== null) reds.push({ c: placed, hw: RED_HW });
    }
    // render red arcs
    while (g.userData.reds.length < reds.length) {
      const m = new THREE.Mesh(this.geoRed, this.matRed);
      g.add(m); g.userData.reds.push(m);
    }
    for (let i = 0; i < g.userData.reds.length; i++) {
      const m = g.userData.reds[i];
      if (i < reds.length) { m.visible = true; m.rotation.y = reds[i].c - RED_HW; }
      else m.visible = false;
    }

    g.position.set(0, -idx * CFG.DY, 0);
    g.rotation.y = 0;
    this.tower.add(g);
    const p = { idx, group: g, base, reds, gap, gapCenter, topY: g.position.y + CFG.TH / 2 };
    this.platforms.push(p);
    return p;
  }

  releasePlatform(p) {
    this.tower.remove(p.group);
    this.freeP.push(p.group);
  }

  sliceAt(p, localAngle) {
    if (angDist(localAngle, p.gapCenter) <= p.gap / 2) return 'GAP';
    for (const r of p.reds) if (angDist(localAngle, r.c) <= r.hw) return 'RED';
    return 'SOLID';
  }

  platByIdx(idx) {
    for (let i = 0; i < this.platforms.length; i++) if (this.platforms[i].idx === idx) return this.platforms[i];
    return null;
  }

  // -------------------------------------------------- state
  reset() {
    if (this.platforms) for (const p of this.platforms) this.releasePlatform(p);
    if (!this.freeP) this.freeP = [];
    this.platforms = [];
    this.cur = 0;
    this.lastIdx = -1;
    this.score = 0;
    this.combo = 0;
    this.falling = false;
    this.vy = 0;
    this.ballY = CFG.TH / 2 + CFG.BR + 0.02;
    this.towerRot = 0; this.targetRot = 0;
    this.ball.position.set(0, this.ballY, CFG.BALL_R);
    this.ballGlow.position.copy(this.ball.position);
    this.trailHist = [];
    this.parts.length = 0;
    for (let i = 0; i < this.pCount; i++) this.pPos[i * 3 + 1] = -999;
    this.camY = this.ballY;
    this.shake = 0;
    this.deathReason = '';
    // build initial deck
    while (this.platforms.length < CFG.AHEAD) this.spawnPlatform(this.platforms.length);
    this.cur = 0;
    this.onPlat = this.platforms[0];
    this.updateHud();
  }

  start() {
    this.synth.resume();
    document.getElementById('overlay').classList.add('hidden');
    document.getElementById('gameover').classList.add('hidden');
    document.getElementById('hud').classList.remove('hidden');
    this.reset();
    this.state = 'play';
  }

  die(reason) {
    if (this.state !== 'play') return;
    this.state = 'dead';
    this.deathReason = reason;
    this.synth.die();
    this.shake = 1.1; this.shakeT = 0.55;
    const flash = document.getElementById('flash');
    flash.classList.add('on');
    setTimeout(() => { flash.classList.remove('on'); flash.classList.add('fade'); }, 40);
    setTimeout(() => flash.classList.remove('fade'), 500);
    if (navigator.vibrate) { try { navigator.vibrate([40, 40, 90]); } catch (e) {} }
    const isBest = this.score > this.best;
    if (isBest) { this.best = this.score; localStorage.setItem('helixdrop_best', String(this.best)); }
    document.getElementById('fscore').textContent = this.score;
    document.getElementById('fbest').textContent = this.best;
    document.getElementById('deathmsg').textContent = isBest ? 'YENİ REKOR!  🎉' : (reason === 'red' ? 'kırmızıya çarptın' : 'çok hızlı çakıldın');
    document.getElementById('best').textContent = 'BEST ' + this.best;
    setTimeout(() => document.getElementById('gameover').classList.remove('hidden'), 620);
  }

  // -------------------------------------------------- input
  bindInput() {
    const el = this.canvas; let down = false, lastX = 0;
    const onDown = (x) => { down = true; lastX = x; this.synth.resume(); };
    const onMove = (x) => {
      if (!down || this.state !== 'play') return;
      const dx = x - lastX; lastX = x;
      this.targetRot += dx * CFG.ROT_SENS;
    };
    const onUp = () => { down = false; };
    el.addEventListener('pointerdown', (e) => { el.setPointerCapture?.(e.pointerId); onDown(e.clientX); });
    el.addEventListener('pointermove', (e) => onMove(e.clientX));
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    el.addEventListener('pointerleave', onUp);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('keydown', (e) => {
      if (this.state !== 'play') { if (e.code === 'Space' || e.code === 'Enter') this.start(); return; }
      if (e.code === 'ArrowLeft' || e.code === 'KeyA') this.targetRot -= 0.09;
      if (e.code === 'ArrowRight' || e.code === 'KeyD') this.targetRot += 0.09;
    });
  }

  // -------------------------------------------------- fx
  burst(x, y, z, hue, n = 14, power = 5) {
    const col = new THREE.Color().setHSL(hue, 0.8, 0.6);
    for (let k = 0; k < n; k++) {
      let slot = this.parts.findIndex((p) => p.dead);
      if (slot < 0) {
        if (this.parts.length >= this.pCount) break;
        slot = this.parts.length;
        this.parts.push({ i: slot });
      }
      const a = Math.random() * TWO_PI, r = 0.2 + Math.random() * 0.4;
      const p = this.parts[slot];
      p.dead = false; p.life = 0; p.max = 0.5 + Math.random() * 0.4;
      p.vx = Math.cos(a) * power * (0.5 + Math.random());
      p.vz = Math.sin(a) * power * (0.5 + Math.random());
      p.vy = 1 + Math.random() * power * 0.7;
      p.x = x + Math.cos(a) * r; p.y = y; p.z = z + Math.sin(a) * r;
      p.r = col.r; p.g = col.g; p.b = col.b;
      const i3 = p.i * 3;
      this.pPos[i3] = p.x; this.pPos[i3 + 1] = p.y; this.pPos[i3 + 2] = p.z;
      this.pCol[i3] = p.r; this.pCol[i3 + 1] = p.g; this.pCol[i3 + 2] = p.b;
    }
  }

  updateParticles(dt) {
    let any = false;
    for (const p of this.parts) {
      if (p.dead) continue;
      any = true;
      p.life += dt;
      if (p.life >= p.max) { p.dead = true; this.pPos[p.i * 3 + 1] = -999; continue; }
      p.vy -= 22 * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      const i3 = p.i * 3, f = 1 - p.life / p.max;
      this.pPos[i3] = p.x; this.pPos[i3 + 1] = p.y; this.pPos[i3 + 2] = p.z;
      this.pCol[i3] = p.r * f; this.pCol[i3 + 1] = p.g * f; this.pCol[i3 + 2] = p.b * f;
    }
    this.pGeo.attributes.position.needsUpdate = true;
    this.pGeo.attributes.color.needsUpdate = true;
  }

  updateTrail() {
    this.trailHist.unshift({ x: this.ball.position.x, y: this.ball.position.y, z: this.ball.position.z });
    if (this.trailHist.length > CFG.TRAIL) this.trailHist.pop();
    for (let i = 0; i < CFG.TRAIL; i++) {
      const h = this.trailHist[i] || this.trailHist[this.trailHist.length - 1] || { x: 0, y: -999, z: 0 };
      const i3 = i * 3, f = 1 - i / CFG.TRAIL;
      this.trailPos[i3] = h.x; this.trailPos[i3 + 1] = h.y; this.trailPos[i3 + 2] = h.z;
      this.trailCol[i3] = 0.45 * f; this.trailCol[i3 + 1] = 0.8 * f; this.trailCol[i3 + 2] = 1.0 * f;
    }
    this.trailGeo.attributes.position.needsUpdate = true;
    this.trailGeo.attributes.color.needsUpdate = true;
  }

  // -------------------------------------------------- scoring
  addScore(n) {
    this.score += n;
    const el = document.getElementById('score');
    el.textContent = this.score;
    el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
    document.getElementById('depth').textContent = Math.round(this.score * 1);
    for (const p of this.platforms) { /* hue shift handled at spawn */ }
  }

  showCombo(txt) {
    const el = document.getElementById('combo');
    el.textContent = txt;
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
  }

  updateHud() {
    document.getElementById('score').textContent = this.score;
    document.getElementById('depth').textContent = Math.round(this.score);
    document.getElementById('best').textContent = 'BEST ' + this.best;
  }

  // -------------------------------------------------- simulation
  update(dt) {
    this.time += dt;
    // depth-based background
    const bgHue = (0.62 + this.cur * 0.006) % 1;
    this.scene.background.setHSL(bgHue, 0.42, 0.045);
    this.scene.fog.color.copy(this.scene.background);
    // fall speed ramps gently with depth
    this.fallMul = 1 + Math.min(this.cur / 200, 1) * 0.6;
    // danger arcs pulse
    this.matRed.emissiveIntensity = 0.7 + 0.4 * Math.sin(this.time * 5);
    // smooth rotation toward target (snappy)
    this.towerRot = lerp(this.towerRot, this.targetRot, 1 - Math.pow(0.00015, dt));
    this.tower.rotation.y = this.towerRot;
    const localUnderBall = norm(0 - this.towerRot);

    if (this.state === 'play') {
      if (!this.falling) {
        const s = this.sliceAt(this.onPlat, localUnderBall);
        // resting: only a gap lets you fall; red under a resting ball is harmless
        if (s === 'GAP') { this.falling = true; this.vy = -CFG.FALL_KICK; }
      }
      if (this.falling) {
        const mul = this.fallMul;
        this.vy = Math.max(-CFG.MAX_FALL * mul, this.vy - CFG.GRAV * dt);
        this.ballY += this.vy * dt;
        // resolve platforms reached
        let guard = 0;
        while (guard++ < 40) {
          const next = this.platByIdx(this.cur + 1);
          if (!next) break;
          if (this.ballY - CFG.BR <= next.topY) {
            const s = this.sliceAt(next, localUnderBall);
            if (s === 'GAP') {
              this.cur++;
              this.addScore(1);
              this.vy = Math.min(this.vy, -CFG.FALL_KICK * 1.4); // keep momentum
              this.burst(0, next.topY + 0.1, CFG.BALL_R, 0.55 + next.idx * 0.02, 10, 4);
              this.synth.blip(this.combo);
              this.registerPass();
            } else if (s === 'RED') { this.die('red'); break; }
            else {
              // land
              this.falling = false; this.vy = 0;
              this.ballY = next.topY + CFG.BR + 0.001;
              this.cur++;
              this.addScore(1);
              this.onPlat = next;
              this.synth.land();
              this.burst(0, next.topY + 0.05, CFG.BALL_R, 0.55 + next.idx * 0.02, 8, 3);
              // squash
              this.ball.scale.set(1.25, 0.7, 1.25);
              break;
            }
          } else break;
        }
      }
      // combo decay
      if (this.combo > 0) { this.comboTimer -= dt; if (this.comboTimer <= 0) this.combo = 0; }
    }

    // platforms ahead
    while (this.platforms.length && this.platforms[this.platforms.length - 1].idx < this.cur + CFG.AHEAD) {
      this.spawnPlatform(this.platforms[this.platforms.length - 1].idx + 1);
    }
    // recycle behind
    while (this.platforms.length && this.platforms[0].idx < this.cur - 7) {
      this.releasePlatform(this.platforms.shift());
    }

    // ball visual
    this.ball.position.set(this.ball.position.x, this.ballY, CFG.BALL_R);
    const sx = this.ball.scale.x, sy = this.ball.scale.y;
    this.ball.scale.set(lerp(sx, 1, 1 - Math.pow(0.001, dt)), lerp(sy, 1, 1 - Math.pow(0.001, dt)), lerp(this.ball.scale.z, 1, 1 - Math.pow(0.001, dt)));
    this.ball.rotation.x += this.vy * dt * 0.6;
    this.ballGlow.position.copy(this.ball.position);
    this.ballGlow.material.opacity = 0.35 + 0.25 * Math.sin(this.time * 6);

    this.updateTrail();
    this.updateParticles(dt);

    // camera follow
    const targetCamY = this.ballY + 7.6;
    this.camY = lerp(this.camY, targetCamY, 1 - Math.pow(0.0009, dt));
    // shake
    let shx = 0, shy = 0;
    if (this.shakeT > 0) {
      this.shakeT -= dt;
      const a = this.shake * this.shakeT * 1.6;
      shx = (Math.random() - 0.5) * a * 3;
      shy = (Math.random() - 0.5) * a * 3;
    }
    this.camera.position.set(shx, this.camY + shy, 12.6);
    this.camera.lookAt(shx * 0.5, this.ballY - 3.2, 0);
  }

  registerPass() {
    this.combo++;
    this.comboTimer = 1.5;
    if (this.combo >= 3) {
      this.showCombo(this.combo + 'x');
      this.synth.combo();
      this.bestCombo = Math.max(this.bestCombo, this.combo);
    }
    if (this.combo > 0 && this.combo % 6 === 0) {
      this.score += 3; // chain bonus
      this.showCombo(this.combo + 'x  +3');
    }
  }

  onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.camera.aspect = w / h;
    // keep the tower nicely framed on tall phones
    this.camera.fov = h > w ? 62 : 55;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  loop(now) {
    const dt = Math.min(0.033, (now - this.last) / 1000) || 0;
    this.last = now;
    this.update(dt);
    this.renderer.render(this.scene, this.camera);
    requestAnimationFrame(this.loop);
  }
}

window.addEventListener('DOMContentLoaded', () => { window.__game = new Game(); });
if (document.readyState && document.readyState !== 'loading') { /* already parsed */ window.__game = window.__game || new Game(); }
