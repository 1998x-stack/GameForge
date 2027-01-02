const COLS = 10, ROWS = 20, CELL = 30, BOARD_W = COLS * CELL, BOARD_H = ROWS * CELL;
const VIEW_W = 460, VIEW_H = 600, BOARD_X = (VIEW_W - BOARD_W) / 2, BOARD_Y = 40;
const DT = 1 / 60;

const SHAPES = {
  I: [[0,0,0,0],[1,1,1,1],[0,0,0,0],[0,0,0,0]],
  J: [[1,0,0],[1,1,1],[0,0,0]],
  L: [[0,0,1],[1,1,1],[0,0,0]],
  O: [[1,1],[1,1]],
  S: [[0,1,1],[1,1,0],[0,0,0]],
  T: [[0,1,0],[1,1,1],[0,0,0]],
  Z: [[1,1,0],[0,1,1],[0,0,0]]
};
const TYPES = ['I','J','L','O','S','T','Z'];
const COLORS = { I:'#4fd1e0', J:'#5b7cfa', L:'#f5a623', O:'#f7d94c', S:'#5fd97a', T:'#b06cf0', Z:'#f0605d' };

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function cloneGrid(g) { return g.map(r => r.slice()); }

export class OrbitalStackCore {
  constructor(seed = 20260203) { this.reset(seed); }

  reset(seed = 20260203) {
    this.seed = seed >>> 0;
    this.rngState = this.seed;
    this.rng = mulberry32(this.rngState);
    this.phase = 'menu';
    this.score = 0;
    this.lines = 0;
    this.level = 1;
    this.gameOver = false;
    this.time = 0;
    this.ticks = 0;
    this.grid = [];
    for (let r = 0; r < ROWS; r++) this.grid.push(new Array(COLS).fill(0));
    this.bag = [];
    this.active = null;
    this.gravityTimer = 0;
    this._refillBag();
  }

  _rand() {
    const v = this.rng();
    this.rngState = this.rngState;
    return v;
  }

  _refillBag() {
    const b = TYPES.slice();
    for (let i = b.length - 1; i > 0; i--) {
      const j = Math.floor(this._rand() * (i + 1));
      const t = b[i]; b[i] = b[j]; b[j] = t;
    }
    this.bag = b;
  }

  _nextType() {
    if (this.bag.length === 0) this._refillBag();
    return this.bag.shift();
  }

  _spawn() {
    const type = this._nextType();
    const shape = SHAPES[type].map(r => r.slice());
    const w = shape[0].length;
    const x = Math.floor((COLS - w) / 2);
    const y = type === 'I' ? -1 : 0;
    this.active = { type, shape, x, y };
    if (this._collides(this.active.shape, this.active.x, this.active.y)) {
      this.phase = 'gameover';
      this.gameOver = true;
      this.active = null;
      return false;
    }
    return true;
  }

  _collides(shape, px, py) {
    for (let r = 0; r < shape.length; r++) {
      for (let c = 0; c < shape[r].length; c++) {
        if (!shape[r][c]) continue;
        const gx = px + c, gy = py + r;
        if (gx < 0 || gx >= COLS || gy >= ROWS) return true;
        if (gy >= 0 && this.grid[gy][gx]) return true;
      }
    }
    return false;
  }

  _rotateCW(shape) {
    const n = shape.length;
    const out = [];
    for (let r = 0; r < n; r++) {
      out.push(new Array(n).fill(0));
      for (let c = 0; c < n; c++) out[r][c] = shape[n - 1 - c][r];
    }
    return out;
  }

  _gravityInterval() {
    return Math.max(0.06, 0.8 - (this.level - 1) * 0.07);
  }

  start() {
    if (this.phase === 'playing') return;
    this.reset(this.seed);
    this.phase = 'playing';
    this.score = 0; this.lines = 0; this.level = 1; this.gameOver = false;
    this._spawn();
  }

  restart() { this.start(); }

  moveLeft() {
    if (this.phase !== 'playing' || !this.active) return false;
    if (!this._collides(this.active.shape, this.active.x - 1, this.active.y)) { this.active.x--; return true; }
    return false;
  }

  moveRight() {
    if (this.phase !== 'playing' || !this.active) return false;
    if (!this._collides(this.active.shape, this.active.x + 1, this.active.y)) { this.active.x++; return true; }
    return false;
  }

  rotate() {
    if (this.phase !== 'playing' || !this.active) return false;
    const rot = this._rotateCW(this.active.shape);
    for (const dx of [0, -1, 1, -2, 2]) {
      if (!this._collides(rot, this.active.x + dx, this.active.y)) {
        this.active.shape = rot; this.active.x += dx; return true;
      }
    }
    return false;
  }

  softDrop() {
    if (this.phase !== 'playing' || !this.active) return false;
    if (!this._collides(this.active.shape, this.active.x, this.active.y + 1)) {
      this.active.y++; this.gravityTimer = 0; return true;
    }
    this._lock();
    return false;
  }

  hardDrop() {
    if (this.phase !== 'playing' || !this.active) return;
    let moved = 0;
    while (!this._collides(this.active.shape, this.active.x, this.active.y + 1)) { this.active.y++; moved++; }
    this.score += moved * 2;
    this._lock();
  }

  _lock() {
    const a = this.active;
    if (!a) return;
    for (let r = 0; r < a.shape.length; r++) {
      for (let c = 0; c < a.shape[r].length; c++) {
        if (!a.shape[r][c]) continue;
        const gx = a.x + c, gy = a.y + r;
        if (gy >= 0 && gy < ROWS && gx >= 0 && gx < COLS) this.grid[gy][gx] = a.type;
      }
    }
    this.active = null;
    this._clearLines();
    this.gravityTimer = 0;
    if (this.phase === 'playing') this._spawn();
  }

  _clearLines() {
    let cleared = 0;
    for (let r = ROWS - 1; r >= 0; r--) {
      if (this.grid[r].every(v => v)) {
        this.grid.splice(r, 1);
        this.grid.unshift(new Array(COLS).fill(0));
        cleared++; r++;
      }
    }
    if (cleared > 0) {
      this.lines += cleared;
      this.score += 100 * this.level * cleared;
      this.level = 1 + Math.floor(this.lines / 10);
    }
  }

  step(ticks = 1) {
    for (let i = 0; i < ticks; i++) {
      this.ticks++;
      this.time += DT;
      if (this.phase !== 'playing' || !this.active) continue;
      this.gravityTimer += DT;
      const interval = this._gravityInterval();
      while (this.gravityTimer >= interval) {
        this.gravityTimer -= interval;
        if (!this._collides(this.active.shape, this.active.x, this.active.y + 1)) {
          this.active.y++;
        } else {
          this._lock();
          break;
        }
      }
    }
  }

  observe() {
    return {
      phase: this.phase, score: this.score, lines: this.lines, level: this.level,
      activeX: this.active ? this.active.x : -1,
      activeY: this.active ? this.active.y : -1,
      activePiece: this.active ? this.active.type : '',
      lockedCells: this.grid.reduce((n, row) => n + row.filter(Boolean).length, 0),
      gameOver: this.gameOver, time: this.time
    };
  }

  snapshot() {
    return {
      seed: this.seed, rngState: this.rngState, phase: this.phase, score: this.score,
      lines: this.lines, level: this.level, gameOver: this.gameOver, time: this.time,
      ticks: this.ticks, grid: cloneGrid(this.grid), bag: this.bag.slice(),
      active: this.active ? { type: this.active.type, shape: this.active.shape.map(r => r.slice()), x: this.active.x, y: this.active.y } : null,
      gravityTimer: this.gravityTimer
    };
  }

  restore(snap) {
    if (!snap) return;
    this.seed = snap.seed;
    this.rngState = snap.rngState !== undefined && snap.rngState !== null ? snap.rngState : snap.seed;
    this.rng = mulberry32(this.rngState);
    this.phase = snap.phase; this.score = snap.score;
    this.lines = snap.lines; this.level = snap.level; this.gameOver = snap.gameOver;
    this.time = snap.time; this.ticks = snap.ticks; this.grid = cloneGrid(snap.grid);
    this.bag = snap.bag.slice();
    this.active = snap.active ? { type: snap.active.type, shape: snap.active.shape.map(r => r.slice()), x: snap.active.x, y: snap.active.y } : null;
    this.gravityTimer = snap.gravityTimer || 0;
  }
}

class OrbitalStackBrowser extends OrbitalStackCore {
  constructor() {
    super(20260203);
    this.canvas = setupCanvas('gameCanvas', VIEW_W, VIEW_H);
    this.ctx = this.canvas.getContext('2d');
    this.input = new InputManager(this.canvas);
    this.sound = typeof SoundManager === 'function' ? new SoundManager() : null;
    this.fixed = false;
    this.acc = 0;
    try {
      const q = (typeof location !== 'undefined' && location.search) || '';
      this.fixed = /[?&]fixed=1/.test(q);
    } catch (e) { this.fixed = false; }
    this.loop = new GameLoop((dt) => this._frame(dt));
  }

  _frame(dt) {
    this._handleInput();
    if (this.fixed) {
      this.acc += Math.min(dt, 0.25);
      let guard = 0;
      while (this.acc >= DT && guard < 8) { this.step(1); this.acc -= DT; guard++; }
    } else {
      this.step(1);
    }
    this._render();
    if (this.input && this.input.endFrame) this.input.endFrame();
  }

  _handleInput() {
    const inp = this.input;
    if (!inp) return;
    const jp = (k) => inp.justPressed(k);
    if (this.phase === 'menu') {
      if (jp('Space') || jp('Enter')) { this.start(); this._beep(440); }
      return;
    }
    if (this.phase === 'gameover') {
      if (jp('Enter') || jp('Space')) { this.restart(); this._beep(520); }
      return;
    }
    if (jp('ArrowLeft')) { if (this.moveLeft()) this._beep(300); }
    if (jp('ArrowRight')) { if (this.moveRight()) this._beep(320); }
    if (jp('ArrowUp')) { if (this.rotate()) this._beep(380); }
    if (jp('ArrowDown')) { this.softDrop(); }
    if (jp('Space')) { this.hardDrop(); this._beep(220); }
  }

  _beep(freq) {
    if (!this.sound) return;
    try {
      if (typeof this.sound.play === 'function') this.sound.play(freq);
      else if (typeof this.sound.beep === 'function') this.sound.beep(freq);
    } catch (e) {}
  }

  _render() {
    const ctx = this.ctx;
    ctx.fillStyle = '#0b1020';
    ctx.fillRect(0, 0, VIEW_W, VIEW_H);

    ctx.fillStyle = '#141b33';
    ctx.fillRect(BOARD_X, BOARD_Y, BOARD_W, BOARD_H);
    ctx.strokeStyle = '#2a3557';
    ctx.lineWidth = 1;
    for (let c = 1; c < COLS; c++) {
      ctx.beginPath(); ctx.moveTo(BOARD_X + c * CELL, BOARD_Y); ctx.lineTo(BOARD_X + c * CELL, BOARD_Y + BOARD_H); ctx.stroke();
    }
    for (let r = 1; r < ROWS; r++) {
      ctx.beginPath(); ctx.moveTo(BOARD_X, BOARD_Y + r * CELL); ctx.lineTo(BOARD_X + BOARD_W, BOARD_Y + r * CELL); ctx.stroke();
    }

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const t = this.grid[r][c];
        if (t) this._cell(ctx, c, r, COLORS[t] || '#888');
      }
    }

    if (this.active) {
      const a = this.active;
      const col = COLORS[a.type] || '#888';
      for (let r = 0; r < a.shape.length; r++) {
        for (let c = 0; c < a.shape[r].length; c++) {
          if (!a.shape[r][c]) continue;
          const gy = a.y + r;
          if (gy < 0) continue;
          this._cell(ctx, a.x + c, gy, col);
        }
      }
    }

    ctx.fillStyle = '#e8ecff';
    ctx.font = 'bold 18px monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('ORBITAL STACK', BOARD_X, 20);
    ctx.font = '13px monospace';
    ctx.textAlign = 'right';
    ctx.fillText('SCORE ' + this.score + '  LINES ' + this.lines + '  LV ' + this.level, BOARD_X + BOARD_W, 20);

    if (this.phase === 'menu') {
      this._overlay('ORBITAL STACK', 'Press SPACE to start');
    } else if (this.phase === 'gameover') {
      this._overlay('GAME OVER', 'Score ' + this.score + ' — Press ENTER to restart');
    }
  }

  _cell(ctx, c, r, color) {
    const x = BOARD_X + c * CELL, y = BOARD_Y + r * CELL;
    ctx.fillStyle = color;
    ctx.fillRect(x + 1, y + 1, CELL - 2, CELL - 2);
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(x + 1, y + 1, CELL - 2, 5);
  }

  _overlay(title, sub) {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(6,10,22,0.78)';
    ctx.fillRect(BOARD_X, BOARD_Y, BOARD_W, BOARD_H);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 26px monospace';
    ctx.fillText(title, VIEW_W / 2, BOARD_Y + BOARD_H / 2 - 20);
    ctx.font = '14px monospace';
    ctx.fillStyle = '#b9c4e8';
    ctx.fillText(sub, VIEW_W / 2, BOARD_Y + BOARD_H / 2 + 20, BOARD_W - 20);
  }

  startLoop() { this.loop.start(); }
  stopLoop() { this.loop.stop(); if (this.input && this.input.destroy) this.input.destroy(); }
}

let game = null;
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  game = new OrbitalStackBrowser();
  game.startLoop();
  window.__GAME_TEST__ = {
    getState: () => {
      const o = game.observe();
      return {
        phase: o.phase, score: o.score, lines: o.lines, level: o.level,
        activeX: o.activeX, activeY: o.activeY, activePiece: o.activePiece,
        lockedCells: o.lockedCells, gameOver: o.gameOver, time: o.time
      };
    },
    step: (ticks = 1) => { game.step(ticks); return window.__GAME_TEST__.getState(); }
  };
}