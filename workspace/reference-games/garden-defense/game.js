// Garden Defense — lane defense prototype built on utils.js primitives.
// Design: 900x800 canvas, 5 rows x 9 columns lawn, click-to-place plants.
// Deterministic: all spawns use SeededRandom(20260101); no external assets.

const DESIGN_W = 900;
const DESIGN_H = 800;
const HUD_H = 140;
const COLS = 9;
const ROWS = 5;
const CELL = 96;
const LAWN_X = 18;
const LAWN_Y = HUD_H;
const LAWN_W = COLS * CELL;
const LAWN_H = ROWS * CELL;
const CARD_W = 190;
const CARD_H = 110;
const CARD_GAP = 30;
const CARD_Y = 650;
const START_SUN = 150;
const GAME_SEED = 20260101;

const PLANTS = [
    { id: 'sunflower', label: 'Sunflower', cost: 50, hp: 60, color: '#f2c14e' },
    { id: 'peashooter', label: 'Peashooter', cost: 100, hp: 70, color: '#63c96b' },
    { id: 'wallnut', label: 'Wall-nut', cost: 50, hp: 420, color: '#c78d4d' },
];

const ZOMBIES = {
    walker: { hp: 80, speed: 15, dps: 22, color: '#8fa37a' },
    cone: { hp: 150, speed: 12, dps: 26, color: '#7d9169' },
};

function cardRect(index) {
    return {
        x: LAWN_X + index * (CARD_W + CARD_GAP),
        y: CARD_Y,
        w: CARD_W,
        h: CARD_H,
    };
}

function cellCenter(row, col) {
    return {
        x: LAWN_X + col * CELL + CELL / 2,
        y: LAWN_Y + row * CELL + CELL / 2,
    };
}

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

export default class GardenDefense {
    constructor() {
        this.canvas = setupCanvas('gameCanvas', DESIGN_W, DESIGN_H);
        this.ctx = this.canvas.getContext('2d');
        this.input = new InputManager(this.canvas);
        this.rng = new SeededRandom(GAME_SEED);
        this.audio = typeof SoundManager === 'function' ? new SoundManager() : null;

        this.pendingClicks = [];
        this._onMouseDown = (event) => {
            const rect = this.canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return;
            const x = (event.clientX - rect.left) * (this.canvas.width / rect.width);
            const y = (event.clientY - rect.top) * (this.canvas.height / rect.height);
            this.pendingClicks.push({ x, y });
        };
        this.canvas.addEventListener('mousedown', this._onMouseDown);

        this.state = 'playing';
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
        this.state = 'playing';
        this.level = 1;
        this.sun = START_SUN;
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
        this.spawnTimer = 8;
        this.skyTimer = 6;
        this.rng.reset();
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

    // ── Simulation ───────────────────────────────────────────

    update(dt) {
        this.time += dt;
        this.drainClicks();
        if (this.input.justPressed('Space')) {
            if (this.gameOver) this.resetGame();
            else this.ensureAudio();
        }
        if (this.gameOver) {
            this.updateEffects(dt);
            return;
        }
        this.updatePlants(dt);
        this.updatePeas(dt);
        this.updateEnemies(dt);
        this.updateSpawner(dt);
        this.updateEffects(dt);
    }

    drainClicks() {
        if (!this.pendingClicks.length) return;
        const clicks = this.pendingClicks;
        this.pendingClicks = [];
        for (const click of clicks) this.handleClick(click.x, click.y);
    }

    handleClick(x, y) {
        this.ensureAudio();
        if (this.gameOver) return;
        if (y >= CARD_Y && y <= CARD_Y + CARD_H) {
            const index = Math.floor((x - LAWN_X) / (CARD_W + CARD_GAP));
            if (index >= 0 && index < PLANTS.length) {
                const offset = x - LAWN_X - index * (CARD_W + CARD_GAP);
                if (offset >= 0 && offset <= CARD_W) {
                    this.selected = index;
                    this.beep(520, 0.05);
                }
            }
            return;
        }
        const cell = this.cellAt(x, y);
        if (cell) this.tryPlace(cell.row, cell.col);
    }

    cellAt(x, y) {
        if (x < LAWN_X || x >= LAWN_X + LAWN_W) return null;
        if (y < LAWN_Y || y >= LAWN_Y + LAWN_H) return null;
        return {
            col: Math.floor((x - LAWN_X) / CELL),
            row: Math.floor((y - LAWN_Y) / CELL),
        };
    }

    tryPlace(row, col) {
        const plant = PLANTS[this.selected];
        if (!plant) return;
        const spot = cellCenter(row, col);
        if (this.sun < plant.cost) {
            this.addEffect(spot.x, spot.y, 'Need sun', '#ffb4a2');
            this.beep(180, 0.08);
            return;
        }
        if (this.plants.some((item) => item.row === row && item.col === col)) {
            this.beep(180, 0.06);
            return;
        }
        this.sun -= plant.cost;
        this.plants.push({
            type: plant.id, row, col, hp: plant.hp, maxHp: plant.hp,
            timer: plant.id === 'sunflower' ? 5 : 0, flash: 0,
        });
        this.plantsPlaced += 1;
        this.score += 5;
        this.beep(660, 0.06);
    }

    updatePlants(dt) {
        for (const p of this.plants) {
            p.flash = Math.max(0, p.flash - dt);
            const center = cellCenter(p.row, p.col);
            if (p.type === 'sunflower') {
                p.timer -= dt;
                if (p.timer <= 0) {
                    p.timer = 9;
                    this.sun += 25;
                    p.flash = 0.3;
                    this.addEffect(center.x, center.y - 28, '+25', '#ffe066');
                }
            } else if (p.type === 'peashooter') {
                p.timer -= dt;
                if (p.timer <= 0) {
                    const target = this.enemies.some((e) => e.row === p.row && e.x > center.x - 12);
                    if (target) {
                        p.timer = 1.5;
                        this.peas.push({ row: p.row, x: center.x + 26, y: center.y - 10, damage: 20 });
                        this.beep(880, 0.04);
                    } else {
                        p.timer = 0;
                    }
                }
            }
        }
        this.plants = this.plants.filter((p) => {
            if (p.hp > 0) return true;
            const center = cellCenter(p.row, p.col);
            this.addEffect(center.x, center.y, 'eaten', '#ff9d8a');
            return false;
        });
    }

    updatePeas(dt) {
        const remaining = [];
        for (const pea of this.peas) {
            pea.x += 340 * dt;
            if (pea.x > LAWN_X + LAWN_W + 60) continue;
            let hit = null;
            for (const enemy of this.enemies) {
                if (enemy.row !== pea.row) continue;
                if (Math.abs(enemy.x - pea.x) <= 24) { hit = enemy; break; }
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
                if (Math.abs(center.x - enemy.x) <= 46) { blocker = p; break; }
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
                this.score += 20;
                this.wave = Math.floor(this.kills / 4);
                this.addEffect(enemy.x, cellCenter(enemy.row, 0).y - 24, '+20', '#d7f5c4');
                if (this.kills >= this.level * 5) {
                    this.level += 1;
                    this.addEffect(DESIGN_W / 2, HUD_H + 40, 'LEVEL ' + this.level, '#ffe066');
                }
                continue;
            }
            if (enemy.x < LAWN_X - 18) {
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
            this.spawnTimer = Math.max(3.5, 9 - this.level * 0.5);
            this.spawnZombie();
        }
        this.skyTimer -= dt;
        if (this.skyTimer <= 0) {
            this.skyTimer = 12;
            this.sun += 25;
            this.addEffect(LAWN_X + 40, LAWN_Y + 20, 'sun +25', '#ffe066');
        }
    }

    spawnZombie() {
        const row = this.rng.range(0, ROWS - 1);
        const type = this.rng.next() < Math.min(0.45, 0.12 + this.level * 0.08) ? 'cone' : 'walker';
        const stats = ZOMBIES[type];
        this.enemies.push({
            type, row,
            x: LAWN_X + LAWN_W + 34,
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

    addEffect(x, y, text, color) {
        if (this.effects.length > 24) this.effects.shift();
        this.effects.push({ x, y, text, color, life: 0.9 });
    }

    endGame() {
        if (this.gameOver) return;
        this.gameOver = true;
        this.state = 'gameover';
        this.bestScore = Math.max(this.bestScore, this.score);
        this.highScore = Math.max(this.highScore, this.score);
        this.beep(160, 0.3);
    }

    // ── Audio ────────────────────────────────────────────────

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
};

startGame();
