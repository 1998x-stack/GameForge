'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Box, Copy, Download, Gamepad2, Loader2, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { compileScene3D } from '@/lib/scene3d/player';
import {
  MAX_SCENE_OBJECTS, parseScene3D, starterScene3D,
  type Role3D, type Scene3D, type SceneObject3D, type Shape3D, type Vector3D,
} from '@/lib/scene3d/model';

const roles: Role3D[] = ['decoration', 'obstacle', 'spawn', 'goal'];
const shapes: Shape3D[] = ['box', 'sphere', 'cylinder'];
const palette: Record<Role3D, string> = {
  decoration: '#34d399', obstacle: '#fb7185', spawn: '#38bdf8', goal: '#a78bfa',
};
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.round(value * 100) / 100));

export default function Scene3DEditor({
  sessionId, onBuild,
}: { sessionId: string; onBuild: (url: string, buildId: string) => void }) {
  const [scene, setScene] = useState<Scene3D | null>(null);
  const [saved, setSaved] = useState<Scene3D | null>(null);
  const [revision, setRevision] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<'edit' | 'play'>('edit');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState('');
  const [newRole, setNewRole] = useState<Role3D>('obstacle');
  const [newShape, setNewShape] = useState<Shape3D>('box');
  const iframe = useRef<HTMLIFrameElement>(null);
  const sceneRef = useRef<Scene3D | null>(null);
  // The iframe loads once per session and receives bounded JSON updates.
  const iframeHtml = useMemo(() => compileScene3D(starterScene3D(), true), []);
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


  useEffect(() => { sceneRef.current = scene; }, [scene]);
  const load = useCallback(async () => {
    setBusy(true);
    setMessage('');
    setConflict(false);
    try {
      const res = await fetch('/api/scene3d/' + sessionId, { cache: 'no-store' });
      const data = await res.json() as { scene?: Scene3D; revision?: string; error?: string };
      if (!res.ok || !data.scene || !data.revision) throw new Error(data.error || 'Cannot load level');
      const parsed = parseScene3D(data.scene);
      setScene(parsed);
      setSaved(parsed);
      setRevision(data.revision);
      setSelectedId(null);
      setMode('edit');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Unable to load level');
    } finally { setBusy(false); }
  }, [sessionId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!ready || !scene) return;
    iframe.current?.contentWindow?.postMessage({
      type: 'scene3d:update', scene, editMode: mode === 'edit',
    }, '*');
  }, [scene, mode, ready]);
  useEffect(() => {
    if (!ready) return;
    iframe.current?.contentWindow?.postMessage({ type: 'scene3d:select', id: selectedId }, '*');
  }, [ready, selectedId]);
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow || !event.data ||
          typeof event.data !== 'object') return;
      const msg = event.data as { type?: string; id?: unknown; x?: unknown; z?: unknown };
      if (msg.type === 'scene3d:ready') {
        setReady(true);
      } else if (msg.type === 'scene3d:selection') {
        setSelectedId(typeof msg.id === 'string' &&
          sceneRef.current?.objects.some(obj => obj.id === msg.id) ? msg.id : null);
      } else if (msg.type === 'scene3d:moved' && typeof msg.id === 'string' &&
          typeof msg.x === 'number' && Number.isFinite(msg.x) &&
          typeof msg.z === 'number' && Number.isFinite(msg.z)) {
        const x = clamp(msg.x, -50, 50);
        const z = clamp(msg.z, -50, 50);
        setScene(current => current ? {
          ...current, objects: current.objects.map(obj => obj.id === msg.id ?
            { ...obj, position: [x, obj.position[1], z] as Vector3D } : obj),
        } : null);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);
  const editObject = (id: string, patch: Partial<SceneObject3D>) => {
    setScene(current => {
      if (!current) return null;
      try {
        return parseScene3D({
          ...current, objects: current.objects.map(obj => obj.id === id ? { ...obj, ...patch } : obj),
        });
      } catch (error) {
        setMessage(error instanceof Error ? error.message : 'Invalid object');
        return current;
      }
    });
  };
  const addObject = () => {
    if (!scene || scene.objects.length >= MAX_SCENE_OBJECTS ||
        (['spawn', 'goal'].includes(newRole) && scene.objects.some(obj => obj.role === newRole))) return;
    const id = 'obj_' + crypto.randomUUID().replace(/-/g, '');
    const item: SceneObject3D = {
      id, name: newRole[0].toUpperCase() + newRole.slice(1) + ' ' + (scene.objects.length + 1),
      shape: newShape, role: newRole, position: [0, 0.8, 0], rotation: [0, 0, 0],
      scale: [1.5, 1.5, 1.5], color: palette[newRole],
    };
    setScene({ ...scene, objects: [...scene.objects, item] });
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
    setScene({ ...scene, objects: [...scene.objects, copy] });
    setSelectedId(id);
  };
  const remove = () => {
    if (!scene || !selected) return;
    setScene({ ...scene, objects: scene.objects.filter(obj => obj.id !== selected.id) });
    setSelectedId(null);
  };
  const saveOrBuild = async (build: boolean, exportHtml = false) => {
    if (!scene || !revision || busy || conflict) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/scene3d/' + sessionId, {
        method: build ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scene, revision }),
      });
      const result = await response.json() as {
        scene?: Scene3D; revision?: string; previewUrl?: string; buildId?: string;
        warning?: string; error?: string;
      };
      if (response.status === 409) {
        setConflict(true);
        setMessage('Save conflict: the level was edited elsewhere. Reload to discard local edits.');
        return;
      }
      if (!response.ok || !result.scene || !result.revision) {
        throw new Error(result.error || 'Unable to save level');
      }
      setSaved(result.scene);
      setRevision(result.revision);
      setMessage(result.warning || (exportHtml ? 'Downloaded offline 3D game HTML.' :
        build ? '3D game built successfully.' : '3D level saved.'));
      if (build) {
        if (!result.buildId || !result.previewUrl) throw new Error('Build did not produce a downloadable artifact');
        if (exportHtml) {
          const link = document.createElement('a');
          link.href = '/api/builds/' + sessionId + '/' + result.buildId + '/download?format=html';
          link.download = 'ai-game-' + result.buildId + '.html';
          document.body.appendChild(link);
          link.click();
          link.remove();
        } else {
          onBuild(result.previewUrl, result.buildId);
        }
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Build failed');
    } finally { setBusy(false); }
  };
  const setVector = (name: 'position' | 'rotation' | 'scale', index: number, value: number) => {
    if (!selected || !Number.isFinite(value)) return;
    const bounds = name === 'scale' ? [0.25, 12] : name === 'rotation' ? [-180, 180] : [-50, 50];
    const copy = [...selected[name]] as Vector3D;
    copy[index] = clamp(value, bounds[0], bounds[1]);
    editObject(selected.id, { [name]: copy });
  };

  const input = 'w-full rounded bg-[#121b2f] border border-[#34425e] text-slate-100 px-2 py-1.5 text-xs';
  const action = 'rounded border border-[#34425e] px-2.5 py-1.5 text-xs hover:bg-[#27334b] disabled:opacity-40';
  return (
    <section className="flex h-full min-h-0 flex-col bg-[#0b1222] text-slate-100" aria-label="Three.js 3D scene studio">
      <header className="flex flex-wrap items-center gap-2 shrink-0 p-2 border-b border-[#27334b]">
        <span className="font-semibold text-sm flex items-center gap-2 mr-auto">
          <Box size={15} className="text-sky-400"/> 3D Scene Studio
        </span>
        <button type="button" className={action} onClick={() => setMode(mode === 'edit' ? 'play' : 'edit')}
          aria-label="Toggle 3D play mode" disabled={!scene}>
          <Gamepad2 size={13} className="inline mr-1"/>{mode === 'edit' ? 'Playtest' : 'Back to Edit'}
        </button>
        <button type="button" className={action} onClick={() => void load()} disabled={busy} aria-label="Reload 3D level">
          <RefreshCw size={13} className="inline mr-1"/>Reload
        </button>
        <button type="button" className={action} onClick={() => void saveOrBuild(true, true)} disabled={!scene || busy || conflict} aria-label="Export 3D HTML">
          <Download size={13} className="inline mr-1"/>HTML
        </button>
        <button type="button" className={action} onClick={() => void saveOrBuild(false)}
          disabled={!dirty || busy || conflict} aria-label="Save 3D level">
          <Save size={13} className="inline mr-1"/>Save{dirty ? ' *' : ''}
        </button>
        <button type="button" className="rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 px-3 py-1.5 text-xs"
          onClick={() => void saveOrBuild(true)} disabled={!scene || busy || conflict} aria-label="Build 3D game">
          {busy ? <Loader2 size={13} className="inline mr-1 animate-spin"/> : <Gamepad2 size={13} className="inline mr-1"/>}
          Build & Preview
        </button>
      </header>
      {message && <div role="status" className={'px-3 py-1.5 text-xs border-b border-[#27334b] ' +
        (conflict ? 'text-amber-300' : 'text-sky-200')}>{message}</div>}
      <div className="flex flex-col lg:flex-row flex-1 min-h-0">
        <div className="relative flex-1 min-w-0 min-h-[220px]">
          <iframe ref={iframe} srcDoc={iframeHtml} sandbox="allow-scripts"
            referrerPolicy="no-referrer" title="Three.js editor viewport"
            className="absolute inset-0 w-full h-full border-0"/>
          {!scene && <div className="absolute inset-0 bg-[#0b1222]/80 flex items-center justify-center text-xs">
            {busy ? 'Loading 3D level...' : 'Level not loaded'}</div>}
        </div>
        <aside className="lg:w-[258px] w-full lg:border-l border-t lg:border-t-0 border-[#27334b] overflow-auto p-3 shrink-0 max-h-[280px] lg:max-h-none"
          aria-label="3D scene inspector">
          <label className="text-xs text-slate-300">Level title
            <input className={input + ' mt-1 mb-3'} value={scene?.title || ''} maxLength={100}
              onChange={event => setScene(current => current ?
                { ...current, title: event.target.value } : null)}/>
          </label>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">
            Objects ({scene?.objects.length ?? 0}/{MAX_SCENE_OBJECTS})
          </h3>
          <div className="flex gap-1 mb-2">
            <select className={input} value={newRole} aria-label="New 3D object role"
              onChange={event => setNewRole(event.target.value as Role3D)}>
              {roles.map(role => <option key={role} value={role}>{role}</option>)}
            </select>
            <select className={input} value={newShape} aria-label="New 3D object shape"
              onChange={event => setNewShape(event.target.value as Shape3D)}>
              {shapes.map(shape => <option key={shape}>{shape}</option>)}
            </select>
            <button type="button" className={action} onClick={addObject} aria-label="Add 3D object"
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
                <span className="text-slate-500 ml-1">({obj.role})</span>
              </button>)}
          </div>
          {!selected ? <p className="text-xs text-slate-400">Select a mesh or an object above to edit its transform and gameplay role.</p> : (
            <div className="border-t border-[#27334b] pt-3 flex flex-col gap-2 text-xs">
              <div className="flex justify-between items-center">
                <strong>Inspector</strong>
                <div className="flex gap-1">
                  <button type="button" className={action} aria-label="Duplicate 3D object" onClick={duplicate}><Copy size={13}/></button>
                  <button type="button" className={action} aria-label="Delete 3D object" onClick={remove}><Trash2 size={13}/></button>
                </div>
              </div>
              <label>Name
                <input className={input + ' mt-1'} value={selected.name} maxLength={64}
                  onChange={event => editObject(selected.id, { name: event.target.value })}/>
              </label>
              <div className="flex gap-2">
                <label className="flex-1">Role
                  <select className={input + ' mt-1'} value={selected.role}
                    onChange={event => editObject(selected.id, { role: event.target.value as Role3D })}>
                    {roles.map(role => <option key={role} value={role}
                      disabled={role !== selected.role && ['spawn','goal'].includes(role) &&
                        scene?.objects.some(obj => obj.role === role)}>{role}</option>)}
                  </select>
                </label>
                <label className="flex-1">Shape
                  <select className={input + ' mt-1'} value={selected.shape}
                    onChange={event => editObject(selected.id, { shape: event.target.value as Shape3D })}>
                    {shapes.map(shape => <option key={shape}>{shape}</option>)}
                  </select>
                </label>
              </div>
              <label className="flex items-center justify-between">Color
                <input aria-label="3D object color" type="color" value={selected.color}
                  onChange={event => editObject(selected.id, { color: event.target.value })}/>
              </label>
              {(['position','rotation','scale'] as const).map(key =>
                <fieldset key={key}>
                  <legend className="capitalize text-slate-400 mb-1">{key}</legend>
                  <div className="grid grid-cols-3 gap-1">
                    {(['X','Y','Z'] as const).map((axis, index) =>
                      <label key={axis}>{axis}
                        <input aria-label={key + ' ' + axis} type="number" step="0.5"
                          min={key === 'scale' ? 0.25 : key === 'rotation' ? -180 : -50}
                          max={key === 'scale' ? 12 : key === 'rotation' ? 180 : 50}
                          className={input + ' mt-1'} value={selected[key][index]}
                          onChange={event => setVector(key, index, Number(event.target.value))}/>
                      </label>)}
                  </div>
                </fieldset>)}
            </div>
          )}
          <p className="text-[10px] leading-4 text-slate-500 mt-4">
            Build replaces this session&apos;s current game preview. Exported HTML can be deployed as a static page; Three.js loads from a pinned CDN.
          </p>
        </aside>
      </div>
    </section>
  );
}
