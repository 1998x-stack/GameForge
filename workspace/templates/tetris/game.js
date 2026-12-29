// Tetris Game — Using utils.js GameLoop + InputManager
// All 7 tetrominoes, SRS rotation, wall kicks, line clearing, scoring, levels

const uiText = typeof starterText === 'function' ? starterText : english => english;
const COLS = 10;
const ROWS = 20;
const TILE = 30;
const DESIGN_W = COLS * TILE + 160;
const DESIGN_H = ROWS * TILE;
const PREVIEW_SIZE = 20;

const TETROMINOES = {
    I: {
        shapes: [
            [[0,0,0,0],[1,1,1,1],[0,0,0,0],[0,0,0,0]],
            [[0,0,1,0],[0,0,1,0],[0,0,1,0],[0,0,1,0]],
            [[0,0,0,0],[0,0,0,0],[1,1,1,1],[0,0,0,0]],
            [[0,1,0,0],[0,1,0,0],[0,1,0,0],[0,1,0,0]]
        ],
        color: '#45e8d4'
    },
    O: {
        shapes: [[[1,1],[1,1]],[[1,1],[1,1]],[[1,1],[1,1]],[[1,1],[1,1]]],
        color: '#e8d445'
    },
    T: {
        shapes: [
            [[0,1,0],[1,1,1],[0,0,0]],
            [[0,1,0],[0,1,1],[0,1,0]],
            [[0,0,0],[1,1,1],[0,1,0]],
            [[0,1,0],[1,1,0],[0,1,0]]
        ],
        color: '#a045e8'
    },
    S: {
        shapes: [
            [[0,1,1],[1,1,0],[0,0,0]],
            [[0,1,0],[0,1,1],[0,0,1]],
            [[0,0,0],[0,1,1],[1,1,0]],
            [[1,0,0],[1,1,0],[0,1,0]]
        ],
        color: '#45e86d'
    },
    Z: {
        shapes: [
            [[1,1,0],[0,1,1],[0,0,0]],
            [[0,0,1],[0,1,1],[0,1,0]],
            [[0,0,0],[1,1,0],[0,1,1]],
            [[0,1,0],[1,1,0],[1,0,0]]
        ],
        color: '#e84545'
    },
    J: {
        shapes: [
            [[1,0,0],[1,1,1],[0,0,0]],
            [[0,1,1],[0,1,0],[0,1,0]],
            [[0,0,0],[1,1,1],[0,0,1]],
            [[0,1,0],[0,1,0],[1,1,0]]
        ],
        color: '#4580e8'
    },
    L: {
        shapes: [
            [[0,0,1],[1,1,1],[0,0,0]],
            [[0,1,0],[0,1,0],[0,1,1]],
            [[0,0,0],[1,1,1],[1,0,0]],
            [[1,1,0],[0,1,0],[0,1,0]]
        ],
        color: '#e8a045'
    }
};

const WALL_KICKS_JLSTZ = [
    [[0,0],[-1,0],[-1,1],[0,-2],[-1,-2]],
    [[0,0],[1,0],[1,-1],[0,2],[1,2]],
    [[0,0],[1,0],[1,1],[0,-2],[1,-2]],
    [[0,0],[-1,0],[-1,-1],[0,2],[-1,2]]
];

const WALL_KICKS_I = [
    [[0,0],[-2,0],[1,0],[-2,-1],[1,2]],
    [[0,0],[-1,0],[2,0],[-1,2],[2,-1]],
    [[0,0],[2,0],[-1,0],[2,1],[-1,-2]],
    [[0,0],[1,0],[-2,0],[1,-2],[-2,1]]
];

const LINE_POINTS = [0, 100, 300, 500, 800];
const LEVEL_SPEEDS = [0.8, 0.72, 0.63, 0.55, 0.47, 0.38, 0.30, 0.22, 0.15, 0.10];
const PIECE_NAMES = ['I', 'O', 'T', 'S', 'Z', 'J', 'L'];

export default class TetrisGame {
    constructor() {
        this.canvas = setupCanvas('gameCanvas', DESIGN_W, DESIGN_H);
        this.ctx = this.canvas.getContext('2d');
        this.input = new InputManager(this.canvas);

        this.state = 'menu';
        this.score = 0;
        this.level = 1;
        this.lines = 0;
        this.highScore = parseInt(localStorage.getItem('tetrisHighScore') || '0');

        this.board = Array.from({ length: ROWS }, () => new Array(COLS).fill(0));
        this.repeatTime = 0;
        this.repeatDirection = 0;
        this.softDropTime = 0;
        this.bag = [];
        this.currentPiece = null;
        this.nextPiece = null;
        this.dropTimer = 0;
        this.lockTimer = 0;
        this.lockMoves = 0;
        this.lockMaxMoves = 15;
        this.isLocking = false;
        this.combo = -1;

        this.loop = new GameLoop((dt) => {
            this.update(dt);
            this.updateBest?.();
            this.render();
            this.input.endFrame();
        });
    }

    startGame() {
        this.score = 0;
        this.level = 1;
        this.lines = 0;
        this.combo = -1;
        this.board = [];
        for (let r = 0; r < ROWS; r++) {
            this.board[r] = new Array(COLS).fill(0);
        }
        this.bag = [];
        this.dropTimer = 0;
        this.repeatDirection = 0;
        this.repeatTime = 0;
        this.softDropTime = 0;
        this.state = 'playing';
        this.nextPiece = this._spawnPiece();
        this._advancePiece();
    }

    _fillBag() {
        const bag = [...PIECE_NAMES];
        for (let i = bag.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [bag[i], bag[j]] = [bag[j], bag[i]];
        }
        this.bag = bag;
    }

    _spawnPiece() {
        if (this.bag.length === 0) this._fillBag();
        const name = this.bag.pop();
        const data = TETROMINOES[name];
        return {
            name: name,
            shape: data.shapes[0],
            shapes: data.shapes,
            color: data.color,
            rotation: 0,
            x: Math.floor((COLS - data.shapes[0][0].length) / 2),
            y: 0
        };
    }

    _advancePiece() {
        this.currentPiece = this.nextPiece;
        this.nextPiece = this._spawnPiece();
        this.dropTimer = 0;
        this.isLocking = false;
        this.lockTimer = 0;
        this.lockMoves = 0;

        if (this._collides(this.currentPiece.shape, this.currentPiece.x, this.currentPiece.y)) {
            this.state = 'gameover';
            this.saveHighScore();
        }
    }

    _getShape(piece, rotation) {
        return piece.shapes[rotation % piece.shapes.length];
    }

    _collides(shape, offX, offY) {
        for (let r = 0; r < shape.length; r++) {
            for (let c = 0; c < shape[r].length; c++) {
                if (shape[r][c]) {
                    const bx = offX + c;
                    const by = offY + r;
                    if (bx < 0 || bx >= COLS || by >= ROWS) return true;
                    if (by >= 0 && this.board[by][bx] !== 0) return true;
                }
            }
        }
        return false;
    }

    _rotate(direction) {
        if (!this.currentPiece) return;
        const piece = this.currentPiece;
        const oldRot = piece.rotation;
        const newRot = (oldRot + direction + 4) % 4;
        const newShape = this._getShape(piece, newRot);

        const kicks = piece.name === 'I' ? WALL_KICKS_I : WALL_KICKS_JLSTZ;
        const kickIndex = oldRot;

        for (const [kx, ky] of kicks[kickIndex]) {
            const testX = piece.x + kx;
            const testY = piece.y - ky;
            if (!this._collides(newShape, testX, testY)) {
                piece.rotation = newRot;
                piece.shape = newShape;
                piece.x = testX;
                piece.y = testY;
                this._onMove();
                return true;
            }
        }
        return false;
    }

    _moveDx(dx) {
        if (!this.currentPiece) return false;
        if (!this._collides(this.currentPiece.shape, this.currentPiece.x + dx, this.currentPiece.y)) {
            this.currentPiece.x += dx;
            this._onMove();
            return true;
        }
        return false;
    }

    _hardDrop() {
        if (!this.currentPiece) return;
        let dropDist = 0;
        while (!this._collides(this.currentPiece.shape, this.currentPiece.x, this.currentPiece.y + 1)) {
            this.currentPiece.y++;
            dropDist++;
        }
        this.score += dropDist * 2;
        this._lockPiece();
    }

    _softDrop(manual = true) {
        if (!this.currentPiece) return;
        if (!this._collides(this.currentPiece.shape, this.currentPiece.x, this.currentPiece.y + 1)) {
            this.currentPiece.y++;
            if (manual) this.score += 1;
            this.dropTimer = 0;
            return true;
        }
        return false;
    }

    _onMove() {
        if (this.isLocking && this.lockMoves < this.lockMaxMoves) {
            this.lockTimer = 0;
            this.lockMoves++;
        }
    }

    _lockPiece() {
        const piece = this.currentPiece;
        const shape = piece.shape;
        // A kick can leave occupied cells above the top of the board.
        if (shape.some((row, r) => piece.y + r < 0 && row.some(Boolean))) {
            this.isLocking = false;
            this.state = 'gameover';
            this.saveHighScore();
            return;
        }
        for (let r = 0; r < shape.length; r++) {
            for (let c = 0; c < shape[r].length; c++) {
                if (shape[r][c]) {
                    const bx = piece.x + c;
                    const by = piece.y + r;
                    if (by >= 0 && by < ROWS && bx >= 0 && bx < COLS) {
                        this.board[by][bx] = piece.color;
                    }
                }
            }
        }

        this._clearLines();
        this._advancePiece();
        this.isLocking = false;
    }

    _clearLines() {
        let cleared = 0;
        for (let r = ROWS - 1; r >= 0; r--) {
            if (this.board[r].every(cell => cell !== 0)) {
                this.board.splice(r, 1);
                this.board.unshift(new Array(COLS).fill(0));
                cleared++;
                r++;
            }
        }

        if (cleared > 0) {
            this.combo++;
            const comboBonus = Math.max(0, this.combo) * 50;
            this.score += LINE_POINTS[cleared] * this.level + comboBonus;
            this.lines += cleared;
            this.level = Math.min(Math.floor(this.lines / 10) + 1, 10);
        } else {
            this.combo = -1;
        }
    }

    getDropSpeed() {
        const idx = Math.min(this.level - 1, LEVEL_SPEEDS.length - 1);
        return LEVEL_SPEEDS[idx];
    }

    update(dt) {
        if (this.state === 'menu') {
            if (this.input.justPressed('Space') || this.input.justPressed('Enter')) {
                this.startGame();
            }
            return;
        }

        if (this.input.justPressed('KeyP')) {
            if (this.state === 'playing') { this.state = 'paused'; return; }
            if (this.state === 'paused') { this.state = 'playing'; return; }
        }

        if (this.state === 'paused') return;

        if (this.state === 'gameover') {
            if (this.input.justPressed('Space') || this.input.justPressed('Enter')) {
                this.startGame();
            }
            return;
        }

        // One column on tap, then a time-based repeat independent of frame rate.
        const left = this.input.justPressed('ArrowLeft') || this.input.isDown('ArrowLeft');
        const right = this.input.justPressed('ArrowRight') || this.input.isDown('ArrowRight');
        const dx = Number(right) - Number(left);
        if (dx !== this.repeatDirection || this.input.justPressed(dx < 0 ? 'ArrowLeft' : 'ArrowRight')) {
            this.repeatDirection = dx;
            this.repeatTime = 0.18;
            if (dx) this._moveDx(dx);
        } else if (dx && (this.repeatTime -= dt) <= 0) {
            this._moveDx(dx);
            this.repeatTime += 0.075;
        }

        if (this.input.justPressed('ArrowUp')) this._rotate(1);
        if (this.input.justPressed('ArrowDown') || (this.input.isDown('ArrowDown') && (this.softDropTime -= dt) <= 0)) {
            this._softDrop();
            this.softDropTime = 0.05;
        }
        if (this.input.justPressed('Space')) { this._hardDrop(); return; }

        if (!this.currentPiece) return;

        // Gravity
        this.dropTimer += dt;
        if (this.dropTimer >= this.getDropSpeed()) {
            this.dropTimer = 0;
            this._softDrop(false);
        }

        // A slide or rotation can remove support on the very last tick.
        const piece = this.currentPiece;
        if (!this._collides(piece.shape, piece.x, piece.y + 1)) {
            this.isLocking = false;
            this.lockTimer = 0;
        } else {
            this.isLocking = true;
            this.lockTimer += dt;
            if (this.lockTimer >= 0.5) this._lockPiece();
        }
    }

    render() {
        const ctx = this.ctx;
        ctx.clearRect(0, 0, DESIGN_W, DESIGN_H);

        ctx.fillStyle = '#0f0f23';
        ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);

        ctx.fillStyle = '#1a1a2e';
        ctx.fillRect(0, 0, COLS * TILE, ROWS * TILE);

        ctx.strokeStyle = 'rgba(255,255,255,0.04)';
        ctx.lineWidth = 1;
        for (let x = 0; x <= COLS; x++) {
            ctx.beginPath();
            ctx.moveTo(x * TILE, 0);
            ctx.lineTo(x * TILE, ROWS * TILE);
            ctx.stroke();
        }
        for (let y = 0; y <= ROWS; y++) {
            ctx.beginPath();
            ctx.moveTo(0, y * TILE);
            ctx.lineTo(COLS * TILE, y * TILE);
            ctx.stroke();
        }

        for (let r = 0; r < ROWS; r++) {
            for (let c = 0; c < COLS; c++) {
                if (this.board[r][c] !== 0) {
                    ctx.fillStyle = this.board[r][c];
                    ctx.fillRect(c * TILE + 1, r * TILE + 1, TILE - 2, TILE - 2);
                    ctx.fillStyle = 'rgba(255,255,255,0.1)';
                    ctx.fillRect(c * TILE + 1, r * TILE + 1, TILE - 2, 4);
                }
            }
        }

        if (this.currentPiece) {
            this._drawGhost(ctx);
        }

        if (this.currentPiece) {
            this._drawPiece(ctx, this.currentPiece, 0, 0);
        }

        const panelX = COLS * TILE + 20;
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 16px monospace';
        ctx.textAlign = 'left';
        ctx.fillText(uiText('NEXT', '下一个'), panelX, 30);
        ctx.fillText(uiText(`LEVEL ${this.level}`, `等级 ${this.level}`), panelX, ROWS * TILE - 160);
        ctx.fillText(uiText(`LINES ${this.lines}`, `消行 ${this.lines}`), panelX, ROWS * TILE - 130);
        ctx.fillText(uiText('SCORE', '得分'), panelX, ROWS * TILE - 90);
        ctx.fillText(`${this.score}`, panelX, ROWS * TILE - 70);
        ctx.fillText(uiText(`HI ${this.highScore}`, `最高 ${this.highScore}`), panelX, ROWS * TILE - 40);

        if (this.nextPiece) {
            const previewShape = this._getShape(this.nextPiece, 0);
            const pSize = PREVIEW_SIZE;
            const offsetX = panelX + 10;
            const offsetY = 50;
            for (let r = 0; r < previewShape.length; r++) {
                for (let c = 0; c < previewShape[r].length; c++) {
                    if (previewShape[r][c]) {
                        ctx.fillStyle = this.nextPiece.color;
                        ctx.fillRect(offsetX + c * pSize, offsetY + r * pSize, pSize - 2, pSize - 2);
                    }
                }
            }
        }

        if (this.state === 'menu') {
            this._drawOverlay(uiText('TETRIS', '落块消除'), uiText('Tap or press SPACE to start', '轻触画面或按空格开始'));
        } else if (this.state === 'paused') {
            this._drawOverlay(uiText('PAUSED', '已暂停'), uiText('Press P to resume', '按 P 或轻触 Ⅱ 继续'));
        } else if (this.state === 'gameover') {
            this._drawOverlay(uiText('GAME OVER', '游戏结束'), uiText(`Score: ${this.score}  Press SPACE to restart`, `得分 ${this.score}  ·  轻触或按空格重玩`));
        }
    }

    _drawPiece(ctx, piece, offsetX, offsetY) {
        const shape = piece.shape;
        for (let r = 0; r < shape.length; r++) {
            for (let c = 0; c < shape[r].length; c++) {
                if (shape[r][c]) {
                    const x = (piece.x + c) * TILE + offsetX;
                    const y = (piece.y + r) * TILE + offsetY;
                    ctx.fillStyle = piece.color;
                    ctx.fillRect(x + 1, y + 1, TILE - 2, TILE - 2);
                    ctx.fillStyle = 'rgba(255,255,255,0.15)';
                    ctx.fillRect(x + 1, y + 1, TILE - 2, 4);
                }
            }
        }
    }

    _drawGhost(ctx) {
        const piece = this.currentPiece;
        let ghostY = piece.y;
        while (!this._collides(piece.shape, piece.x, ghostY + 1)) {
            ghostY++;
        }

        const shape = piece.shape;
        for (let r = 0; r < shape.length; r++) {
            for (let c = 0; c < shape[r].length; c++) {
                if (shape[r][c]) {
                    const x = (piece.x + c) * TILE;
                    const y = (ghostY + r) * TILE;
                    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
                    ctx.lineWidth = 1;
                    ctx.strokeRect(x + 2, y + 2, TILE - 4, TILE - 4);
                }
            }
        }
    }

    _drawOverlay(title, subtitle) {
        const ctx = this.ctx;
        ctx.fillStyle = 'rgba(0,0,0,0.7)';
        ctx.fillRect(0, 0, DESIGN_W, DESIGN_H);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = '#45e8d4';
        ctx.font = 'bold 36px monospace';
        ctx.fillText(title, DESIGN_W / 2, DESIGN_H / 2 - 30);
        ctx.fillStyle = '#aaa';
        ctx.font = 'bold 16px monospace';
        ctx.fillText(subtitle, DESIGN_W / 2, DESIGN_H / 2 + 15, DESIGN_W - 24);
    }

    saveHighScore() {
        if (this.score > parseInt(localStorage.getItem('tetrisHighScore') || '0')) {
            localStorage.setItem('tetrisHighScore', String(this.score));
        }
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
const game = new TetrisGame();
if (typeof installGameControls === 'function') game.removeControls = installGameControls(game, [['ArrowLeft','←','Left'], ['ArrowUp','↻','Rotate'], ['ArrowDown','↓','Down'], ['ArrowRight','→','Right'], ['Space','Drop'], ['KeyP','Ⅱ','Pause']]);
game.start();

// Read-only scalar testing bridge (Stage 2.2). Never expose secrets or objects.
window.__GAME_TEST__ = {
    getState: () => ({
        phase: game.state,
        best: game.highScore,
        column: game.currentPiece?.x ?? -1,
        rotation: game.currentPiece?.rotation ?? 0,
        lockedCells: game.board.flat().filter(Boolean).length,
        lines: game.lines,
        score: game.score,
        gameOver: game.state === 'gameover'
    })
};
