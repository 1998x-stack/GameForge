// Moon Miner — DOM-free core + browser renderer
const COLS = 20;
const ROWS = 20;
const TILE = 32;
const W = COLS * TILE;
const H = ROWS * TILE;
const FIXED_DT = 1 / 60;
const MOVE_TICKS = 9; // 0.15s per grid step
const START_X = 10;
const START_Y = 10;
const CRYSTAL_COUNT = 12;
const ROCK_COUNT = 14;

const DIRS = {
    up: { x: 0, y: -1 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
    right: { x: 1, y: 0 }
};

function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export class MoonMinerCore {
    constructor(seed = 20260202) {
        this.reset(seed);
    }

    reset(seed = 20260202) {
        this.seed = seed >>> 0;
        this.rngState = this.seed;
        this._rng = mulberry32(this.seed);
        this.phase = 'menu';
        this.score = 0;
        this.crystals = 0;
        this.oxygen = 100;
        this.playerX = START_X;
        this.playerY = START_Y;
        this.rocks = [];
        this.crystalList = [];
        this.pendingDir = null;
        this.moveTimer = 0;
        this.time = 0;
        this.gameOver = false;
        this._placeObjects();
    }

    _rand() {
        return this._rng();
    }

    _randInt(n) {
        return Math.floor(this._rand() * n);
    }

    _placeObjects() {
        const occupied = new Set();
        occupied.add(`${START_X},${START_Y}`);
        // keep a small safe zone around the rover start
        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                occupied.add(`${START_X + dx},${START_Y + dy}`);
            }
        }
        const free = [];
        for (let x = 0; x < COLS; x++) {
            for (let y = 0; y < ROWS; y++) {
                if (!occupied.has(`${x},${y}`)) free.push({ x, y });
            }
        }
        const pick = () => {
            if (free.length === 0) return null;
            const i = this._randInt(free.length);
            const cell = free[i];
            free[i] = free[free.length - 1];
            free.pop();
            return cell;
        };
        this.crystalList = [];
        this.rocks = [];
        for (let i = 0; i < CRYSTAL_COUNT; i++) {
            const c = pick();
            if (c) this.crystalList.push(c);
        }
        for (let i = 0; i < ROCK_COUNT; i++) {
            const c = pick();
            if (c) this.rocks.push(c);
        }
    }

    startGame() {
        this.reset(this.seed);
        this.phase = 'playing';
        this.score = 0;
        this.crystals = 0;
        this.oxygen = 100;
        this.playerX = START_X;
        this.playerY = START_Y;
        this.pendingDir = null;
        this.moveTimer = 0;
        this.time = 0;
        this.gameOver = false;
    }

    queueDirection(dir) {
        if (!DIRS[dir]) return;
        if (this.phase !== 'playing') return;
        this.pendingDir = dir;
    }

    _endGame() {
        this.gameOver = true;
        this.phase = 'gameover';
    }

    _stepMove() {
        const dir = this.pendingDir;
        if (!dir) return;
        this.pendingDir = null;
        const d = DIRS[dir];
        const nx = this.playerX + d.x;
        const ny = this.playerY + d.y;

        if (nx < 0 || nx >= COLS || ny < 0 || ny >= ROWS) {
            this._endGame();
            return;
        }
        for (const r of this.rocks) {
            if (r.x === nx && r.y === ny) {
                this._endGame();
                return;
            }
        }
        this.playerX = nx;
        this.playerY = ny;
        this.oxygen -= 1;

        for (let i = 0; i < this.crystalList.length; i++) {
            const c = this.crystalList[i];
            if (c.x === nx && c.y === ny) {
                this.crystalList.splice(i, 1);
                this.crystals += 1;
                this.score += 10;
                this.oxygen = Math.min(100, this.oxygen + 8);
                break;
            }
        }

        if (this.oxygen <= 0) {
            this.oxygen = 0;
            this._endGame();
        }
    }

    step(ticks = 1) {
        for (let i = 0; i < ticks; i++) {
            this.time += FIXED_DT;
            if (this.phase !== 'playing') continue;
            this.moveTimer += 1;
            if (this.moveTimer >= MOVE_TICKS) {
                this.moveTimer = 0;
                this._stepMove();
            }
        }
    }

    observe() {
        return {
            phase: this.phase,
            score: this.score,
            crystals: this.crystals,
            oxygen: this.oxygen,
            playerX: this.playerX,
            playerY: this.playerY,
            rocks: this.rocks.length,
            gameOver: this.gameOver,
            time: this.time
        };
    }

    snapshot() {
        return {
            seed: this.seed,
            rngState: this.rngState,
            phase: this.phase,
            score: this.score,
            crystals: this.crystals,
            oxygen: this.oxygen,
            playerX: this.playerX,
            playerY: this.playerY,
            rocks: this.rocks.map(r => ({ x: r.x, y: r.y })),
            crystalList: this.crystalList.map(c => ({ x: c.x, y: c.y })),
            pendingDir: this.pendingDir,
            moveTimer: this.moveTimer,
            time: this.time,
            gameOver: this.gameOver
        };
    }

    restore(snap) {
        if (!snap) return;
        this.seed = snap.seed;
        this.rngState = snap.rngState;
        this._rng = mulberry32(this.seed);
        this.phase = snap.phase;
        this.score = snap.score;
        this.crystals = snap.crystals;
        this.oxygen = snap.oxygen;
        this.playerX = snap.playerX;
        this.playerY = snap.playerY;
        this.rocks = snap.rocks.map(r => ({ x: r.x, y: r.y }));
        this.crystalList = snap.crystalList.map(c => ({ x: c.x, y: c.y }));
        this.pendingDir = snap.pendingDir;
        this.moveTimer = snap.moveTimer;
        this.time = snap.time;
        this.gameOver = snap.gameOver;
    }
}

class MoonMinerBrowser extends MoonMinerCore {
    constructor() {
        super(20260202);
        this.canvas = setupCanvas('gameCanvas', W, H);
        this.ctx = this.canvas.getContext('2d');
        this.input = new InputManager(this.canvas);
        this.accumulator = 0;
        this.fixedMode = false;
        try {
            const q = (typeof window !== 'undefined' && window.location && window.location.search) || '';
            this.fixedMode = /[?&]fixed=1/.test(q);
        } catch (e) { /* ignore */ }
        this.sound = null;
        try {
            if (typeof SoundManager === 'function') this.sound = new SoundManager();
        } catch (e) { this.sound = null; }

        this.loop = new GameLoop((dt) => {
            this._handleInput();
            if (this.fixedMode) {
                this.accumulator += dt;
                let guard = 0;
                while (this.accumulator >= FIXED_DT && guard < 8) {
                    this.step(1);
                    this.accumulator -= FIXED_DT;
                    guard++;
                }
            } else {
                const ticks = Math.max(1, Math.round(dt / FIXED_DT));
                this.step(ticks);
            }
            this.render();
            this.input.endFrame();
        });
    }

    _handleInput() {
        const inp = this.input;
        if (this.phase === 'menu') {
            if (inp.justPressed('Space')) this.startGame();
            return;
        }
        if (this.phase === 'gameover') {
            if (inp.justPressed('Enter')) this.startGame();
            return;
        }
        if (inp.justPressed('ArrowUp') || inp.justPressed('KeyW')) this.queueDirection('up');
        else if (inp.justPressed('ArrowDown') || inp.justPressed('KeyS')) this.queueDirection('down');
        else if (inp.justPressed('ArrowLeft') || inp.justPressed('KeyA')) this.queueDirection('left');
        else if (inp.justPressed('ArrowRight') || inp.justPressed('KeyD')) this.queueDirection('right');
    }

    render() {
        const ctx = this.ctx;
        ctx.fillStyle = '#0b0f1a';
        ctx.fillRect(0, 0, W, H);

        // grid
        ctx.strokeStyle = 'rgba(255,255,255,0.05)';
        ctx.lineWidth = 1;
        for (let x = 0; x <= COLS; x++) {
            ctx.beginPath();
            ctx.moveTo(x * TILE, 0);
            ctx.lineTo(x * TILE, H);
            ctx.stroke();
        }
        for (let y = 0; y <= ROWS; y++) {
            ctx.beginPath();
            ctx.moveTo(0, y * TILE);
            ctx.lineTo(W, y * TILE);
            ctx.stroke();
        }

        // rocks
        for (const r of this.rocks) {
            ctx.fillStyle = '#5a6478';
            ctx.fillRect(r.x * TILE + 3, r.y * TILE + 3, TILE - 6, TILE - 6);
            ctx.fillStyle = '#3d4557';
            ctx.fillRect(r.x * TILE + 8, r.y * TILE + 8, TILE - 16, TILE - 16);
        }

        // crystals
        for (const c of this.crystalList) {
            const cx = c.x * TILE + TILE / 2;
            const cy = c.y * TILE + TILE / 2;
            ctx.fillStyle = '#5fe3ff';
            ctx.beginPath();
            ctx.moveTo(cx, cy - 10);
            ctx.lineTo(cx + 8, cy);
            ctx.lineTo(cx, cy + 10);
            ctx.lineTo(cx - 8, cy);
            ctx.closePath();
            ctx.fill();
        }

        // rover
        const px = this.playerX * TILE;
        const py = this.playerY * TILE;
        ctx.fillStyle = '#ffd166';
        ctx.fillRect(px + 4, py + 4, TILE - 8, TILE - 8);
        ctx.fillStyle = '#1b2233';
        ctx.fillRect(px + 10, py + 10, TILE - 20, TILE - 20);

        // HUD
        ctx.fillStyle = '#e6edf7';
        ctx.font = '14px monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(`Score ${this.score}`, 8, 6);
        ctx.textAlign = 'right';
        ctx.fillText(`O2 ${this.oxygen}`, W - 8, 6);

        if (this.phase === 'menu') {
            this._overlay('MOON MINER', 'Press SPACE to start');
        } else if (this.phase === 'gameover') {
            this._overlay('GAME OVER', `Score ${this.score} — Press ENTER to restart`);
        }
    }

    _overlay(title, sub) {
        const ctx = this.ctx;
        ctx.fillStyle = 'rgba(0,0,0,0.65)';
        ctx.fillRect(0, 0, W, H);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#5fe3ff';
        ctx.font = 'bold 34px monospace';
        ctx.fillText(title, W / 2, H / 2 - 24);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '15px monospace';
        ctx.fillText(sub, W / 2, H / 2 + 20);
    }

    start() {
        this.loop.start();
    }

    stop() {
        this.loop.stop();
        if (this.input && this.input.destroy) this.input.destroy();
    }
}

let game = null;
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    game = new MoonMinerBrowser();
    game.start();
    window.__GAME_TEST__ = {
        getState: () => game.observe(),
        step: (ticks = 1) => game.step(ticks)
    };
}

export default MoonMinerBrowser;