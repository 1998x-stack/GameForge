'use client';

import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { useLanguage, type Translate } from './Language';
import { useDraftLoad } from './useDraftLoad';
import { emptyHistory, reduceScene } from '@/lib/scene3d/history';
import { inspectLevel, routeFromSpawn, type LevelIssue } from '@/lib/scene3d/checks';
import styles from './StudioTools.module.css';
import { Box, Copy, Download, Gamepad2, Loader2, Map as MapIcon, Plus, RefreshCw, Save, Trash2, Undo2, Redo2, Crosshair, History, CheckCircle2, AlertTriangle } from 'lucide-react';
import {
  MAX_SCENE_BYTES, MAX_SCENE_OBJECTS, parseScene3D, ROLES_3D,
  type Role3D, type Scene3D, type SceneObject3D, type Shape3D, type Vector3D,
} from '@/lib/scene3d/model';

const roles = ROLES_3D;
const shapes: Shape3D[] = ['box', 'sphere', 'cylinder'];
const palette: Record<Role3D, string> = {
  pickup: '#ffcf58', hazard: '#ff535f', decoration: '#34d399', obstacle: '#fb7185', spawn: '#38bdf8', goal: '#a78bfa',
};
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.round(value * 100) / 100));

interface Version { buildId: string; title: string; createdAt: string }

function describeIssue(issue: LevelIssue, t: Translate) {
  const labels: Record<LevelIssue['code'], string> = {
    'missing-spawn': t('Add one player spawn.', '请添加一个出生点。'),
    'missing-goal': t('Add a goal or enable free play.', '请添加终点，或启用自由探索。'),
    'blocked-start': t('Move the obstacle away from the spawn.', '请移开挡住出生点的障碍物。'),
    'lethal-start': t('A hazard covers the spawn.', '陷阱覆盖了出生点。'),
    'instant-win': t('Move the goal away from the spawn.', '终点离出生点太近，开局就会通关。'),
    'unreachable-goal': t('Open a path to the goal.', '终点被封住了，请留出通路。'),
    'unreachable-pickup': t('Clear a path to this crystal.', '晶体无法到达，请留出通路。'),
    'tight-path': t('Tight passage. Playtest this path.', '通路较窄，请试玩确认能否通过。'),
    'free-play-targets': t('Turn off free play for goals or crystals.', '放置终点或晶体时请关闭自由探索。'),
  };
  return labels[issue.code];
}

function AxisInput({ label, min, max, value, onValue, className }: {
  label: string; min: number; max: number; value: number; onValue: (n: number) => void; className: string;
}) {
  // Keep intermediate input such as a minus sign out of the scene model.
  const [text, setText] = useState<string | null>(null);
  return <label>{label.slice(-1)}
    <input aria-label={label} type="number" step="0.01" min={min} max={max} value={text ?? value}
      className={className} onBlur={() => setText(null)} onChange={event => {
        const field = event.currentTarget;
        setText(field.value);
        if (Number.isFinite(field.valueAsNumber)) onValue(field.valueAsNumber);
      }}/>
  </label>;
}

export default function Scene3DEditor({
  sessionId, onBuild, active = true,
}: { sessionId: string; onBuild: (url: string, buildId: string) => void; active?: boolean }) {
  const t = useLanguage();
  const names = { pickup: t('crystal', '晶体'), hazard: t('hazard', '陷阱'), obstacle: t('obstacle', '障碍物'), spawn: t('spawn', '出生点'), goal: t('goal', '终点'),
    decoration: t('decoration', '装饰'), box: t('box', '方块'), cylinder: t('cylinder', '圆柱体'),
    sphere: t('sphere', '球体'), position: t('position', '位置'), rotation: t('rotation', '旋转'), scale: t('scale', '缩放') };
  const language = t('en', 'zh');
  const [history, updateHistory] = useReducer(reduceScene, emptyHistory);
  const scene = history.present;
  const [snap, setSnap] = useState(0.5);
  const [topView, setTopView] = useState(false);
  const [versions, setVersions] = useState<Version[]>([]);
  const [version, setVersion] = useState('');
  const [versionError, setVersionError] = useState(false);
  const [issues, setIssues] = useState<LevelIssue[]>([]);
  const [checking, setChecking] = useState(false);
  const [viewError, setViewError] = useState('');
  const url = '/api/scene3d/' + sessionId;
  const [saved, setSaved] = useState<Scene3D | null>(null);
  const [revision, setRevision] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<'edit' | 'play'>('edit');
  const [saving, setSaving] = useState(false);
  const [ready, setReady] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState('');
  const dispatch = useCallback((action: Parameters<typeof reduceScene>[1]) => {
    if (action.type !== 'blur') setMessage('');
    updateHistory(action);
  }, []);
  const [newRole, setNewRole] = useState<Role3D>('obstacle');
  const [newShape, setNewShape] = useState<Shape3D>('box');
  const iframe = useRef<HTMLIFrameElement>(null);
  const sceneRef = useRef<Scene3D | null>(null);
  const importFile = useRef<HTMLInputElement>(null);
  // Release the WebGL context when hidden. Keep unsaved scene data in React.
  useEffect(() => { if (!active) setReady(false); }, [active]);
  const selected = scene?.objects.find(obj => obj.id === selectedId) ?? null;
  const dirty = Boolean(scene && saved && JSON.stringify(scene) !== JSON.stringify(saved));
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);


  useLayoutEffect(() => { sceneRef.current = scene; }, [scene]);
  const { load, loading } = useDraftLoad<{ scene: Scene3D; revision: string; buildId?: string }>(
    url, scene, (data, buildId) => {
      const parsed = parseScene3D(data.scene);
      if (buildId) {
        if (data.buildId !== buildId) throw new Error('Mismatched version');
        dispatch({ type: 'edit', scene: parsed });
        setMessage(t('Version loaded as a draft. Save to keep it.', '已载入历史版本，保存后才会覆盖当前草稿。'));
      } else {
        if (!data.revision) throw new Error('Missing version');
        dispatch({ type: 'open', scene: parsed });
        setSaved(parsed);
        setRevision(data.revision);
        setConflict(false);
      }
      setSelectedId(null);
      setMode('edit');
    }, setMessage);
  const busy = saving || loading;
  const selectedVersion = versions.find(v => v.buildId === version) ?? versions[0];

  useEffect(() => {
    if (!active || saving) return;
    const controller = new AbortController();
    fetch(url + '?versions=1', { cache: 'no-store', signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (controller.signal.aborted) return;
        setVersions(data.versions);
        setVersionError(false);
      }).catch(() => { if (!controller.signal.aborted) setVersionError(true); });
    return () => controller.abort();
  }, [active, url, revision, saving]);

  useEffect(() => {
    if (!scene || !active) return;
    setChecking(true);
    const timer = window.setTimeout(() => { setIssues(inspectLevel(scene)); setChecking(false); }, 180);
    return () => clearTimeout(timer);
  }, [active, scene]);
  useEffect(() => {
    if (!active || mode !== 'edit') return;
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing ||
          (event.target instanceof HTMLElement && event.target.closest('input,textarea,select,[contenteditable]'))) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      dispatch({ type: key === 'y' || event.shiftKey ? 'redo' : 'undo' });
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [active, mode, dispatch]);

  useEffect(() => {
    if (ready) iframe.current?.contentWindow?.postMessage({ type: 'scene3d:snap', step: snap }, '*');
  }, [ready, snap]);
  useEffect(() => {
    if (!ready || !scene) return;
    iframe.current?.contentWindow?.postMessage({
      type: 'scene3d:update', scene, editMode: mode === 'edit', language,
    }, '*');
    if (mode === 'play') iframe.current?.focus({ preventScroll: true });
  }, [scene, mode, ready, language]);
  useEffect(() => {
    if (!ready) return;
    iframe.current?.contentWindow?.postMessage({ type: 'scene3d:select', id: selectedId }, '*');
  }, [ready, selectedId]);
  useEffect(() => {
    if (!ready || !scene || mode !== 'edit') return;
    const frame = iframe.current?.contentWindow;
    frame?.postMessage({ type: 'scene3d:map', show: topView }, '*');
    if (!topView) return;
    const timer = window.setTimeout(() => {
      frame?.postMessage({ type: 'scene3d:map', show: true, ...routeFromSpawn(scene, selectedId) }, '*');
    }, 120);
    return () => window.clearTimeout(timer);
  }, [mode, ready, scene, selectedId, topView]);
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!iframe.current || event.origin !== 'null' || event.source !== iframe.current.contentWindow || !event.data ||
          typeof event.data !== 'object') return;
      const msg = event.data as { type?: string; id?: unknown; x?: unknown; z?: unknown };
      if (msg.type === 'scene3d:ready') {
        setReady(true);
        setViewError('');
      } else if (msg.type === 'game-error' || msg.type === 'scene3d:suspended') {
        setReady(false);
        setViewError(msg.type);
      } else if (msg.type === 'game-escape' && mode === 'play') {
        setMode('edit');
      } else if (mode !== 'edit') return;
      else if (msg.type === 'scene3d:undo' || msg.type === 'scene3d:redo') {
        dispatch({ type: msg.type === 'scene3d:undo' ? 'undo' : 'redo' });
      }
      else if (msg.type === 'scene3d:selection') {
        setSelectedId(typeof msg.id === 'string' &&
          sceneRef.current?.objects.some(obj => obj.id === msg.id) ? msg.id : null);
      } else if (msg.type === 'scene3d:moved' && typeof msg.id === 'string' &&
          typeof msg.x === 'number' && Number.isFinite(msg.x) &&
          typeof msg.z === 'number' && Number.isFinite(msg.z)) {
        const x = clamp(msg.x, -50, 50);
        const z = clamp(msg.z, -50, 50);
        const current = sceneRef.current;
        if (current && current.objects.some(obj => obj.id === msg.id)) {
          dispatch({ type: 'edit', scene: {
            ...current, objects: current.objects.map(obj => obj.id === msg.id ?
              { ...obj, position: [x, obj.position[1], z] as Vector3D } : obj),
          } });
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [mode, dispatch]);

  const focusObject = useCallback((id: string) => {
    setSelectedId(id);
    iframe.current?.contentWindow?.postMessage({ type: 'scene3d:focus', id }, '*');
  }, []);
  const checkPlayable = () => {
    if (!scene) return false;
    const result = inspectLevel(scene);
    setIssues(result);
    const error = result.find(i => i.severity === 'error');
    if (!error) return true;
    setMessage(describeIssue(error, t));
    setMode('edit');
    if (error.id) focusObject(error.id);
    return false;
  };
  const editObject = (id: string, patch: Partial<SceneObject3D>, field?: string) => {
    if (!scene) return;
    dispatch({ type: 'edit', field, scene: {
      ...scene, objects: scene.objects.map(obj => obj.id === id ? { ...obj, ...patch } : obj),
    } });
  };
  const addObject = () => {
    if (!scene || scene.objects.length >= MAX_SCENE_OBJECTS ||
        (['spawn', 'goal'].includes(newRole) && scene.objects.some(obj => obj.role === newRole))) return;
    const id = 'obj_' + crypto.randomUUID().replace(/-/g, '');
    const floor = newRole === 'spawn' || newRole === 'hazard';
    const item: SceneObject3D = {
      id, name: names[newRole] + ' ' + (scene.objects.length + 1),
      shape: newShape, role: newRole, position: [0, floor ? 0 : 0.8, 0], rotation: [0, 0, 0],
      scale: floor ? [1.5, 0.25, 1.5] : newRole === 'pickup' ? [0.6, 0.6, 0.6] : [1.5, 1.5, 1.5],
      color: palette[newRole],
    };
    for (let n = 0; n < MAX_SCENE_OBJECTS; n++) {
      const x = 2 * ((n + 4) % 9 - 4), z = 2 * Math.floor((n + 4) / 9);
      if (scene.objects.every(obj => Math.hypot(obj.position[0] - x, obj.position[2] - z) > 1.5)) {
        item.position = [x, item.position[1], z];
        break;
      }
    }
    dispatch({ type: 'edit', scene: { ...scene, objects: [...scene.objects, item] } });
    setSelectedId(id);
    setMode('edit');
  };
  const duplicate = () => {
    if (!scene || !selected || scene.objects.length >= MAX_SCENE_OBJECTS) return;
    const role = selected.role === 'goal' || selected.role === 'spawn' ? 'decoration' : selected.role;
    const id = 'obj_' + crypto.randomUUID().replace(/-/g, '');
    const copy: SceneObject3D = {
      ...selected, id, name: (selected.name + ' Copy').slice(0, 64), role,
      position: [clamp(selected.position[0] + 2, -50, 50), selected.position[1], selected.position[2]],
    };
    dispatch({ type: 'edit', scene: { ...scene, objects: [...scene.objects, copy] } });
    setSelectedId(id);
  };
  const remove = () => {
    if (!scene || !selected) return;
    dispatch({ type: 'edit', scene: { ...scene, objects: scene.objects.filter(obj => obj.id !== selected.id) } });
    setSelectedId(null);
  };
  const importScene = async (file: File) => {
    if (busy || !scene) return;
    try {
      if (file.size > MAX_SCENE_BYTES) throw new Error();
      const imported = parseScene3D(JSON.parse(await file.text()));
      if (sceneRef.current !== scene) {
        setMessage(t('Kept newer edits. Import skipped.', '已保留新修改，取消了本次导入。'));
        return;
      }
      dispatch({ type: 'edit', scene: imported });
      setSelectedId(null);
      setMessage(t('Imported as a draft. Save to keep it.', '已导入为草稿，保存后才会写入项目。'));
    } catch {
      setMessage(t('Invalid scene. Select a scene3d.json file up to 64 KB.', '场景无效，请选择不超过 64 KB 的 scene3d.json 文件。'));
    }
  };
  const downloadScene = () => {
    let localUrl: string | undefined;
    try {
      const file = new Blob([JSON.stringify(parseScene3D(scene), null, 2) + '\n'], { type: 'application/json' });
      if (file.size > MAX_SCENE_BYTES) throw new Error();
      localUrl = URL.createObjectURL(file);
      const link = document.createElement('a');
      link.href = localUrl;
      link.download = 'scene3d.json';
      link.click();
    } catch {
      setMessage(t('Check level title, names and file size.', '请检查关卡名称、对象名称和场景大小。'));
    } finally {
      if (localUrl) window.setTimeout(() => URL.revokeObjectURL(localUrl!), 10000);
    }
  };
  const saveOrBuild = async (build: boolean, exportHtml = false) => {
    if (!scene || !revision || busy || conflict) return;
    if (build && !checkPlayable()) return;
    if (!scene.title.trim() || scene.objects.some(o => !o.name.trim())) {
      setMessage(t('Enter a level title and a name for every object.', '请填写关卡名称以及每个对象的名称。'));
      return;
    }
    setSaving(true);
    setMessage('');
    try {
      const response = await fetch('/api/scene3d/' + sessionId, {
        method: build ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scene, revision }),
      });
      const result = await response.json() as {
        scene?: Scene3D; revision?: string; previewUrl?: string; buildId?: string;
        issues?: LevelIssue[]; error?: string;
      };
      if (response.status === 422 && result.issues?.length) {
        setIssues(result.issues);
        setMessage(describeIssue(result.issues[0], t));
        return;
      }
      if (response.status === 409) {
        setConflict(true);
        setMessage(t('Save conflict: the level was edited elsewhere. Reload to discard local edits.',
          '保存冲突，关卡已在其他位置修改。重新加载将放弃当前修改。'));
        return;
      }
      if (response.status === 423) throw new Error(t('Finish the current 2D review in Forge before updating the preview.',
        '请先在工作台完成当前 2D 验收，再更新预览。'));
      if (!response.ok || !result.scene || !result.revision) {
        throw new Error(result.error || 'Unable to save level');
      }
      setSaved(result.scene);
      setRevision(result.revision);
      const changed = sceneRef.current !== scene;
      setMessage(changed ? t('Earlier edits saved. Your newer edits are still unsaved.', '已保存之前的版本，刚才的新修改尚未保存。') : (exportHtml ? t('Downloaded offline 3D game HTML.', '已下载离线 3D 游戏网页。') :
        build ? t('3D game built successfully.', '3D 游戏已构建。') : t('3D level saved.', '3D 关卡已保存。')));
      if (build) {
        if (!result.buildId || !result.previewUrl) throw new Error('Build did not produce a downloadable artifact');
        if (exportHtml) {
          const link = document.createElement('a');
          link.href = '/api/builds/' + sessionId + '/' + result.buildId + '/download?format=html';
          link.download = 'ai-game-' + result.buildId + '.html';
          document.body.appendChild(link);
          try { link.click(); } finally { link.remove(); }
        } else if (!changed) {
          onBuild(result.previewUrl, result.buildId);
        }
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Build failed');
    } finally { setSaving(false); }
  };
  const setVector = (name: 'position' | 'rotation' | 'scale', index: number, value: number) => {
    if (!selected || !Number.isFinite(value)) return;
    const bounds = name === 'scale' ? [0.25, 12] : name === 'rotation' ? [-180, 180] : [-50, 50];
    const copy = [...selected[name]] as Vector3D;
    copy[index] = clamp(value, bounds[0], bounds[1]);
    editObject(selected.id, { [name]: copy }, selected.id + '/' + name + '/' + index);
  };

  const input = 'w-full rounded bg-[#121b2f] border border-[#34425e] text-slate-100 px-2 py-1.5 text-xs';
  const action = 'rounded border border-[#34425e] px-2.5 py-1.5 text-xs hover:bg-[#27334b] disabled:opacity-40';
  return (
    <section className={styles.tool} aria-label={t('Three.js 3D scene studio', 'Three.js 3D 场景工作室')}>
      <header>
        <span className="font-semibold flex items-center gap-2">
          <Box size={16} className="text-rose-300"/>{t('3D Scene Studio', '3D 场景工作室')}
        </span>
        <div className={styles.group}>
          <button type="button" onClick={() => {
            if (mode === 'play') setMode('edit');
            else if (checkPlayable()) setMode('play');
          }}
            aria-pressed={mode === 'play'} aria-label={t('Toggle 3D play mode', '切换 3D 试玩模式')} disabled={mode !== 'play' && (!scene || !ready || loading)}>
            <Gamepad2 size={15}/>{mode === 'edit' ? t('Playtest', '试玩') : t('Back to Edit', '返回编辑')}
          </button>
          <button type="button" onClick={() => {
            if (!dirty || window.confirm(t('Discard unsaved 3D changes?', '放弃未保存的 3D 修改？'))) void load();
          }} disabled={busy} aria-label={t('Reload 3D level', '重新加载 3D 关卡')}>
            <RefreshCw size={14}/>{t('Reload', '重载')}
          </button>
          <button type="button" onClick={() => void saveOrBuild(true, true)} disabled={!scene || busy || conflict}
            aria-label={t('Export 3D HTML', '导出 3D 网页')}>
            <Download size={14}/>HTML
          </button>
        </div>
        <div className={styles.group}>
          <button type="button" onClick={() => void saveOrBuild(false)}
            disabled={!dirty || busy || conflict} aria-label={t('Save 3D level', '保存 3D 关卡')}>
            <Save size={14}/>{t('Save', '保存')}{dirty ? ' *' : ''}
          </button>
          <button type="button" className={styles.primary}
            onClick={() => void saveOrBuild(true)} disabled={!scene || busy || conflict} aria-label={t('Build 3D game', '构建 3D 游戏')}>
            {busy ? <Loader2 size={14} className="animate-spin"/> : <Gamepad2 size={14}/>}
            {t('Build & Preview', '构建并预览')}
          </button>
        </div>
      </header>
      {viewError && <div className={styles.viewError} role="alert">{viewError === 'game-error'
        ? t('WebGL 2 unavailable. You can still edit and save.', 'WebGL 2 暂不可用，仍可编辑并保存场景。')
        : t('Graphics paused. Current changes are safe.', '图形暂时中断，当前编辑仍保留。')}</div>}
      {message && <div role="status" className={'px-3 py-1.5 text-xs border-b border-[#27334b] ' +
        (conflict ? 'text-amber-300' : 'text-sky-200')}>{message}</div>}
      <div className={styles.layout} data-play={mode === 'play'}>
        <div className="relative min-w-0 min-h-0">
          {active && scene && <iframe ref={iframe} src="/api/scene3d/editor" sandbox="allow-scripts"
            referrerPolicy="no-referrer" title="Three.js editor viewport"
            className="absolute inset-0 w-full h-full border-0"/>}
          {mode === 'edit' && scene && <div className={styles.sceneBar}>
            <button className={styles.topView} type="button" aria-pressed={topView} disabled={!ready}
              title={t('Top view · Select a crystal or exit to check the route', '俯视图 · 选中晶体或终点查看路线')}
              onClick={() => setTopView(value => !value)}>
              <MapIcon size={15}/>{t('Top view', '俯视图')}
            </button>
            <button aria-label={t('Undo scene edit', '撤销场景修改')} title={t('Undo', '撤销')}
              disabled={!history.past.length} onClick={() => dispatch({ type: 'undo' })}><Undo2 size={16}/></button>
            <button aria-label={t('Redo scene edit', '重做场景修改')} title={t('Redo', '重做')}
              disabled={!history.future.length} onClick={() => dispatch({ type: 'redo' })}><Redo2 size={16}/></button>
            <label>{t('Snap', '吸附')}
              <select aria-label={t('Grid snap', '网格吸附')} value={snap} onChange={e => setSnap(Number(e.target.value))}>
                <option value={0}>{t('Off', '关闭')}</option>
                {[0.25, 0.5, 1].map(step => <option key={step} value={step}>{step}</option>)}
              </select>
            </label>
          </div>}
          {!scene && <div className="absolute inset-0 bg-[#0b1222]/80 flex items-center justify-center text-xs">
            {busy ? t('Loading 3D level…', '正在载入 3D 关卡…') : t('Level not loaded', '关卡未载入')}</div>}
        </div>
        <aside className={styles.inspector} onBlur={() => dispatch({ type: 'blur' })} aria-label={t('3D scene inspector', '3D 场景属性')}>
          <label className="text-xs text-slate-300">{t('Level title', '关卡名称')}
            <input className={input + ' mt-1 mb-3'} value={scene?.title || ''} maxLength={100}
              onChange={event => scene && dispatch({ type: 'edit', field: 'title', scene: { ...scene, title: event.target.value } })}/>
          </label>
          {scene && <>
            {(!scene.objects.some(o => o.role === 'goal') || scene.freePlay) && <label className={styles.freePlay}>
              <input type="checkbox" checked={!!scene.freePlay} onChange={event => dispatch({ type: 'edit',
                scene: { ...scene, freePlay: event.target.checked ? true : undefined } })}/>
              {t('Free play without a goal', '自由探索，无需终点')}
            </label>}
            <div className={styles.levelCheck} role="status" data-issue={issues.length > 0 && !checking}>
              {!issues.length || checking ? <><CheckCircle2 size={15}/>{checking
                ? t('Checking routes…', '正在检查路径…') : t('Level checks passed', '关卡检查通过')}</>
                : issues.map(issue => <button key={issue.code + issue.id} type="button" onClick={() => {
                  if (issue.id) focusObject(issue.id);
                  else if (issue.code === 'missing-spawn') setNewRole('spawn');
                  else if (issue.code === 'missing-goal') setNewRole('goal');
                }}><AlertTriangle size={15}/><span>{issue.id && <strong>{scene.objects.find(o => o.id === issue.id)?.name} · </strong>}
                  {describeIssue(issue, t)}</span></button>)}
            </div>
            {topView && mode === 'edit' && <p className={styles.routeNote}>
              {t('Select a crystal or exit. A dashed line shows a clear route from spawn when one is confirmed.',
                '选中晶体或终点，虚线显示从起点出发的参考路径。无法确认通行时不画线。')}
            </p>}
          </>}
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">
            {t('Objects', '场景对象')} ({scene?.objects.length ?? 0}/{MAX_SCENE_OBJECTS})
          </h3>
          <div className="flex gap-1 mb-2">
            <select className={input} value={newRole} aria-label={t('New 3D object role', '新 3D 对象的类型')}
              onChange={event => setNewRole(event.target.value as Role3D)}>
              {roles.map(role => <option key={role} value={role}>{names[role]}</option>)}
            </select>
            <select className={input} value={newShape} aria-label={t('New 3D object shape', '新 3D 对象的形状')}
              onChange={event => setNewShape(event.target.value as Shape3D)}>
              {shapes.map(shape => <option key={shape} value={shape}>{names[shape]}</option>)}
            </select>
            <button type="button" className={action} onClick={addObject} aria-label={t('Add 3D object', '添加 3D 对象')}
              disabled={!scene || scene.objects.length >= MAX_SCENE_OBJECTS ||
                (['spawn','goal'].includes(newRole) && scene.objects.some(obj => obj.role === newRole))}>
              <Plus size={15}/>
            </button>
          </div>
          <div className="flex flex-col gap-1 max-h-[145px] overflow-auto mb-3">
            {scene?.objects.map(obj =>
              <button type="button" key={obj.id} onClick={() => setSelectedId(obj.id)}
                aria-pressed={selectedId === obj.id} data-scene-object={obj.id}
                className={'text-left px-2 py-1.5 rounded border text-xs truncate ' +
                  (selectedId === obj.id ? 'border-sky-400 bg-sky-900/30' : 'border-[#27334b] hover:bg-[#1b2940]')}>
                <span style={{ color: obj.color }}>●</span> {obj.name}
                <span className="text-slate-400 ml-1">({names[obj.role]})</span>
              </button>)}
          </div>
          {!selected ? <p className="text-xs text-slate-400">{t('Select a mesh or an object above to edit its transform and gameplay role.', '点击场景或列表中的物体，修改位置、形状和游戏功能。')}</p> : (
            <div className="border-t border-[#27334b] pt-3 flex flex-col gap-2 text-xs">
              <div className="flex justify-between items-center">
                <strong>{t('Inspector', '对象属性')}</strong>
                <div className="flex gap-1">
                  <button type="button" className={action} title={t('Focus object', '聚焦对象')}
                    aria-label={t('Focus 3D object', '聚焦 3D 对象')} onClick={() => focusObject(selected.id)}><Crosshair size={13}/></button>
                  <button type="button" className={action} aria-label={t('Duplicate 3D object', '复制 3D 对象')} onClick={duplicate}><Copy size={13}/></button>
                  <button type="button" className={action} aria-label={t('Delete 3D object', '删除 3D 对象')} onClick={remove}><Trash2 size={13}/></button>
                </div>
              </div>
              <label>{t('Name', '名称')}
                <input className={input + ' mt-1'} value={selected.name} maxLength={64}
                  onChange={event => editObject(selected.id, { name: event.target.value }, selected.id + '/name')}/>
              </label>
              <div className="flex gap-2">
                <label className="flex-1">{t('Role', '类型')}
                  <select className={input + ' mt-1'} value={selected.role}
                    onChange={event => editObject(selected.id, { role: event.target.value as Role3D })}>
                    {roles.map(role => <option key={role} value={role}
                      disabled={role !== selected.role && ['spawn','goal'].includes(role) &&
                        scene?.objects.some(obj => obj.role === role)}>{names[role]}</option>)}
                  </select>
                </label>
                <label className="flex-1">{t('Shape', '形状')}
                  <select className={input + ' mt-1'} value={selected.shape}
                    onChange={event => editObject(selected.id, { shape: event.target.value as Shape3D })}>
                    {shapes.map(shape => <option key={shape} value={shape}>{names[shape]}</option>)}
                  </select>
                </label>
              </div>
              <label className="flex items-center justify-between">{t('Color', '颜色')}
                <input aria-label={t('3D object color', '3D 对象颜色')} type="color" value={selected.color}
                  onChange={event => editObject(selected.id, { color: event.target.value }, selected.id + '/color')}/>
              </label>
              {(['position','rotation','scale'] as const).map(key =>
                <fieldset key={key}>
                  <legend className="capitalize text-slate-400 mb-1">{names[key]}</legend>
                  <div className="grid grid-cols-3 gap-1">
                    {(['X','Y','Z'] as const).map((axis, index) =>
                      <AxisInput key={selected.id + axis} label={names[key] + ' ' + axis}
                        min={key === 'scale' ? 0.25 : key === 'rotation' ? -180 : -50}
                        max={key === 'scale' ? 12 : key === 'rotation' ? 180 : 50}
                        className={input + ' mt-1'} value={selected[key][index]}
                        onValue={number => setVector(key, index, number)}/>)}
                  </div>
                </fieldset>)}
            </div>
          )}
          <div className={styles.sceneFiles}>
            <input ref={importFile} type="file" accept=".json,application/json" hidden
              aria-label={t('3D scene file', '3D 场景文件')} onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) void importScene(file);
              }}/>
            <button type="button" disabled={busy || !scene} onClick={() => importFile.current?.click()}>
              {t('Import JSON', '导入 JSON')}</button>
            <button type="button" disabled={!scene} onClick={downloadScene}>{t('Export JSON', '导出 JSON')}</button>
          </div>
          <details className={styles.sceneHistory}>
            <summary><History size={15}/>{t('3D versions', '3D 历史版本')} · {versions.length}</summary>
            {versionError ? <p>{t('Could not read versions.', '无法读取历史版本。')}</p>
              : selectedVersion ? <>
                <select value={selectedVersion.buildId} aria-label={t('3D version', '3D 版本')}
                  className={input} onChange={event => setVersion(event.target.value)}>
                  {versions.map(item => <option key={item.buildId} value={item.buildId}>
                    {item.title} · {new Date(item.createdAt).toLocaleString()} · {item.buildId.slice(0, 6)}
                  </option>)}
                </select>
                <button type="button" className={action} disabled={busy}
                  onClick={() => void load(selectedVersion.buildId)}>{t('Load as draft', '载入为草稿')}</button>
                <a href={'/api/builds/' + sessionId + '/' + selectedVersion.buildId + '/download?format=zip'}
                  download>{t('Download ZIP', '下载 ZIP')}</a>
              </> : <p>{t('Your first build will appear here.', '构建后即可查看历史版本。')}</p>}
          </details>
          <p className="text-xs leading-5 mt-4">
            {t('Collect all crystals before reaching the goal. A hazard sends you back to the start. Builds include Three.js and work offline with WebGL 2.',
              '收齐晶体后抵达终点。碰到陷阱会回到出生点。构建会更新预览，导出的网页可在支持 WebGL 2 的浏览器中离线运行。')}
          </p>
        </aside>
      </div>
    </section>
  );
}
