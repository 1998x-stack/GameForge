import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { browserTeardownMs } from './browser-teardown';
import { chromium, type Browser, type Page } from 'playwright';
import { renderGameHtml } from '@/lib/build/packager';

// Only the four checked-in examples use this fixture. Stop animation in Chromium
// and advance time explicitly so last-cell wins and collisions are reproducible.
// No workspace code is evaluated in Node or given access to the studio.
describe.skipIf(process.env.RUN_REAL_PLAYWRIGHT !== '1')('starter gameplay in Chromium', () => {
  let browser: Browser, page: Page;
  const errors: string[] = [];
  beforeAll(async () => { browser = await chromium.launch(); });
  afterEach(async () => {
    await page?.close();
    expect(errors.splice(0)).toEqual([]);
  });
  afterAll(async () => { await browser?.close(); }, browserTeardownMs);

  async function load(starter: 'breakout' | 'snake' | '2048' | 'tetris') {
    page = await browser.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const html = renderGameHtml([
      fs.readFileSync('workspace/lib/utils.js', 'utf8'),
      fs.readFileSync('workspace/templates/' + starter + '/game.js', 'utf8'),
      'game.loop.stop(); window.fixture = game;',
    ], [], errors);
    expect(errors).toEqual([]);
    await page.setContent(html);
    await page.waitForFunction(() => !!(window as any).fixture, undefined, { timeout: 2500 });
  }

  it('steers the ball to both sides of the paddle with an upward, speed-preserving rebound', async () => {
    await load('breakout');
    const shots = await page.evaluate(() => {
      const g = (window as any).fixture;
      g.startGame();
      return [0.05, 0.5, 0.95].map(hit => {
        Object.assign(g.ball, { x: g.paddle.x + hit * g.paddle.w, y: g.paddle.y - g.ball.r - 1,
          vx: 0, vy: 350, stuck: false });
        g.update(0.005);
        return { x: g.ball.vx, y: g.ball.vy };
      });
    });
    expect(shots[0].x).toBeLessThan(0);
    expect(shots[1].x).toBeCloseTo(0);
    expect(shots[2].x).toBeGreaterThan(0);
    for (const shot of shots) {
      expect(shot.y).toBeLessThan(-100);
      expect(Math.hypot(shot.x, shot.y)).toBeCloseTo(350);
    }
  });

  it('resolves one strike per contact and saves a cleared level before advancing', async () => {
    await load('breakout');
    const result = await page.evaluate(() => {
      const g = (window as any).fixture;
      g.startGame();
      const brick = g.bricks.at(-1);
      g.bricks = [brick];
      brick.strength = 2;
      const bottom = brick.y + brick.h;
      Object.assign(g.ball, { x: brick.x + brick.w / 2, y: bottom + g.ball.r + 1,
        vx: 0, vy: -350, stuck: false });
      g.update(0.04);
      g.update(0.005);
      const hit = [g.score, brick.strength, g.ball.vy > 0, g.ball.y >= bottom + g.ball.r];
      Object.assign(g.ball, { y: bottom + g.ball.r + 1, vy: -350 });
      g.update(0.005);
      const win = [g.score, g.state, localStorage.getItem('breakoutHighScore')];
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
      g.update(0.01);
      return { hit, win, next: [g.state, g.level, g.score, g.ball.stuck] };
    });
    expect(result).toEqual({ hit: [5, 1, true, true], win: [15, 'win', '15'], next: ['playing', 2, 15, true] });
  });

  it('keeps the wide paddle on the field, expires boosts and ends after the last life', async () => {
    await load('breakout');
    const result = await page.evaluate(() => {
      const g = (window as any).fixture;
      g.startGame();
      g.paddle.x = g.canvas.width - g.paddle.w;
      g.activatePowerup({ type: 'wide' });
      const wide = [g.paddle.w, g.paddle.x + g.paddle.w <= g.canvas.width];
      g.activatePowerup({ type: 'slow' });
      g.activatePowerup({ type: 'life' });
      for (let step = 0; step < 165; step++) g.update(0.05);
      const reset = [g.paddle.w, Object.keys(g.activePowerups).length, g.lives];
      const lives = [];
      for (let step = 0; step < 4; step++) {
        Object.assign(g.ball, { stuck: false, y: 751, vy: 350, vx: 0 });
        g.update(0.01);
        lives.push([g.lives, g.state]);
      }
      return { wide, reset, lives };
    });
    expect(result).toEqual({ wide: [120, true], reset: [80, 0, 4],
      lives: [[3, 'playing'], [2, 'playing'], [1, 'playing'], [0, 'gameover']] });
  });

  it('grows once, rejects a reversal, handles wall contact, wins the last cell and restarts', async () => {
    await load('snake');
    const result = await page.evaluate(() => {
      const g = (window as any).fixture;
      const press = (code: string) => {
        document.dispatchEvent(new KeyboardEvent('keydown', { code }));
        document.dispatchEvent(new KeyboardEvent('keyup', { code }));
      };
      g.startGame();
      g.food = { ...g.snake[0], x: g.snake[0].x + 1 };
      press('ArrowLeft');
      g.update(g.getMoveInterval());
      g.input.endFrame();
      const growth = [g.direction, g.snake.length, g.score, g.state];
      g.snake[0].x = 19;
      g.update(g.getMoveInterval());
      const wall = g.state;
      g.startGame();
      g.snake = Array.from({ length: 399 }, (_, i) => {
        const y = Math.floor((i + 1) / 20);
        return { x: y % 2 ? 19 - (i + 1) % 20 : (i + 1) % 20, y };
      });
      g.direction = 'left';
      g.score = 3960;
      g.spawnFood();
      g.update(g.getMoveInterval());
      g.render();
      const win = [g.snake.length, g.food, g.state, localStorage.getItem('snakeHighScore')];
      press('Space');
      g.update(0.01);
      return { growth, wall, win, restart: [g.state, g.score, g.snake.length] };
    });
    expect(result).toEqual({ growth: ['right', 4, 10, 'playing'], wall: 'gameover',
      win: [400, null, 'won', '3970'], restart: ['playing', 0, 3] });
  });

  it('merges each tile at most once in every direction and restores a single undo', async () => {
    await load('2048');
    const result = await page.evaluate(() => {
      const g = (window as any).fixture;
      g.addRandomTile = () => {};
      const empty = () => [0, 0, 0, 0];
      g.grid = [[2, 2, 2, 2], [2, 2, 4, 0], [4, 4, 8, 8], empty()];
      g.move('left');
      const merged = [g.grid, g.score, g.moves];
      g.undo();
      g.undo();
      const undo = [g.grid[0], g.score, g.moves, g.undoAvailable];
      g.grid = [[2, 0, 0, 0], [2, 0, 0, 0], [4, 0, 0, 0], empty()];
      g.move('down');
      g.move('up');
      g.move('right');
      return { merged, undo, last: [g.grid, g.score, g.moves] };
    });
    expect(result).toEqual({
      merged: [[[4, 4, 0, 0], [4, 4, 0, 0], [8, 16, 0, 0], [0, 0, 0, 0]], 36, 1],
      undo: [[2, 2, 2, 2], 0, 0, false],
      last: [[[0, 0, 0, 8], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], 12, 3],
    });
  });

  it('shows 2048 before game over if the winning move also fills the last space', async () => {
    await load('2048');
    const states = await page.evaluate(() => {
      const g = (window as any).fixture;
      g.grid = [[1024, 1024, 8, 16], [4, 16, 2, 8], [2, 4, 16, 2], [4, 2, 4, 16]];
      g.addRandomTile = () => { g.grid[0][3] = 2; };
      g.move('left');
      const first = [g.state, g.score, g.isGameOver()];
      document.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp' }));
      g.update(0.01);
      const end = g.state;
      g.undo();
      return [first, end, g.state, g.hasWon, g.score, g.moves];
    });
    expect(states).toEqual([['won', 2048, true], 'gameover', 'playing', false, 0, 0]);
  });

  it('clears adjacent lines, hard drops, tops out and starts with a clean board', async () => {
    await load('tetris');
    const result = await page.evaluate(() => {
      const g = (window as any).fixture;
      g.startGame();
      g.board.at(-1).fill(1);
      g.board.at(-2).fill(1);
      g._clearLines();
      const lines = [g.lines, g.score, g.board.flat().filter(Boolean).length];
      g._hardDrop();
      const first = g.board.flat().filter(Boolean).length;
      for (let i = 0; i < 30 && g.state === 'playing'; i++) g._hardDrop();
      const over = [g.state, g.score > 300];
      g.startGame();
      return [lines, first, over, g.score, g.lines, g.board.flat().filter(Boolean).length];
    });
    expect(result).toEqual([[2, 300, 0], 4, ['gameover', true], 0, 0, 0]);
  });

  it('cancels locking off a ledge and never discards blocks above the board', async () => {
    await load('tetris');
    const result = await page.evaluate(() => {
      const g = (window as any).fixture;
      g.startGame();
      Object.assign(g.currentPiece, { shape: [[1, 1], [1, 1]], x: 0, y: 14 });
      g.board[16][0] = 1;
      g.isLocking = true;
      g.lockTimer = 0.49;
      g.lockMoves = g.lockMaxMoves;
      g._moveDx(1);
      g.update(0.02);
      const ledge = [g.isLocking, g.board.flat().filter(Boolean).length, g.currentPiece.y];
      Object.assign(g.currentPiece, { shape: [[1, 1], [1, 1]], x: 0, y: -1 });
      g.board[1][0] = 1;
      g._hardDrop();
      return [ledge, g.state, g.board[0].filter(Boolean).length];
    });
    expect(result).toEqual([[false, 1, 14], 'gameover', 0]);
  });
});
