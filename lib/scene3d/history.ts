import type { Scene3D } from './model';

export type SceneHistory = {
  present: Scene3D | null;
  past: Scene3D[];
  future: Scene3D[];
  field?: string;
};
export type SceneAction =
  | { type: 'open'; scene: Scene3D }
  | { type: 'edit'; scene: Scene3D; field?: string }
  | { type: 'undo' | 'redo' | 'blur' };

export const emptyHistory: SceneHistory = { present: null, past: [], future: [] };
const LIMIT = 60;

// Inputs between focus and blur form a single undo step. A drag is committed
// only on pointer-up. The saved revision lives outside the undo stack.
export function reduceScene(state: SceneHistory, action: SceneAction): SceneHistory {
  const { present, past, future } = state;
  if (action.type === 'open') return { ...emptyHistory, present: action.scene };
  if (!present) return state;
  if (action.type === 'blur') return state.field ? { ...state, field: undefined } : state;
  if (action.type === 'undo' && past.length) {
    return { present: past[past.length - 1], past: past.slice(0, -1), future: [present, ...future] };
  }
  if (action.type === 'redo' && future.length) {
    return { present: future[0], past: [...past, present], future: future.slice(1) };
  }
  if (action.type !== 'edit' || JSON.stringify(present) === JSON.stringify(action.scene)) return state;
  const merge = !!action.field && state.field === action.field;
  return {
    present: action.scene, past: merge ? past : [...past, present].slice(-LIMIT),
    future: [], field: action.field,
  };
}
