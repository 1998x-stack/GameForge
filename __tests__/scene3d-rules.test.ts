import { describe, it, expect } from 'vitest';
import { parseScene3D, starterScene3D, crystalRelayScene, type Scene3D } from '@/lib/scene3d/model';
import { createLevelRules } from '@/lib/scene3d/rules';
import { inspectLevel, routeFromSpawn } from '@/lib/scene3d/checks';

const issues = (scene: Scene3D) => inspectLevel(scene).map(issue => issue.code);
describe('3D playable builds', () => {
  it('draws only verified routes to the selected crystal or exit, including turns around hazards', () => {
    const scene = crystalRelayScene();
    const rules = createLevelRules(scene);
    for (const target of [...rules.pickups, rules.goal!]) {
      const { points, destination } = routeFromSpawn(scene, target.id);
      expect(destination).toBe(target.name);
      expect(points[0]).toEqual([-6, 3]);
      expect(rules.reaches(target, ...points[points.length - 1])).toBe(true);
      for (let i = 1; i < points.length; i++) {
        const [x, z] = points[i - 1];
        const dx = points[i][0] - x, dz = points[i][1] - z;
        const steps = Math.ceil(Math.hypot(dx, dz) * 24);
        for (let j = 1; j <= steps; j++) {
          expect(rules.hit(x + j * dx / steps, z + j * dz / steps)).toBeUndefined();
        }
      }
    }
    rules.spawn!.position = [0, 0, 0];
    expect(routeFromSpawn(scene).points).toEqual([]);
  });
  it('requires actual enum strings and rejects malformed coordinates', () => {
    const scene = starterScene3D();
    for (const patch of [{ shape: ['box'] }, { role: ['spawn'] }, { position: new Array(3) }]) {
      expect(() => parseScene3D({ ...scene, objects: [{ ...scene.objects[0], ...patch }] })).toThrow();
    }
  });
  it('can save unfinished levels and requires a spawn with a goal or intentional free play to build', () => {
    const scene = starterScene3D();
    scene.objects = [];
    expect(parseScene3D(scene).objects).toEqual([]);
    expect(issues(scene)).toEqual(['missing-spawn', 'missing-goal']);
    scene.objects.push(starterScene3D().objects[0]);
    expect(issues(scene)).toEqual(['missing-goal']);
    expect(issues(parseScene3D({ ...scene, freePlay: true }))).toEqual([]);
  });
  it('catches blocked starts, lethal starts and games that finish without moving', () => {
    const scene = starterScene3D();
    const [start, goal, wall] = scene.objects;
    wall.position[0] = start.position[0];
    expect(inspectLevel(scene)).toContainEqual(expect.objectContaining({ code: 'blocked-start', id: wall.id }));
    wall.role = 'hazard';
    expect(issues(scene)).toContain('lethal-start');
    wall.role = 'decoration';
    goal.position[0] = start.position[0];
    expect(issues(scene)).toContain('instant-win');
  });
  it('distinguishes a sealed portal from a long walk around a distant wall and an overhead bridge', () => {
    const scene = starterScene3D();
    const [start, goal, wall] = scene.objects;
    scene.objects = [start, goal, ...Array.from({length: 11}, (_, i) => ({
      ...wall, id: 'wall' + i, position: [0, 0.5, i * 10 - 50] as [number, number, number],
      scale: [0.25, 1, 10] as [number, number, number],
    }))];
    expect(issues(scene)).toEqual(['unreachable-goal']);
    scene.objects[2].position[1] = 3;
    expect(issues(scene)).toEqual([]);
    scene.objects[2].position[1] = 0.5;
    const pickup = { ...goal, id: 'key', role: 'pickup' as const };
    scene.objects.push(pickup);
    scene.objects[1] = { ...goal, position: [-7, 0.5, 5] };
    expect(issues(scene)).toEqual(['unreachable-pickup']);
  });
  it('checks every starter, including mandatory crystals, with no false warnings', () => {
    for (const starter of [starterScene3D(), crystalRelayScene()]) {
      expect(inspectLevel(parseScene3D(starter))).toEqual([]);
      const rules = createLevelRules(starter);
      expect(rules.goal).toBeDefined();
      expect(rules.spawn).toBeDefined();
    }
  });
  it('uses rotated local axes and the closest point on scaled round shapes', () => {
    const scene = starterScene3D();
    const wall = scene.objects[2];
    scene.objects = [wall];
    wall.position = [0, 0.37, 0];
    wall.scale = [8, 1, 0.5];
    wall.rotation[1] = 90;
    expect(createLevelRules(scene).hit(0.5, 3)?.id).toBe(wall.id);
    expect(createLevelRules(scene).hit(3, 0)).toBeUndefined();
    wall.rotation = [0, 0, 0];
    for (const shape of ['sphere', 'cylinder'] as const) {
      wall.shape = shape;
      const { hit } = createLevelRules(scene);
      // Inflating each radius independently misses contact at this angle.
      expect(hit(3.8, 0.36)?.id).toBe(wall.id);
      expect(hit(3.8, 0.6)).toBeUndefined();
      expect(hit(0, 0.61)?.id).toBe(wall.id);
      expect(hit(0, 0.63)).toBeUndefined();
    }
  });
});
