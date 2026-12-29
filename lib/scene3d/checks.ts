import type { Scene3D, SceneObject3D } from './model';
import { createLevelRules } from './rules';

type IssueCode = 'missing-spawn' | 'missing-goal' | 'blocked-start' | 'lethal-start'
  | 'instant-win' | 'unreachable-goal' | 'unreachable-pickup' | 'tight-path' | 'free-play-targets';
export interface LevelIssue {
  code: IssueCode;
  id?: string;
  severity: 'error' | 'warning';
}

type Rules = ReturnType<typeof createLevelRules>;
type Point = [number, number];

/**
 * Flood the X/Z movement plane. In the strict pass the ball is enlarged by a
 * cell's half-diagonal, so the whole cell must be clear. In the optimistic
 * pass it is shrunk by the same amount and diagonal moves are allowed. Only
 * a fully blocked cell can exclude a route in this second pass. This avoids
 * rejecting levels whose narrow corridors fall between grid samples.
 */
function unreachable(rules: Rules, targets: SceneObject3D[], optimistic: boolean, route?: Point[]) {
  const step = 0.25;
  const { limit, spawn, radius, colliders, zone } = rules;
  const side = 2 * limit / step + 1;
  const index = (v: number) => (v + limit) / step;
  const coordinate = (i: number) => i * step - limit;
  const extra = step / Math.SQRT2 * (optimistic ? -1 : 1);
  const r = radius + extra;
  const cells = new Uint8Array(side * side);
  const bounds = (centre: number, size: number) =>
    [Math.max(0, Math.floor(index(centre - size))), Math.min(side - 1, Math.ceil(index(centre + size)))];
  for (const { object, extentX, extentZ, intersects } of colliders) {
    const [left, right] = bounds(object.position[0], extentX + r);
    const [top, bottom] = bounds(object.position[2], extentZ + r);
    for (let j = top; j <= bottom; j++) {
      for (let i = left; i <= right; i++) {
        const k = j * side + i;
        if (!cells[k] && intersects(coordinate(i), coordinate(j), r)) cells[k] = 1;
      }
    }
  }

  const queue = new Int32Array(cells.length);
  // Parent pointers are needed only for the optional editor overlay.
  const parent = route ? new Int32Array(cells.length) : undefined;
  let head = 0, tail = 0;
  function visit(k: number) {
    if (cells[k] === 0) {
      cells[k] = 2;
      if (parent) parent[k] = head ? queue[head - 1] : -1;
      queue[tail++] = k;
    }
  }
  visit(Math.round(index(spawn!.position[2])) * side + Math.round(index(spawn!.position[0])));
  while (head < tail) {
    const k = queue[head++], i = k % side;
    if (route && parent) {
      const item = targets[0];
      const distance = Math.hypot(coordinate(i) - item.position[0],
        coordinate(Math.floor(k / side)) - item.position[2]);
      if (distance < zone(item) - extra) {
        // Keep turns. Collinear runs can be drawn as one straight segment.
        for (let cell = k, next = -1; cell !== -1; next = cell, cell = parent[cell]) {
          if (next < 0 || parent[cell] < 0 || next - cell !== cell - parent[cell]) {
            route.push([coordinate(cell % side), coordinate(Math.floor(cell / side))]);
          }
        }
        const first = route[route.length - 1];
        if (first[0] !== spawn!.position[0] || first[1] !== spawn!.position[2]) {
          route.push([spawn!.position[0], spawn!.position[2]]);
        }
        route.reverse();
        return [];
      }
    }
    if (i > 0) visit(k - 1);
    if (i < side - 1) visit(k + 1);
    // Out-of-bounds reads on a typed array are undefined and fail visit's check.
    visit(k - side);
    visit(k + side);
    if (optimistic) {
      if (i > 0) { visit(k - side - 1); visit(k + side - 1); }
      if (i < side - 1) { visit(k - side + 1); visit(k + side + 1); }
    }
  }
  return targets.filter(item => {
    const reach = zone(item) - extra;
    const [x, , z] = item.position;
    const [left, right] = bounds(x, reach);
    const [top, bottom] = bounds(z, reach);
    for (let j = top; j <= bottom; j++) {
      for (let i = left; i <= right; i++) {
        if (cells[j * side + i] === 2 &&
            (coordinate(i) - x) ** 2 + (coordinate(j) - z) ** 2 < reach * reach) return false;
      }
    }
    return true;
  });
}

/** A conservative, static path from spawn to one trigger, never a shortcut
 * through a narrow passage inferred by the optimistic validation pass. */
export function routeFromSpawn(scene: Scene3D, selected?: string | null) {
  const rules = createLevelRules(scene);
  const target = rules.pickups.find(item => item.id === selected) ?? rules.goal;
  const points: Point[] = [];
  if (target && rules.spawn && !scene.freePlay) unreachable(rules, [target], false, points);
  return { points, destination: points.length ? target?.name : undefined };
}

export function inspectLevel(scene: Scene3D): LevelIssue[] {
  const rules = createLevelRules(scene);
  const { spawn, goal, pickups, hit, reaches } = rules;
  const errors: LevelIssue[] = [];
  function fail(code: IssueCode, id?: string) { errors.push({ severity: 'error', code, id }); }
  if (!spawn) fail('missing-spawn');
  if (!goal && !scene.freePlay) fail('missing-goal');
  if (scene.freePlay && (goal || pickups.length)) fail('free-play-targets', (goal || pickups[0]).id);
  if (!spawn) return errors;
  const [x, , z] = spawn.position;
  const overlap = hit(x, z);
  if (overlap) fail(overlap.role === 'hazard' ? 'lethal-start' : 'blocked-start', overlap.id);
  if (goal && reaches(goal, x, z) && pickups.every(p => reaches(p, x, z))) fail('instant-win', goal.id);
  if (errors.length || !goal) return errors;

  const uncertain = unreachable(rules, [...pickups, goal], false);
  if (!uncertain.length) return [];
  const sealed = new Set(unreachable(rules, uncertain, true));
  for (const item of uncertain) {
    if (sealed.has(item)) fail(item.role === 'goal' ? 'unreachable-goal' : 'unreachable-pickup', item.id);
    else errors.push({ severity: 'warning', code: 'tight-path', id: item.id });
  }
  return errors;
}

export class UnplayableLevelError extends Error {
  constructor(public readonly issues: LevelIssue[]) {
    super('Fix the level checks before building.');
  }
}
