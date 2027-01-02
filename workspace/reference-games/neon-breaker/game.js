// Neon Breaker — deterministic core + browser shell
const DESIGN_W = 600;
const DESIGN_H = 750;
const DT = 1 / 60;

const PADDLE_W = 90;
const PADDLE_H = 12;
const PADDLE_Y = DESIGN_H - 46;
const PADDLE_SPEED = 420;
const BALL_R = 6;
const BALL_SPEED = 330;
const BRICK_ROWS = 5;
const BRICK_COLS = 10;
const BRICK_W = 50;
const BRICK_H = 18;
const BRICK_PAD = 4;
const BRICK_TOP = 70;
const BRICK_LEFT = (DESIGN_W - (BRICK_W + BRICK_PAD) * BRICK_COLS + BRICK_PAD) / 2;

const COLORS = {
    bg: '#0b0b1a',
    paddle: '#4ecca3',
    ball: '#ffffff',
    brick: ['#ff3b6b', '#ff9f43', '#ffe14d', '#4ee8a0', '#4d9bff'],
    text: '#ffffff',
    dim: '#8a8ab0'
};

const nbClamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export class NeonBreakerCore {
    constructor(seed = 20260201) {
        this.reset(seed);
    }

    reset(seed = 20260201) {
        this.seed = (seed >>> 0) || 1;
        this.rngState = this.seed;
        this.phase = 'menu';
        this.score = 0;
        this.lives = 3;
        this.level = 1;
        this.gameOver = false;
        this.time = 0;
        this.paddleX = (DESIGN_W - PADDLE_W) / 2;
        this.ballX = this.paddleX + PADDLE_W / 2;
        this.ballY = PADDLE_Y - BALL_R;
        this.ballVX = 0;
        this.ballVY = 0;
        this.ballStuck = true;
        this.bricks = [];
        this._buildBricks();
        return this;
    }

    _rand() {
        let x = this.rngState >>> 0;
        x ^= x << 13; x >>>= 0;
        x ^= x >>> 17;
        x ^= x << 5; x >>>= 0;
        this.rngState = x || 1;
        return this.rngState / 4294967296;
    }

    _buildBricks() {
        this.bricks = [];
        for (let r = 0; r < BRICK_ROWS; r++) {
            for (let c = 0; c < BRICK_COLS; c++) {
                const hp = 1 + Math.floor(this._rand() * 2) + (r < 1 ? 1 : 0);
                this.bricks.push({
                    x: BRICK_LEFT + c * (BRICK_W + BRICK_PAD),
                    y: BRICK_TOP + r * (BRICK_H + BRICK_PAD),
                    w: BRICK_W,
                    h: BRICK_H,
                    hp: hp,
                    maxHp: hp,
                    row: r,
                    col: c,
                    alive: true
                });
            }
        }
    }

    _resetBall() {
        this.ballStuck = true;
        this.ballVX = 0;
        this.ballVY = 0;
        this.ballX = this.paddleX + PADDLE_W / 2;
        this.ballY = PADDLE_Y - BALL_R;
    }

    _startGame() {
        this.score = 0;
        this.lives = 3;
        this.level = 1;
        this.gameOver = false;
        this.time = 0;
        this.paddleX = (DESIGN_W - PADDLE_W) / 2;
        this._buildBricks();
        this._resetBall();
        this.phase = 'playing';
    }

    _launch() {
        if (!this.ballStuck) return;
        this.ballStuck = false;
        const spread = (this._rand() - 0.5) * 0.7;
        const angle = -Math.PI / 2 + spread;
        this.ballVX = Math.cos(angle) * BALL_SPEED;
        this.ballVY = Math.sin(angle) * BALL_SPEED;
    }

    _nextLevel() {
        this.level++;
        this._buildBricks();
        this._resetBall();
    }

    _loseLife() {
        this.lives--;
        if (this.lives <= 0) {
            this.lives = 0;
            this.gameOver = true;
            this.phase = 'gameover';
        } else {
            this._resetBall();
        }
    }

    step(ticks = 1, input = null) {
        for (let i = 0; i < ticks; i++) this._tick(input);
        return this;
    }

    _tick(input) {
        const inp = input || {};
        if (this.phase === 'menu') {
            if (inp.start) this._startGame();
            return;
        }
        if (this.phase === 'gameover') {
            if (inp.restart) this._startGame();
            return;
        }
        this.time += DT;

        if (inp.left) this.paddleX -= PADDLE_SPEED * DT;
        if (inp.right) this.paddleX += PADDLE_SPEED * DT;
        this.paddleX = nbClamp(this.paddleX, 0, DESIGN_W - PADDLE_W);

        if (this.ballStuck) {
            this.ballX = this.paddleX + PADDLE_W / 2;
            this.ballY = PADDLE_Y - BALL_R;
            if (inp.launch) this._launch();
            return;
        }

        const speed = Math.hypot(this.ballVX, this.ballVY);
        const steps = Math.max(1, Math.ceil(speed * DT / (BALL_R * 0.8)));
        const sdt = DT / steps;
        for (let s = 0; s < steps; s++) {
            if (this.phase !== 'playing' || this.ballStuck) break;
            this._moveBall(sdt);
        }
    }

    _moveBall(dt) {
        this.ballX += this.ballVX * dt;
        this.ballY += this.ballVY * dt;

        if (this.ballX - BALL_R < 0) {
            this.ballX = BALL_R;
            this.ballVX = Math.abs(this.ballVX);
        } else if (this.ballX + BALL_R > DESIGN_W) {
            this.ballX = DESIGN_W - BALL_R;
            this.ballVX = -Math.abs(this.ballVX);
        }
        if (this.ballY - BALL_R < 0) {
            this.ballY = BALL_R;
            this.ballVY = Math.abs(this.ballVY);
        }
        if (this.ballY - BALL_R > DESIGN_H) {
            this._loseLife();
            return;
        }

        if (this.ballVY > 0 &&
            this.ballY + BALL_R >= PADDLE_Y &&
            this.ballY - BALL_R <= PADDLE_Y + PADDLE_H &&
            this.ballX >= this.paddleX - BALL_R &&
            this.ballX <= this.paddleX + PADDLE_W + BALL_R) {
            const hit = nbClamp((this.ballX - this.paddleX) / PADDLE_W, 0, 1);
            const angle = (hit - 0.5) * Math.PI * 0.7;
            const sp = Math.max(BALL_SPEED, Math.hypot(this.ballVX, this.ballVY));
            this.ballVX = Math.sin(angle) * sp;
            this.ballVY = -Math.cos(angle) * sp;
            this.ballY = PADDLE_Y - BALL_R;
        }

        for (const b of this.bricks) {
            if (!b.alive) continue;
            const cx = nbClamp(this.ballX, b.x, b.x + b.w);
            const cy = nbClamp(this.ballY, b.y, b.y + b.h);
            const dx = this.ballX - cx;
            const dy = this.ballY - cy;
            const d2 = dx * dx + dy * dy;
            if (d2 > BALL_R * BALL_R) continue;

            let nx = 0, ny = 0;
            if (d2 > 0.0001) {
                const d = Math.sqrt(d2);
                nx = dx / d; ny = dy / d;
                this.ballX += nx * (BALL_R - d);
                this.ballY += ny * (BALL_R - d);
            } else {
                const left = this.ballX - b.x;
                const right = b.x + b.w - this.ballX;
                const top = this.ballY - b.y;
                const bottom = b.y + b.h - this.ballY;
                const m = Math.min(left, right, top, bottom);
                if (m === left) { nx = -1; this.ballX = b.x - BALL_R; }
                else if (m === right) { nx = 1; this.ballX = b.x + b.w + BALL_R; }
                else if (m === top) { ny = -1; this.ballY = b.y - BALL_R; }
                else { ny = 1; this.ballY = b.y + b.h + BALL_R; }
            }
            const approach = this.ballVX * nx + this.ballVY * ny;
            if (approach < 0) {
                this.ballVX -= 2 * approach * nx;
                this.ballVY -= 2 * approach * ny;
            }
            b.hp--;
            if (b.hp <= 0) {
                b.alive = false;
                this.score += 10;
            }
            break;
        }

        if (this.bricks.every(b => !b.alive)) {
            this._nextLevel();
        }
    }

    observe() {
        return {
            phase: this.phase,
            score: this.score,
            lives: this.lives,
            level: this.level,
            bricks: this.bricks.filter(b => b.alive).length,
            paddleX: this.paddleX,
            ballX: this.ballX,
            ballY: this.ballY,
            gameOver: this.gameOver,
            time: this.time
        };
    }

    snapshot() {
        return JSON.parse(JSON.stringify({
            seed: this.seed,
            rngState: this.rngState,
            phase: this.phase,
            score: this.score,
            lives: this.lives,
            level: this.level,
            gameOver: this.gameOver,
            time: this.time,
            paddleX: this.paddleX,
            ballX: this.ballX,
            ballY: this.ballY,
            ballVX: this.ballVX,
            ballVY: this.ballVY,
            ballStuck: this.ballStuck,
            bricks: this.bricks
        }));
    }

    restore(snap) {
        const s = JSON.parse(JSON.stringify(snap));
        this.seed = s.seed;
        this.rngState = s.rngState;
        this.phase = s.phase;
        this.score = s.score;
        this.lives = s.lives;
        this.level = s.level;
        this.gameOver = s.gameOver;
        this.time = s.time;
        this.paddleX = s.paddleX;
        this.ballX = s.ballX;
        this.ballY = s.ballY;
        this.ballVX = s.ballVX;
        this.ballVY = s.ballVY;
        this.ballStuck = s.ballStuck;
        this.bricks = s.bricks;
        return this;
    }
}

class NeonBreakerBrowser extends NeonBreakerCore {
    constructor() {
        super(20260201);
        this.canvas = setupCanvas('gameCanvas', DESIGN_W, DESIGN_H);
        this.ctx = this.canvas.getContext('2d');
        this.input = new InputManager(this.canvas);
        this.sound = typeof SoundManager === 'function' ? new SoundManager() : null;
        this._prevKeys = {};
        this._acc = 0;
        this._fixed = /[?&]fixed=1/.test((typeof location !== 'undefined' && location.search) || '');
        this._loop = new GameLoop((dt) => this._frame(dt));
        this._loop.start();
    }

    _edges() {
        const down = (k) => this.input.isDown(k) || this.input.justPressed(k);
        const edge = (k) => {
            const now = !!down(k);
            const was = !!this._prevKeys[k];
            this._prevKeys[k] = now;
            return now && !was;
        };
        const spaceEdge = edge('Space');
        return {
            left: down('ArrowLeft'),
            right: down('ArrowRight'),
            start: spaceEdge,
            launch: spaceEdge,
            restart: edge('Enter')
        };
    }

    _frame(dt) {
        const inp = this._edges();
        if (this._fixed) {
            this._acc += Math.min(dt, 0.25);
            let guard = 0;
            while (this._acc >= DT && guard++ < 8) {
                this.step(1, inp);
                this._acc -= DT;
                inp.start = inp.launch = inp.restart = false;
            }
        } else {
            this.step(1, inp);
        }
        this.render();
        if (this.input.endFrame) this.input.endFrame();
    }

    render() {
        const ctx = this.ctx;
        ctx.fillStyle = COLORS.bg;
        ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

        for (const b of this.bricks) {
            if (!b.alive) continue;
            const base = COLORS.brick[b.row % COLORS.brick.length];
            ctx.fillStyle = base;
            ctx.globalAlpha = 0.45 + 0.55 * (b.hp / b.maxHp);
            ctx.fillRect(b.x, b.y, b.w, b.h);
            ctx.globalAlpha = 1;
            ctx.fillStyle = 'rgba(255,255,255,0.18)';
            ctx.fillRect(b.x, b.y, b.w, 3);
        }

        ctx.fillStyle = COLORS.paddle;
        ctx.fillRect(this.paddleX, PADDLE_Y, PADDLE_W, PADDLE_H);

        ctx.beginPath();
        ctx.arc(this.ballX, this.ballY, BALL_R, 0, Math.PI * 2);
        ctx.fillStyle = COLORS.ball;
        ctx.fill();

        ctx.fillStyle = COLORS.text;
        ctx.font = '16px monospace';
        ctx.textAlign = 'left';
        ctx.fillText('SCORE ' + this.score, 16, 28);
        ctx.textAlign = 'center';
        ctx.fillText('LEVEL ' + this.level, DESIGN_W / 2, 28);
        ctx.textAlign = 'right';
        ctx.fillText('LIVES ' + this.lives, DESIGN_W - 16, 28);

        if (this.phase === 'menu') {
            ctx.textAlign = 'center';
            ctx.fillStyle = COLORS.text;
            ctx.font = 'bold 34px monospace';
            ctx.fillText('NEON BREAKER', DESIGN_W / 2, DESIGN_H / 2 - 30);
            ctx.font = '16px monospace';
            ctx.fillStyle = COLORS.dim;
            ctx.fillText('PRESS SPACE TO START', DESIGN_W / 2, DESIGN_H / 2 + 10);
        } else if (this.phase === 'gameover') {
            ctx.textAlign = 'center';
            ctx.fillStyle = COLORS.text;
            ctx.font = 'bold 34px monospace';
            ctx.fillText('GAME OVER', DESIGN_W / 2, DESIGN_H / 2 - 30);
            ctx.font = '16px monospace';
            ctx.fillStyle = COLORS.dim;
            ctx.fillText('SCORE ' + this.score, DESIGN_W / 2, DESIGN_H / 2 + 4);
            ctx.fillText('PRESS ENTER TO RESTART', DESIGN_W / 2, DESIGN_H / 2 + 34);
        } else if (this.ballStuck) {
            ctx.textAlign = 'center';
            ctx.fillStyle = COLORS.dim;
            ctx.font = '14px monospace';
            ctx.fillText('PRESS SPACE TO LAUNCH', DESIGN_W / 2, DESIGN_H - 16);
        }
    }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const boot = () => {
        const game = new NeonBreakerBrowser();
        window.__NEON_BREAKER__ = game;
        window.__GAME_TEST__ = {
            getState: () => game.observe(),
            step: (ticks = 1, input = null) => {
                game.step(ticks, input);
                game.render();
                return game.observe();
            }
        };
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
}