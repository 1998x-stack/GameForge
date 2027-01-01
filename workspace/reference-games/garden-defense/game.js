// Garden Defense — lane defense prototype built on utils.js primitives.
// Design: 900x800 canvas, 5 rows x 9 columns lawn, click-to-place plants.
// Deterministic: all spawns use the seeded RNG in this file; no external assets.
// The simulation core (GARDEN/PLANTS/.../GardenCore) is DOM-free so Node
// harnesses can import this module and step it directly. GardenDefense adds
// rendering, input and the optional fixed-timestep accumulator (`?fixed=1`).

const GARDEN = Object.freeze({
  DESIGN_W: 900,
  DESIGN_H: 800,
  HUD_H: 140,
  COLS: 9,
  ROWS: 5,
  CELL: 96,
  LAWN_X: 18,
  LAWN_Y: 140,
  LAWN_W: 864,
  LAWN_H: 480,
  CARD_W: 190,
  CARD_H: 110,
  CARD_GAP: 30,
  CARD_Y: 650,
  START_SUN: 150,
  SEED: 20260101,
  FIXED_DT: 1 / 60,
});

const PLANTS = Object.freeze([
  Object.freeze({ id: 'sunflower', label: 'Sunflower', cost: 50, hp: 60, color: '#f2c14e' }),
  Object.freeze({ id: 'peashooter', label: 'Peashooter', cost: 100, hp: 70, color: '#63c96b' }),
  Object.freeze({ id: 'wallnut', label: 'Wall-nut', cost: 50, hp: 420, color: '#c78d4d' }),
]);

const ZOMBIES = Object.freeze({
  walker: Object.freeze({ hp: 80, speed: 15, dps: 22, color: '#8fa37a' }),
  cone: Object.freeze({ hp: 150, speed: 12, dps: 26, color: '#7d9169' }),
});

const RULES = Object.freeze({
  SUNFLOWER_FIRST: 5,
  SUNFLOWER_PERIOD: 9,
  SUNFLOWER_YIELD: 25,
  SKY_TIMER: 12,
  SPAWN_FIRST: 8,
  SPAWN_BASE: 9,
  SPAWN_MIN: 3.5,
  SPAWN_LEVEL_STEP: 0.5,
  PEA_SPEED: 340,
  PEA_DAMAGE: 20,
  PEA_HALF_WIDTH: 24,
  PEA_MARGIN: 60,
  PEA_SHOOT_PERIOD: 1.5,
  PEA_OFFSET_X: 26,
  PEA_OFFSET_Y: -10,
  PEA_TARGET_BEHIND: 12,
  ENEMY_BLOCK_RANGE: 46,
  ENEMY_LEAK_X: -18,
  SPAWN_RIGHT_OFFSET: 34,
  KILL_SCORE: 20,
  PLACE_SCORE: 5,
  WAVE_SIZE: 4,
  LEVEL_SIZE: 5,
  CONE_BASE_CHANCE: 0.12,
  CONE_LEVEL_CHANCE: 0.08,
  CONE_MAX_CHANCE: 0.45,
});

// Rendering aliases for the constants the draw code was written against.
const {
  DESIGN_W, DESIGN_H, HUD_H, COLS, ROWS, CELL, LAWN_X, LAWN_Y, LAWN_W, LAWN_H,
  CARD_W, CARD_H, CARD_GAP, CARD_Y, START_SUN, SEED: GAME_SEED,
} = GARDEN;

function roundRect(ctx, x, y, w, h, r) {
    const radius = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
}

function cellCenter(row, col) {
  return {
    x: GARDEN.LAWN_X + col * GARDEN.CELL + GARDEN.CELL / 2,
    y: GARDEN.LAWN_Y + row * GARDEN.CELL + GARDEN.CELL / 2,
  };
}

function cardRect(index) {
  return {
    x: GARDEN.LAWN_X + index * (GARDEN.CARD_W + GARDEN.CARD_GAP),
    y: GARDEN.CARD_Y,
    w: GARDEN.CARD_W,
    h: GARDEN.CARD_H,
  };
}

/** Same LCG-style generator as workspace/lib/utils.js SeededRandom. */
class GardenRandom {
  constructor(seed = GARDEN.SEED) {
    this.seed = seed;
    this.state = seed;
  }
  next() {
    let t = (this.state += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min, max) {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  reset() {
    this.state = this.seed;
  }
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

class GardenCore {
  constructor(seed = GARDEN.SEED) {
    this.seed = seed;
    this.rng = new GardenRandom(seed);
    this.reset(seed);
  }

  reset(seed = this.seed) {
    this.seed = seed;
    this.rng.seed = seed;
    this.rng.reset();
    this.state = 'playing';
    this.level = 1;
    this.sun = GARDEN.START_SUN;
    this.score = 0;
    this.wave = 0;
    this.kills = 0;
    this.time = 0;
    this.selected = 0;
    this.plantsPlaced = 0;
    this.gameOver = false;
    this.plants = [];
    this.enemies = [];
    this.peas = [];
    this.effects = [];
    this.spawnTimer = RULES.SPAWN_FIRST;
    this.skyTimer = 6;
    this.bestScore = this.bestScore ?? 0;
    this.highScore = this.highScore ?? 0;
  }

  cellAt(x, y) {
    if (x < GARDEN.LAWN_X || x >= GARDEN.LAWN_X + GARDEN.LAWN_W) return null;
    if (y < GARDEN.LAWN_Y || y >= GARDEN.LAWN_Y + GARDEN.LAWN_H) return null;
    return {
      col: Math.floor((x - GARDEN.LAWN_X) / GARDEN.CELL),
      row: Math.floor((y - GARDEN.LAWN_Y) / GARDEN.CELL),
    };
  }

  /** Mirrors the canvas click handler (card select, then tile place). */
  click(x, y) {
    if (this.gameOver) return false;
    if (y >= GARDEN.CARD_Y && y <= GARDEN.CARD_Y + GARDEN.CARD_H) {
      const index = Math.floor((x - GARDEN.LAWN_X) / (GARDEN.CARD_W + GARDEN.CARD_GAP));
      if (index >= 0 && index < PLANTS.length) {
        const offset = x - GARDEN.LAWN_X - index * (GARDEN.CARD_W + GARDEN.CARD_GAP);
        if (offset >= 0 && offset <= GARDEN.CARD_W) {
          this.selected = index;
          return true;
        }
      }
      return false;
    }
    const cell = this.cellAt(x, y);
    if (cell) return this.place(cell.row, cell.col);
    return false;
  }

  place(row, col) {
    if (this.gameOver) return false;
    const plant = PLANTS[this.selected];
    if (!plant) return false;
    if (this.sun < plant.cost) return false;
    if (this.plants.some((item) => item.row === row && item.col === col)) return false;
    this.sun -= plant.cost;
    this.plants.push({
      type: plant.id, row, col, hp: plant.hp, maxHp: plant.hp,
      timer: plant.id === 'sunflower' ? RULES.SUNFLOWER_FIRST : 0, flash: 0,
    });
    this.plantsPlaced += 1;
    this.score += RULES.PLACE_SCORE;
    return true;
  }

  addEffect(x, y, text, color) {
    if (this.effects.length > 24) this.effects.shift();
    this.effects.push({ x, y, text, color, life: 0.9 });
  }

  /** Advance the simulation by dt seconds. Frozen after game over (effects only). */
  tick(dt) {
    if (!(dt > 0)) return this;
    this.time += dt;
    if (this.gameOver) {
      this.updateEffects(dt);
      return this;
    }
    this.updatePlants(dt);
    this.updatePeas(dt);
    this.updateEnemies(dt);
    this.updateSpawner(dt);
    this.updateEffects(dt);
    return this;
  }

  /** Fixed-step runner: integer ticks of GARDEN.FIXED_DT. */
  step(ticks = 1) {
    for (let i = 0; i < ticks; i += 1) this.tick(GARDEN.FIXED_DT);
    return this;
  }

  updatePlants(dt) {
    for (const p of this.plants) {
      p.flash = Math.max(0, p.flash - dt);
      const center = cellCenter(p.row, p.col);
      if (p.type === 'sunflower') {
        p.timer -= dt;
        if (p.timer <= 0) {
          p.timer = RULES.SUNFLOWER_PERIOD;
          this.sun += RULES.SUNFLOWER_YIELD;
          p.flash = 0.3;
          this.addEffect(center.x, center.y - 28, '+25', '#ffe066');
        }
      } else if (p.type === 'peashooter') {
        p.timer -= dt;
        if (p.timer <= 0) {
          const target = this.enemies.some(
            (e) => e.row === p.row && e.hp > 0 && e.x > center.x - RULES.PEA_TARGET_BEHIND,
          );
          if (target) {
            p.timer = RULES.PEA_SHOOT_PERIOD;
            this.peas.push({
              row: p.row, x: center.x + RULES.PEA_OFFSET_X, y: center.y + RULES.PEA_OFFSET_Y,
              damage: RULES.PEA_DAMAGE,
            });
          } else {
            p.timer = 0;
          }
        }
      }
    }
    this.plants = this.plants.filter((p) => p.hp > 0);
  }

  updatePeas(dt) {
    const remaining = [];
    for (const pea of this.peas) {
      pea.x += RULES.PEA_SPEED * dt;
      if (pea.x > GARDEN.LAWN_X + GARDEN.LAWN_W + RULES.PEA_MARGIN) continue;
      let hit = null;
      for (const enemy of this.enemies) {
        if (enemy.row !== pea.row || enemy.hp <= 0) continue;
        if (Math.abs(enemy.x - pea.x) <= RULES.PEA_HALF_WIDTH) { hit = enemy; break; }
      }
      if (hit) {
        hit.hp -= pea.damage;
        hit.flash = 0.2;
        continue;
      }
      remaining.push(pea);
    }
    this.peas = remaining;
  }

  updateEnemies(dt) {
    for (const enemy of this.enemies) {
      enemy.flash = Math.max(0, enemy.flash - dt);
      let blocker = null;
      for (const p of this.plants) {
        if (p.row !== enemy.row) continue;
        const center = cellCenter(p.row, p.col);
        if (Math.abs(center.x - enemy.x) <= RULES.ENEMY_BLOCK_RANGE) { blocker = p; break; }
      }
      if (blocker) {
        enemy.eating = true;
        blocker.hp -= ZOMBIES[enemy.type].dps * dt;
      } else {
        enemy.eating = false;
        enemy.x -= ZOMBIES[enemy.type].speed * dt;
      }
    }

    const survivors = [];
    for (const enemy of this.enemies) {
      if (enemy.hp <= 0) {
        this.kills += 1;
        this.score += RULES.KILL_SCORE;
        this.wave = Math.floor(this.kills / RULES.WAVE_SIZE);
        this.addEffect(enemy.x, cellCenter(enemy.row, 0).y - 24, '+20', '#d7f5c4');
        const threshold = this.level * RULES.LEVEL_SIZE;
        if (this.kills >= threshold) {
          this.level += 1;
          this.addEffect(GARDEN.DESIGN_W / 2, GARDEN.HUD_H + 40, 'LEVEL ' + this.level, '#ffe066');
        }
        continue;
      }
      if (enemy.x < GARDEN.LAWN_X + RULES.ENEMY_LEAK_X) {
        this.endGame();
        survivors.push(enemy);
        continue;
      }
      survivors.push(enemy);
    }
    this.enemies = survivors;
  }

  updateSpawner(dt) {
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0) {
      this.spawnTimer = Math.max(
        RULES.SPAWN_MIN,
        RULES.SPAWN_BASE - this.level * RULES.SPAWN_LEVEL_STEP,
      );
      this.spawnZombie();
    }
    this.skyTimer -= dt;
    if (this.skyTimer <= 0) {
      this.skyTimer = RULES.SKY_TIMER;
      this.sun += RULES.SUNFLOWER_YIELD;
      this.addEffect(GARDEN.LAWN_X + 40, GARDEN.LAWN_Y + 20, 'sun +25', '#ffe066');
    }
  }

  spawnZombie() {
    const row = this.rng.range(0, GARDEN.ROWS - 1);
    const chance = Math.min(
      RULES.CONE_MAX_CHANCE,
      RULES.CONE_BASE_CHANCE + this.level * RULES.CONE_LEVEL_CHANCE,
    );
    const type = this.rng.next() < chance ? 'cone' : 'walker';
    const stats = ZOMBIES[type];
    this.enemies.push({
      type, row,
      x: GARDEN.LAWN_X + GARDEN.LAWN_W + RULES.SPAWN_RIGHT_OFFSET,
      hp: stats.hp, maxHp: stats.hp,
      eating: false, flash: 0,
    });
  }

  updateEffects(dt) {
    const alive = [];
    for (const effect of this.effects) {
      effect.life -= dt;
      effect.y -= 18 * dt;
      if (effect.life > 0) alive.push(effect);
    }
    this.effects = alive;
  }

  endGame() {
    if (this.gameOver) return;
    this.gameOver = true;
    this.state = 'gameover';
    this.bestScore = Math.max(this.bestScore, this.score);
    this.highScore = Math.max(this.highScore, this.score);
  }

  /** Flat scalar state for the browser test interface and replay checkpoints. */
  observe() {
    return {
      level: this.level,
      gameOver: this.gameOver,
      phase: this.state,
      plants: this.plants.length,
      plantsPlaced: this.plantsPlaced,
      enemies: this.enemies.length,
      peas: this.peas.length,
      sun: this.sun,
      score: this.score,
      wave: this.wave,
      kills: this.kills,
      selected: this.selected,
      time: Math.round(this.time * 100) / 100,
    };
  }

  snapshot() {
    return clone({
      seed: this.seed, rngState: this.rng.state, state: this.state, level: this.level,
      sun: this.sun, score: this.score, wave: this.wave, kills: this.kills, time: this.time,
      selected: this.selected, plantsPlaced: this.plantsPlaced, gameOver: this.gameOver,
      plants: this.plants, enemies: this.enemies, peas: this.peas, effects: this.effects,
      spawnTimer: this.spawnTimer, skyTimer: this.skyTimer,
      bestScore: this.bestScore, highScore: this.highScore,
    });
  }

  restore(snapshot) {
    const s = clone(snapshot);
    this.seed = s.seed; this.rng.seed = s.seed; this.rng.state = s.rngState;
    this.state = s.state; this.level = s.level; this.sun = s.sun; this.score = s.score;
    this.wave = s.wave; this.kills = s.kills; this.time = s.time; this.selected = s.selected;
    this.plantsPlaced = s.plantsPlaced; this.gameOver = s.gameOver;
    this.plants = s.plants; this.enemies = s.enemies; this.peas = s.peas; this.effects = s.effects;
    this.spawnTimer = s.spawnTimer; this.skyTimer = s.skyTimer;
    this.bestScore = s.bestScore; this.highScore = s.highScore;
    return this;
  }
}

// ─────────────────────────────────────────────────────────────
// Browser shell: rendering, input, optional fixed timestep
// ─────────────────────────────────────────────────────────────
export default class GardenDefense extends GardenCore {
    constructor() {
        super(GARDEN.SEED);
        this.canvas = setupCanvas('gameCanvas', GARDEN.DESIGN_W, GARDEN.DESIGN_H);
        this.ctx = this.canvas.getContext('2d');
        this.input = new InputManager(this.canvas);
        this.audio = typeof SoundManager === 'function' ? new SoundManager() : null;
        this.fixedStep = typeof location !== 'undefined' &&
            new URLSearchParams(location.search).get('fixed') === '1';
        this.accumulator = 0;

        this.pendingClicks = [];
        this._onMouseDown = (event) => {
            const rect = this.canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const x = (event.clientX - rect.left) * (this.canvas.width / rect.width);
            const y = (event.clientY - rect.top) * (this.canvas.height / rect.height);
            this.pendingClicks.push({ x, y });
        };
        this.canvas.addEventListener('mousedown', this._onMouseDown);

        this.bestScore = 0;
        this.highScore = 0;
        this.resetGame();

        this.loop = new GameLoop((dt) => {
            this.update(dt);
            this.render();
            this.input.endFrame();
        });
    }

    resetGame() {
        super.reset(GARDEN.SEED);
        this.bestScore = this.bestScore ?? 0;
        this.highScore = this.highScore ?? 0;
        this.accumulator = 0;
    }

    start() {
        this.loop.start();
    }

    stop() {
        this.loop.stop();
        this.removeControls?.();
        this.canvas.removeEventListener('mousedown', this._onMouseDown);
        this.input.destroy();
    }

    // ── Input and frame scheduling ──────────────────────────

    update(dt) {
        this.drainClicks();
        if (this.input.justPressed('Space')) {
            if (this.gameOver) this.resetGame();
            else this.ensureAudio();
        }
        const wasOver = this.gameOver;
        const peasBefore = this.peas.length;
        if (this.fixedStep) {
            // Opt-in fixed timestep: wall-clock frames only accumulate; the
            // simulation always advances in GARDEN.FIXED_DT ticks.
            this.accumulator += Math.min(Math.max(0, dt), 0.25);
            let steps = 0;
            while (this.accumulator >= GARDEN.FIXED_DT && steps < 8) {
                this.tick(GARDEN.FIXED_DT);
                this.accumulator -= GARDEN.FIXED_DT;
                steps += 1;
            }
            if (steps === 8) this.accumulator = 0;
        } else {
            this.tick(dt);
        }
        if (this.peas.length > peasBefore) this.beep(880, 0.04);
        if (!wasOver && this.gameOver) this.beep(160, 0.3);
    }

    drainClicks() {
        if (!this.pendingClicks.length) return;
        const clicks = this.pendingClicks;
        this.pendingClicks = [];
        for (const click of clicks) this.handleClick(click.x, click.y);
    }

    handleClick(x, y) {
        this.ensureAudio();
        const before = this.selected;
        const ok = this.click(x, y);
        if (this.selected !== before) {
            this.beep(520, 0.05);
        } else if (ok) {
            this.beep(660, 0.06);
        } else if (this.gameOver || this.sun < (PLANTS[this.selected]?.cost ?? 0)) {
            this.beep(180, 0.08);
        }
        return ok;
    }

    ensureAudio() {
        if (!this.audio || this.audio.isReady()) return;
        try { this.audio.init(); } catch { /* audio is optional */ }
    }

    beep(frequency, duration) {
        if (!this.audio || !this.audio.isReady()) return;
        try { this.audio.beep(frequency, duration); } catch { /* ignore */ }
    }
    // ── Rendering ────────────────────────────────────────────

    render() {
        const ctx = this.ctx;
        ctx.clearRect(0, 0, DESIGN_W, DESIGN_H);
        this.drawHud(ctx);
        this.drawLawn(ctx);
        this.drawPlants(ctx);
        this.drawEnemies(ctx);
        this.drawPeas(ctx);
        this.drawEffects(ctx);
        this.drawCards(ctx);
        if (this.gameOver) this.drawGameOver(ctx);
    }

    drawHud(ctx) {
        const gradient = ctx.createLinearGradient(0, 0, 0, HUD_H);
        gradient.addColorStop(0, '#1d3327');
        gradient.addColorStop(1, '#14241b');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, 0, DESIGN_W, HUD_H);

        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        ctx.fillStyle = '#e6f5df';
        ctx.font = '700 26px system-ui, sans-serif';
        ctx.fillText('GARDEN DEFENSE', 24, 34);

        ctx.fillStyle = '#9db79f';
        ctx.font = '500 15px system-ui, sans-serif';
        ctx.fillText('click a seed packet, then a lawn tile · SPACE restarts', 24, 62);

        // Sun counter
        roundRect(ctx, 22, 82, 190, 46, 12);
        ctx.fillStyle = '#0f1c15';
        ctx.fill();
        ctx.strokeStyle = '#3f6b4f';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(48, 105, 14, 0, Math.PI * 2);
        ctx.fillStyle = '#ffd93d';
        ctx.fill();
        ctx.fillStyle = '#fff6c2';
        ctx.font = '700 22px system-ui, sans-serif';
        ctx.fillText(String(Math.floor(this.sun)), 74, 106);

        ctx.textAlign = 'right';
        ctx.fillStyle = '#cfe6cd';
        ctx.font = '600 18px system-ui, sans-serif';
        ctx.fillText(
            'LEVEL ' + this.level + '   SCORE ' + this.score + '   WAVE ' + this.wave,
            DESIGN_W - 24, 96,
        );
        ctx.fillStyle = '#7f9c85';
        ctx.font = '500 15px system-ui, sans-serif';
        ctx.fillText('plants ' + this.plants.length + '   zombies ' + this.enemies.length, DESIGN_W - 24, 124);
        ctx.textAlign = 'left';
    }

    drawLawn(ctx) {
        for (let row = 0; row < ROWS; row += 1) {
            for (let col = 0; col < COLS; col += 1) {
                const x = LAWN_X + col * CELL;
                const y = LAWN_Y + row * CELL;
                const light = (row + col) % 2 === 0;
                ctx.fillStyle = light ? '#3d8b48' : '#347a3f';
                ctx.fillRect(x, y, CELL, CELL);
                if (col === 0 && row === Math.floor(ROWS / 2)) {
                    ctx.fillStyle = 'rgba(255,255,255,0.06)';
                    ctx.fillRect(x, y, CELL, CELL);
                }
            }
        }
        ctx.strokeStyle = 'rgba(12,32,18,0.35)';
        ctx.lineWidth = 1;
        for (let col = 0; col <= COLS; col += 1) {
            const x = LAWN_X + col * CELL;
            ctx.beginPath();
            ctx.moveTo(x, LAWN_Y);
            ctx.lineTo(x, LAWN_Y + LAWN_H);
            ctx.stroke();
        }
        for (let row = 0; row <= ROWS; row += 1) {
            const y = LAWN_Y + row * CELL;
            ctx.beginPath();
            ctx.moveTo(LAWN_X, y);
            ctx.lineTo(LAWN_X + LAWN_W, y);
            ctx.stroke();
        }
        // Spawn lane marker on the right edge.
        ctx.fillStyle = 'rgba(255,90,90,0.18)';
        ctx.fillRect(LAWN_X + LAWN_W - 10, LAWN_Y, 10, LAWN_H);
        // Bottom panel for seed packets.
        ctx.fillStyle = '#101d17';
        ctx.fillRect(0, LAWN_Y + LAWN_H, DESIGN_W, DESIGN_H - (LAWN_Y + LAWN_H));
    }

    drawPlants(ctx) {
        for (const p of this.plants) {
            const c = cellCenter(p.row, p.col);
            const bob = Math.sin(this.time * 2 + p.col) * 2;
            ctx.save();
            ctx.translate(c.x, c.y + bob);
            if (p.type === 'sunflower') {
                ctx.fillStyle = '#2f6b3a';
                ctx.fillRect(-4, 6, 8, 26);
                ctx.fillStyle = p.flash > 0 ? '#fff2a8' : '#ffd93d';
                for (let i = 0; i < 8; i += 1) {
                    const a = (i / 8) * Math.PI * 2 + this.time * 0.4;
                    ctx.beginPath();
                    ctx.ellipse(Math.cos(a) * 18, Math.sin(a) * 18, 10, 6, a, 0, Math.PI * 2);
                    ctx.fill();
                }
                ctx.beginPath();
                ctx.arc(0, 0, 12, 0, Math.PI * 2);
                ctx.fillStyle = '#8a5a2b';
                ctx.fill();
            } else if (p.type === 'peashooter') {
                ctx.fillStyle = '#2f6b3a';
                ctx.fillRect(-4, 4, 8, 28);
                ctx.fillStyle = '#63c96b';
                ctx.beginPath();
                ctx.arc(0, -4, 20, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = '#4aa855';
                roundRect(ctx, 14, -14, 22, 14, 6);
                ctx.fill();
                ctx.fillStyle = '#12241a';
                ctx.beginPath();
                ctx.arc(-6, -10, 3, 0, Math.PI * 2);
                ctx.fill();
            } else {
                ctx.fillStyle = '#c78d4d';
                roundRect(ctx, -26, -28, 52, 56, 14);
                ctx.fill();
                ctx.fillStyle = '#a56f39';
                roundRect(ctx, -26, -28, 52, 20, 12);
                ctx.fill();
                ctx.fillStyle = '#26201a';
                ctx.beginPath();
                ctx.arc(-8, 2, 3, 0, Math.PI * 2);
                ctx.arc(8, 2, 3, 0, Math.PI * 2);
                ctx.fill();
            }
            // Health bar for damaged plants.
            if (p.hp < p.maxHp) {
                ctx.fillStyle = 'rgba(0,0,0,0.45)';
                ctx.fillRect(-24, -36, 48, 6);
                ctx.fillStyle = '#7ee081';
                ctx.fillRect(-24, -36, 48 * Math.max(0, p.hp / p.maxHp), 6);
            }
            ctx.restore();
        }
    }

    drawEnemies(ctx) {
        for (const enemy of this.enemies) {
            const c = cellCenter(enemy.row, 0);
            const wobble = Math.sin(this.time * 5 + enemy.row) * 3;
            ctx.save();
            ctx.translate(enemy.x, c.y + wobble);
            const stats = ZOMBIES[enemy.type];
            ctx.fillStyle = enemy.flash > 0 ? '#f7fff0' : stats.color;
            roundRect(ctx, -18, -22, 36, 52, 10);
            ctx.fill();
            ctx.fillStyle = '#6c7f57';
            roundRect(ctx, -14, -44, 28, 24, 8);
            ctx.fill();
            ctx.fillStyle = '#1b2416';
            ctx.beginPath();
            ctx.arc(-6, -34, 3, 0, Math.PI * 2);
            ctx.arc(6, -34, 3, 0, Math.PI * 2);
            ctx.fill();
            if (enemy.type === 'cone') {
                ctx.fillStyle = '#e2762b';
                ctx.beginPath();
                ctx.moveTo(0, -74);
                ctx.lineTo(16, -44);
                ctx.lineTo(-16, -44);
                ctx.closePath();
                ctx.fill();
            }
            ctx.fillStyle = stats.color;
            ctx.fillRect(-30, -12, 14, 8);
            ctx.fillRect(16, -12, 14, 8);
            if (enemy.hp < enemy.maxHp) {
                ctx.fillStyle = 'rgba(0,0,0,0.45)';
                ctx.fillRect(-22, -88, 44, 6);
                ctx.fillStyle = '#ff8b7a';
                ctx.fillRect(-22, -88, 44 * Math.max(0, enemy.hp / enemy.maxHp), 6);
            }
            ctx.restore();
        }
    }

    drawPeas(ctx) {
        for (const pea of this.peas) {
            ctx.beginPath();
            ctx.arc(pea.x, pea.y, 9, 0, Math.PI * 2);
            ctx.fillStyle = '#b9f27c';
            ctx.fill();
            ctx.strokeStyle = '#4d8f2f';
            ctx.lineWidth = 2;
            ctx.stroke();
        }
    }

    drawEffects(ctx) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const effect of this.effects) {
            ctx.globalAlpha = Math.max(0, Math.min(1, effect.life));
            ctx.fillStyle = effect.color;
            ctx.font = '700 20px system-ui, sans-serif';
            ctx.fillText(effect.text, effect.x, effect.y);
        }
        ctx.globalAlpha = 1;
        ctx.textAlign = 'left';
    }

    drawCards(ctx) {
        for (let i = 0; i < PLANTS.length; i += 1) {
            const plant = PLANTS[i];
            const rect = cardRect(i);
            const affordable = this.sun >= plant.cost;
            roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 14);
            ctx.fillStyle = affordable ? '#1e3226' : '#182219';
            ctx.fill();
            ctx.lineWidth = i === this.selected ? 4 : 2;
            ctx.strokeStyle = i === this.selected ? '#ffd93d' : '#33513c';
            ctx.stroke();

            ctx.fillStyle = plant.color;
            ctx.beginPath();
            ctx.arc(rect.x + 52, rect.y + 48, 26, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = affordable ? '#e9f7e4' : '#77876f';
            ctx.font = '600 19px system-ui, sans-serif';
            ctx.fillText(plant.label, rect.x + 92, rect.y + 40);
            ctx.fillStyle = affordable ? '#ffd93d' : '#8a8f6a';
            ctx.font = '700 18px system-ui, sans-serif';
            ctx.fillText(plant.cost + ' sun', rect.x + 92, rect.y + 70);
        }
    }

    drawGameOver(ctx) {
        ctx.fillStyle = 'rgba(6,12,9,0.72)';
        ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffe066';
        ctx.font = '800 44px system-ui, sans-serif';
        ctx.fillText('THE ZOMBIES ATE', DESIGN_W / 2, DESIGN_H / 2 - 60);
        ctx.fillText('YOUR GARDEN', DESIGN_W / 2, DESIGN_H / 2 - 8);
        ctx.fillStyle = '#d5e6d2';
        ctx.font = '600 22px system-ui, sans-serif';
        ctx.fillText('Score ' + this.score + ' · Level ' + this.level, DESIGN_W / 2, DESIGN_H / 2 + 52);
        ctx.fillStyle = '#9db79f';
        ctx.font = '500 18px system-ui, sans-serif';
        ctx.fillText('Press SPACE to defend again', DESIGN_W / 2, DESIGN_H / 2 + 94);
        ctx.textAlign = 'left';
    }
}

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
let current = null;

function startGame() {
    if (current) return current;
    current = new GardenDefense();
    if (typeof installGameControls === 'function') {
        current.removeControls = installGameControls(current, [['Space', 'Start']]);
    }
    current.start();
    return current;
}

if (isBrowser) {
    window.__GAME_TEST__ = {
        getState: () => current ? {
            level: current.level,
            gameOver: current.gameOver,
            phase: current.state,
            plants: current.plants.length,
            plantsPlaced: current.plantsPlaced,
            enemies: current.enemies.length,
            peas: current.peas.length,
            sun: current.sun,
            score: current.score,
            wave: current.wave,
            kills: current.kills,
            selected: current.selected,
            time: Math.round(current.time * 100) / 100,
        } : {
            level: 0, gameOver: false, phase: 'boot', plants: 0, plantsPlaced: 0,
            enemies: 0, peas: 0, sun: 0, score: 0, wave: 0, kills: 0, selected: 0, time: 0,
        },
        fixedStep: () => Boolean(current && current.fixedStep),
        // Deterministic stepping for replays/tests; no-op until a game exists.
        step: (ticks = 1) => {
            if (!current) return null;
            current.step(ticks);
            current.render();
            return current.observe();
        },
    };
    startGame();
}

export { GARDEN, PLANTS, ZOMBIES, RULES, GardenRandom, GardenCore, cellCenter, cardRect };
