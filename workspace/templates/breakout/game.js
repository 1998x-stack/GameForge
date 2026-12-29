// Breakout Game — Using utils.js GameLoop + InputManager
// Paddle, ball physics, brick grid, score, lives, power-ups

const uiText = typeof starterText === 'function' ? starterText : english => english;
const DESIGN_W = 600;
const DESIGN_H = 750;

const COLORS = {
    bg: '#0f0f23',
    paddle: '#4ecca3',
    ball: '#fff',
    brick: ['#e84545', '#e8a045', '#e8d445', '#45e8a0', '#4580e8'],
    text: '#fff',
    subtitle: '#aaa'
};

const PADDLE_W = 80;
const PADDLE_H = 12;
const BALL_R = 6;
const BRICK_W = 50;
const BRICK_H = 18;
const BRICK_PAD = 4;
const BRICK_ROWS = 8;
const BRICK_COLS = 10;
const BRICK_TOP = 60;
const BRICK_LEFT = (DESIGN_W - (BRICK_W + BRICK_PAD) * BRICK_COLS + BRICK_PAD) / 2;
const BALL_SPEED_BASE = 350;

const POWERUP_TYPES = [
    { type: 'wide', color: '#e8d445', duration: 8, label: 'WIDE' },
    { type: 'slow', color: '#4580e8', duration: 6, label: 'SLOW' },
    { type: 'life', color: '#e84545', duration: 0, label: '+1 UP' }
];

export default class BreakoutGame {
    constructor() {
        this.canvas = setupCanvas('gameCanvas', DESIGN_W, DESIGN_H);
        this.ctx = this.canvas.getContext('2d');
        this.input = new InputManager(this.canvas);

        this.state = 'menu'; // menu | playing | paused | gameover | win
        this.score = 0;
        this.lives = 3;
        this.level = 1;
        this.highScore = parseInt(localStorage.getItem('breakoutHighScore') || '0');

        this.paddle = { x: 0, y: 0, w: PADDLE_W, h: PADDLE_H };
        this.ball = { x: 0, y: 0, r: BALL_R, vx: 0, vy: 0, stuck: true };
        this.bricks = [];
        this.powerups = [];
        this.activePowerups = {};

        // Track previous mouse button state for click detection
        this._prevMouseDown = false;

        this.loop = new GameLoop((dt) => {
            this.update(dt);
            this.updateBest?.();
            this.render();
            this.input.endFrame();
        });
    }

    startGame() {
        this.score = 0;
        this.lives = 3;
        this.level = 1;
        this.activePowerups = {};
        this.state = 'playing';
        this.setupLevel();
    }

    nextLevel() {
        this.level++;
        this.activePowerups = {};
        this.state = 'playing';
        this.setupLevel();
    }

    setupLevel() {
        this.powerups = [];
        this.paddle.w = PADDLE_W;
        this.buildBricks();
        this.paddle.x = (DESIGN_W - this.paddle.w) / 2;
        this.paddle.y = DESIGN_H - 40;
        this.lastPointerX = this.input.mouse.x;
        this.resetBall();
    }

    buildBricks() {
        this.bricks = [];
        const rows = Math.min(BRICK_ROWS, 3 + this.level * 2);
        for (let row = 0; row < rows; row++) {
            for (let col = 0; col < BRICK_COLS; col++) {
                const strength = Math.max(1, rows - row - Math.floor(this.level / 2));
                this.bricks.push({
                    x: BRICK_LEFT + col * (BRICK_W + BRICK_PAD),
                    y: BRICK_TOP + row * (BRICK_H + BRICK_PAD),
                    w: BRICK_W,
                    h: BRICK_H,
                    row: row,
                    col: col,
                    color: COLORS.brick[row % COLORS.brick.length],
                    strength: strength,
                    alive: true
                });
            }
        }
    }

    resetBall() {
        this.ball.stuck = true;
        this.ball.x = this.paddle.x + this.paddle.w / 2;
        this.ball.y = this.paddle.y - this.ball.r;
    }

    launchBall() {
        this.ball.stuck = false;
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * 0.8;
        const speed = BALL_SPEED_BASE;
        this.ball.vx = Math.cos(angle) * speed;
        this.ball.vy = Math.sin(angle) * speed;
    }

    spawnPowerup(x, y) {
        if (Math.random() > 0.2) return;
        const type = POWERUP_TYPES[Math.floor(Math.random() * POWERUP_TYPES.length)];
        this.powerups.push({
            x: x - 12, y: y - 7, w: 24, h: 14,
            type: type.type,
            color: type.color,
            label: type.label,
            duration: type.duration,
            vy: 120
        });
    }

    update(dt) {
        if (this.input.justPressed('KeyP')) {
            if (this.state === 'playing') { this.state = 'paused'; return; }
            if (this.state === 'paused') { this.state = 'playing'; return; }
        }

        if (this.state === 'paused') return;

        // Handle state transitions via keyboard
        if (this.input.justPressed('Space') || this.input.justPressed('Enter')) {
            if (this.state === 'menu') { this.startGame(); return; }
            if (this.state === 'gameover') { this.startGame(); return; }
            if (this.state === 'win') { this.nextLevel(); return; }
            if (this.state === 'playing' && this.ball.stuck) { this.launchBall(); return; }
        }

        // Handle mouse click for state transitions
        const mouseDown = this.input.mouse.buttons[0] === true;
        const mouseClicked = mouseDown && !this._prevMouseDown;
        this._prevMouseDown = mouseDown;

        if (mouseClicked) {
            if (this.state === 'menu') { this.startGame(); return; }
            if (this.state === 'gameover') { this.startGame(); return; }
            if (this.state === 'win') { this.nextLevel(); return; }
            if (this.state === 'playing' && this.ball.stuck) { this.launchBall(); return; }
        }

        if (this.state !== 'playing') return;

        let targetX = this.paddle.x;
        if (this.input.mouse.x !== this.lastPointerX) {
            this.lastPointerX = this.input.mouse.x;
            targetX = this.input.mouse.x - this.paddle.w / 2;
        }
        if (this.input.touches.length) targetX = this.input.touches[0].x - this.paddle.w / 2;
        if (this.input.justPressed('ArrowLeft') || this.input.isDown('ArrowLeft')) targetX = this.paddle.x - 400 * dt;
        if (this.input.justPressed('ArrowRight') || this.input.isDown('ArrowRight')) targetX = this.paddle.x + 400 * dt;
        this.paddle.x = clamp(targetX, 0, DESIGN_W - this.paddle.w);

        for (const key of Object.keys(this.activePowerups)) {
            if (this.activePowerups[key].duration > 0) {
                this.activePowerups[key].remaining -= dt;
                if (this.activePowerups[key].remaining <= 0) {
                    this.removePowerup(key);
                }
            }
        }

        if (this.ball.stuck) {
            this.resetBall();
        } else {
            // Use short steps so even on a slow frame we hit the near face
            // of a brick before the centre of the ball can enter it.
            const travel = dt * (this.activePowerups.slow ? 0.6 : 1);
            const steps = Math.max(1, Math.ceil(Math.hypot(this.ball.vx, this.ball.vy) * travel / (this.ball.r * 0.75)));
            for (let i = 0; i < steps; i++) {
                this.moveBall(travel / steps);
                if (this.state !== 'playing' || this.ball.stuck) break;
            }
        }
        if (this.state !== 'playing') return;

        for (let i = this.powerups.length - 1; i >= 0; i--) {
            const pu = this.powerups[i];
            pu.y += pu.vy * dt;

            if (pu.y + pu.h >= this.paddle.y &&
                pu.y <= this.paddle.y + this.paddle.h &&
                pu.x + pu.w >= this.paddle.x &&
                pu.x <= this.paddle.x + this.paddle.w) {
                this.activatePowerup(pu);
                this.powerups.splice(i, 1);
                continue;
            }

            if (pu.y > DESIGN_H) {
                this.powerups.splice(i, 1);
            }
        }
    }

    moveBall(dt) {
        const ball = this.ball;
        ball.x += ball.vx * dt;
        ball.y += ball.vy * dt;
        if (ball.x < ball.r || ball.x > DESIGN_W - ball.r) {
            ball.x = clamp(ball.x, ball.r, DESIGN_W - ball.r);
            ball.vx *= -1;
        }
        if (ball.y < ball.r) {
            ball.y = ball.r;
            ball.vy = Math.abs(ball.vy);
        }
        if (ball.y + ball.r > DESIGN_H) {
            this.lives--;
            if (this.lives <= 0) {
                this.state = 'gameover';
                this.saveHighScore();
            } else {
                this.resetBall();
            }
            return;
        }

        const paddle = this.paddle;
        if (ball.vy > 0 && ball.y + ball.r >= paddle.y && ball.y <= paddle.y &&
            ball.x >= paddle.x - ball.r && ball.x <= paddle.x + paddle.w + ball.r) {
            // Measure from the upward normal. Left hits must travel left.
            const hit = clamp((ball.x - paddle.x) / paddle.w, 0, 1);
            const angle = (hit - 0.5) * Math.PI * 0.75;
            const speed = Math.hypot(ball.vx, ball.vy);
            ball.vx = Math.sin(angle) * speed;
            ball.vy = -Math.cos(angle) * speed;
            ball.y = paddle.y - ball.r;
        }

        for (const brick of this.bricks) {
            if (!brick.alive) continue;
            const dx = ball.x - clamp(ball.x, brick.x, brick.x + brick.w);
            const dy = ball.y - clamp(ball.y, brick.y, brick.y + brick.h);
            const distance2 = dx * dx + dy * dy;
            if (distance2 >= ball.r * ball.r || !distance2) continue;
            const distance = Math.sqrt(distance2);
            const nx = dx / distance;
            const ny = dy / distance;
            const approaching = ball.vx * nx + ball.vy * ny;
            if (approaching >= 0) continue;
            ball.x += nx * (ball.r - distance);
            ball.y += ny * (ball.r - distance);
            ball.vx -= 2 * approaching * nx;
            ball.vy -= 2 * approaching * ny;

            brick.strength--;
            if (brick.strength <= 0) {
                brick.alive = false;
                this.score += 10 * this.level;
                this.spawnPowerup(brick.x + brick.w / 2, brick.y + brick.h / 2);
            } else {
                this.score += 5;
            }
            this.highScore = Math.max(this.highScore, this.score);
            if (this.bricks.every(b => !b.alive)) {
                this.state = 'win';
                this.saveHighScore();
            }
            break;
        }
    }

    activatePowerup(pu) {
        switch (pu.type) {
            case 'life':
                this.lives++;
                break;
            case 'wide':
                this.activePowerups['wide'] = {
                    duration: POWERUP_TYPES[0].duration,
                    remaining: POWERUP_TYPES[0].duration
                };
                this.resizePaddle(PADDLE_W * 1.5);
                break;
            case 'slow':
                this.activePowerups['slow'] = {
                    duration: POWERUP_TYPES[1].duration,
                    remaining: POWERUP_TYPES[1].duration
                };
                break;
        }
    }

    removePowerup(key) {
        delete this.activePowerups[key];
        if (key === 'wide') this.resizePaddle(PADDLE_W);
    }

    resizePaddle(width) {
        const center = this.paddle.x + this.paddle.w / 2;
        this.paddle.w = width;
        this.paddle.x = clamp(center - width / 2, 0, DESIGN_W - width);
        if (this.ball.stuck) this.resetBall();
    }

    saveHighScore() {
        if (this.score > parseInt(localStorage.getItem('breakoutHighScore') || '0')) {
            localStorage.setItem('breakoutHighScore', String(this.score));
        }
    }

    render() {
        const ctx = this.ctx;
        ctx.clearRect(0, 0, DESIGN_W, DESIGN_H);

        ctx.fillStyle = COLORS.bg;
        ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

        // Bricks
        for (const brick of this.bricks) {
            if (!brick.alive) continue;
            ctx.fillStyle = brick.color;
            ctx.fillRect(brick.x, brick.y, brick.w, brick.h);

            ctx.fillStyle = 'rgba(255,255,255,0.15)';
            ctx.fillRect(brick.x, brick.y, brick.w, 3);

            if (brick.strength > 1) {
                ctx.fillStyle = 'rgba(255,255,255,0.4)';
                ctx.font = 'bold 13px monospace';
                ctx.textAlign = 'center';
                ctx.fillText(String(brick.strength), brick.x + brick.w / 2, brick.y + brick.h - 5);
            }
        }

        // Power-ups
        for (const pu of this.powerups) {
            ctx.fillStyle = pu.color;
            ctx.fillRect(pu.x, pu.y, pu.w, pu.h);
            ctx.fillStyle = '#fff';
            ctx.font = 'bold 10px monospace';
            ctx.textAlign = 'center';
            ctx.fillText(uiText(pu.label, { wide: '加宽', slow: '减速', life: '+1' }[pu.type]), pu.x + pu.w / 2, pu.y + 10, pu.w - 2);
        }

        // Paddle
        ctx.fillStyle = COLORS.paddle;
        ctx.fillRect(this.paddle.x, this.paddle.y, this.paddle.w, this.paddle.h);

        // Ball
        ctx.fillStyle = COLORS.ball;
        ctx.beginPath();
        ctx.arc(this.ball.x, this.ball.y, this.ball.r, 0, Math.PI * 2);
        ctx.fill();

        // HUD
        ctx.fillStyle = COLORS.text;
        ctx.font = 'bold 18px monospace';
        ctx.textAlign = 'left';
        ctx.fillText(uiText(`Score: ${this.score}`, `得分 ${this.score}`), 10, 20);
        ctx.textAlign = 'right';
        ctx.fillText(uiText(`Hi: ${this.highScore}`, `最高 ${this.highScore}`), DESIGN_W - 10, 20);
        ctx.textAlign = 'center';
        ctx.fillText(uiText(`Level ${this.level}`, `第 ${this.level} 关`), DESIGN_W / 2, 20);
        ctx.textAlign = 'left';
        for (let i = 0; i < this.lives; i++) {
            ctx.beginPath();
            ctx.arc(20 + i * 20, 38, 4, 0, Math.PI * 2);
            ctx.fill();
        }

        // Active powerup indicators
        let puX = DESIGN_W - 10;
        for (const [key, data] of Object.entries(this.activePowerups)) {
            if (data.duration > 0) {
                ctx.fillStyle = 'rgba(255,255,255,0.85)';
                ctx.font = 'bold 13px monospace';
                ctx.textAlign = 'right';
                const effect = uiText(key.toUpperCase(), key === 'slow' ? '减速' : '加宽');
                ctx.fillText(`${effect} ${Math.ceil(data.remaining)}s`, puX, 43);
                puX -= 95;
            }
        }

        // State overlays
        if (this.state === 'menu') {
            this.drawOverlay(uiText('BREAKOUT', '打砖块'), uiText('Tap, click or press SPACE to start', '点击画面或按空格开始'));
        } else if (this.state === 'playing' && this.ball.stuck) {
            ctx.fillStyle = '#e2e8f0';
            ctx.textAlign = 'center';
            ctx.font = 'bold 17px monospace';
            ctx.fillText(uiText('Press SPACE or tap Serve', '按空格或轻触发球'), DESIGN_W / 2, DESIGN_H - 100);
        } else if (this.state === 'paused') {
            this.drawOverlay(uiText('PAUSED', '已暂停'), uiText('Press P to resume', '按 P 或轻触 Ⅱ 继续'));
        } else if (this.state === 'gameover') {
            this.drawOverlay(uiText('GAME OVER', '游戏结束'), uiText(`Score: ${this.score}  Press SPACE to restart`, `得分 ${this.score}  ·  轻触或按空格重玩`));
        } else if (this.state === 'win') {
            this.drawOverlay(uiText('LEVEL COMPLETE!', '关卡完成！'), uiText(`Score: ${this.score}  Press SPACE for next level`, `得分 ${this.score}  ·  轻触或按空格进入下一关`));
        }
    }

    drawOverlay(title, subtitle) {
        const ctx = this.ctx;
        ctx.fillStyle = 'rgba(0,0,0,0.6)';
        ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = COLORS.paddle;
        ctx.font = 'bold 36px monospace';
        ctx.fillText(title, DESIGN_W / 2, DESIGN_H / 2 - 30);
        ctx.fillStyle = COLORS.subtitle;
        ctx.font = 'bold 18px monospace';
        ctx.fillText(subtitle, DESIGN_W / 2, DESIGN_H / 2 + 15, DESIGN_W - 24);
    }

    // === Public API ===

    start() {
        this.loop.start();
    }

    stop() {
        this.loop.stop();
        this.removeControls?.();
        this.input.destroy();
    }
}

// Auto-start when loaded in the build pipeline
const game = new BreakoutGame();
if (typeof installGameControls === 'function') game.removeControls = installGameControls(game, [['ArrowLeft','←','Left'], ['ArrowRight','→','Right'], ['Space','Serve'], ['KeyP','Ⅱ','Pause']]);
game.start();

// Read-only scalar testing bridge (Stage 2.2). Never expose secrets or objects.
window.__GAME_TEST__ = {
    getState: () => ({
        phase: game.state,
        best: game.highScore,
        paddleX: Math.round(game.paddle.x),
        launched: !game.ball.stuck,
        lives: game.lives,
        score: game.score,
        gameOver: game.state === 'gameover'
    })
};
