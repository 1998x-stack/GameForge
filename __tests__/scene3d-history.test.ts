import { it, expect } from 'vitest';
import { emptyHistory, reduceScene } from '@/lib/scene3d/history';
import { starterScene3D } from '@/lib/scene3d/model';

it('coalesces input, preserves undo across saves and invalidates redo on a new edit', () => {
  const scene = starterScene3D();
  let history = reduceScene(emptyHistory, { type: 'open', scene });
  for (const title of ['A', 'AB', 'ABC']) {
    history = reduceScene(history, { type: 'edit', field: 'title', scene: { ...scene, title } });
  }
  expect(history.past).toHaveLength(1);
  history = reduceScene(history, { type: 'blur' });
  history = reduceScene(history, { type: 'edit', field: 'title', scene: { ...scene, title: 'New title' } });
  const undone = reduceScene(history, { type: 'undo' });
  expect(undone.present?.title).toBe('ABC');
  expect(reduceScene(undone, { type: 'redo' }).present?.title).toBe('New title');
  const next = reduceScene(undone, { type: 'edit', scene });
  expect(next.future).toEqual([]);
  expect(reduceScene(next, { type: 'open', scene }).past).toEqual([]);
});

it('bounds memory for long editing sessions', () => {
  const scene = starterScene3D();
  let history = reduceScene(emptyHistory, { type: 'open', scene });
  for (let n = 0; n < 200; n++) {
    history = reduceScene(history, { type: 'edit', scene: { ...scene, title: String(n) } });
  }
  expect(history.past.length).toBe(60);
});
