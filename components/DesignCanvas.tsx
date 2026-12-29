'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, FileCode2, GitBranch, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { editBoard, newBoardHistory, redoBoard, undoBoard, type BoardHistory } from '@/lib/design-board/history';
import { type BoardNode, type BoardNodeKind } from '@/lib/design-board/model';
import AssetLibrary, { type AssetItem } from '@/components/AssetLibrary';
import { useLanguage } from './Language';
import { useDraftLoad } from './useDraftLoad';
import styles from './StudioTools.module.css';
import SandboxConsole from '@/components/SandboxConsole';

interface WorkspaceBoardResponse {
  board: BoardHistory['present'];
  revision: string;
  mechanics: Array<{ id: string; title: string }>;
  assets: string[];
  codeDiff: string;
}
interface DragState {
  id: string;
  startX: number;
  startY: number;
  originX: number;
  originY: number;
}

export default function DesignCanvas({ sessionId, active }: { sessionId: string; active: boolean }) {
  const t = useLanguage();
  const kinds = { note: t('note', '便签'), asset: t('asset', '素材'), scene: t('scene', '场景'), mechanic: t('mechanic', '机制') };
  const [emptyTitle, setEmptyTitle] = useState(false);
  const typing = useRef('');
  const [history, setHistory] = useState<BoardHistory | null>(null);
  const [remote, setRemote] = useState<WorkspaceBoardResponse | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [linkTo, setLinkTo] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [view, setView] = useState<'board' | 'diff' | 'assets' | 'sandbox'>('board');
  const [dragging, setDragging] = useState<{ id: string; x: number; y: number } | null>(null);
  const drag = useRef<DragState | null>(null);
  const canvas = useRef<HTMLDivElement | null>(null);
  const board = history?.present;
  const dirty = Boolean(board && remote && JSON.stringify(board) !== JSON.stringify(remote.board));
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);


  const { load, loading } = useDraftLoad<WorkspaceBoardResponse>(
    '/api/design-board/' + sessionId, history, data => {
      setHistory(newBoardHistory(data.board));
      setRemote(data);
      setConflict(false);
      setSelected(null);
    }, setMessage);
  const busy = saving || loading;

  useEffect(() => {
    if (!active || view !== 'diff') return;
    const controller = new AbortController();
    fetch('/api/design-board/' + sessionId, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data: WorkspaceBoardResponse = await response.json();
        if (controller.signal.aborted) return;
        // Do not replace the board revision or local undo history on a diff refresh.
        setRemote(prev => prev && { ...prev, codeDiff: data.codeDiff });
      }).catch(() => {
        if (!controller.signal.aborted) setMessage(t('Could not refresh the code diff.', '无法刷新代码差异。'));
      });
    return () => controller.abort();
  }, [active, sessionId, view, t]);

  useEffect(() => {
    setLinkTo('');
    setEmptyTitle(false);
    typing.current = '';
    const viewport = canvas.current?.parentElement;
    if (!viewport || !selected || view !== 'board') return;
    const observer = new ResizeObserver(() => {
      if (!drag.current && viewport.clientWidth) {
        canvas.current?.querySelector('[data-node-id="' + selected + '"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [selected, view]);

  // Treat a focus-to-blur text edit as one undo operation. Changes are
  // reflected immediately, including when Save is pressed before blur.
  const commit = useCallback((change: Parameters<typeof editBoard>[1], field = '') => {
    const merge = !!field && typing.current === field;
    typing.current = field;
    setMessage('');
    setHistory(previous => {
      if (!previous) return null;
      try {
        const next = editBoard(previous, change);
        return merge ? { ...next, past: previous.past } : next;
      } catch (error) {
        setMessage(error instanceof Error ? error.message : 'Invalid edit');
        return previous;
      }
    });
  }, []);

  const save = useCallback(async () => {
    if (!history || !remote || busy) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await fetch('/api/design-board/' + sessionId, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ board: history.present, revision: remote.revision }),
      });
      const saved = await result.json() as { board?: WorkspaceBoardResponse['board']; revision?: string; error?: string };
      if (result.status === 409) {
        setConflict(true);
        setMessage(t('Save conflict: this board changed in another tab or by an Agent. Reload only if you want to discard your edits.',
          '保存冲突，画布已在其他标签页或助手中发生变化。重新加载将放弃当前修改。'));
        return;
      }
      if (!result.ok || !saved.revision || !saved.board) throw new Error(saved.error || 'Save failed');
      // After a successful CAS, preserve a local edit made during the request.
      setRemote(previous => previous ? { ...previous, board: saved.board!, revision: saved.revision! } : previous);
      setConflict(false);
      setMessage(t('Saved to design.board.json', '画布已保存到 design.board.json'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Save failed');
    } finally {
      setBusy(false);
    }
  }, [history, remote, busy, sessionId, t]);

  const addNode = (kind: BoardNodeKind) => {
    if (!board) return;
    const id = 'node_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const reference = kind === 'asset' ? remote?.assets[0] :
      kind === 'mechanic' ? remote?.mechanics[0]?.id : undefined;
    const node: BoardNode = {
      id, kind, title: kind === 'scene' ? t('New Scene', '新场景') :
        kind === 'mechanic' ? t('New Mechanic', '新机制') : kind === 'asset' ? t('Asset', '素材') : t('Note', '便签'),
      description: '', x: 50 + (board.nodes.length % 3) * 260,
      y: 50 + Math.floor(board.nodes.length / 3) * 170, width: 220, height: 120,
      ...(reference ? { reference } : {}),
    };
    commit({ type: 'add-node', node });
    setSelected(id);
  };

  const onMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const d = drag.current;
    const x = Math.round(Math.max(-2000, Math.min(10000, d.originX + event.clientX - d.startX)) * 10) / 10;
    const y = Math.round(Math.max(-2000, Math.min(10000, d.originY + event.clientY - d.startY)) * 10) / 10;
    setDragging({ id: d.id, x, y });
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const d = drag.current;
    const dx = event.clientX - d.startX;
    const dy = event.clientY - d.startY;
    const x = Math.round(Math.max(-2000, Math.min(10000, d.originX + dx)) * 10) / 10;
    const y = Math.round(Math.max(-2000, Math.min(10000, d.originY + dy)) * 10) / 10;
    drag.current = null;
    setDragging(null);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* released already */ }
    if (x !== d.originX || y !== d.originY) {
      commit({ type: 'update-node', id: d.id, patch: { x, y } });
    }
  };
  const nodes = board?.nodes ?? [];
  const offsetX = -Math.min(0, ...nodes.map(node => node.x - 20));
  const offsetY = -Math.min(0, ...nodes.map(node => node.y - 20));
  const width = offsetX + Math.max(1220, ...nodes.map(node => node.x + node.width + 40));
  const height = offsetY + Math.max(860, ...nodes.map(node => node.y + node.height + 40));
  const positions = (node: BoardNode) => {
    const point = dragging?.id === node.id ? dragging : node;
    return { ...node, x: point.x + offsetX, y: point.y + offsetY };
  };
  const selectedNode = board?.nodes.find(node => node.id === selected) ?? null;

  const onAssetsChanged = useCallback((items: AssetItem[]) => {
    setRemote(previous => previous ? {
      ...previous, assets: [...new Set([...previous.assets, ...items.map(item => item.path)])],
    } : previous);
  }, []);
  const attachAsset = (asset: AssetItem) => {
    if (!history) return;
    const id = 'node_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const node: BoardNode = { id, kind: 'asset', title: asset.filename.slice(0, 100),
      description: asset.mime + ' · ' + asset.license,
      reference: asset.path, x: 50 + (history.present.nodes.length % 3) * 260,
      y: 50 + Math.floor(history.present.nodes.length / 3) * 170,
      width: 220, height: 120 };
    commit({ type: 'add-node', node });
    setSelected(id);
    setView('board');
  };

  return (
    <section className={styles.tool} aria-label={t('Game design canvas', '游戏设计画布')}>
      <header>
        <span className="font-semibold">{t('Design Studio', '设计工作室')}</span>
        <div className={styles.group}>
          <button type="button" onClick={() => setView('board')} aria-pressed={view === 'board'}>{t('Canvas', '画布')}</button>
          <button type="button" onClick={() => setView('diff')} aria-pressed={view === 'diff'}>
            <FileCode2 size={13}/>{t('Code diff', '代码差异')}</button>
          <button type="button" onClick={() => setView('assets')} aria-pressed={view === 'assets'}>{t('Asset Library', '素材库')}</button>
          <button type="button" onClick={() => setView('sandbox')} aria-pressed={view === 'sandbox'}>{t('Isolated Tests', '隔离测试')}</button>
        </div>
        <div className={styles.group}>
          <button type="button" title={t('Undo', '撤销')} aria-label={t('Undo', '撤销')} disabled={!history?.past.length}
            onClick={() => setHistory(h => h ? undoBoard(h) : null)}><ArrowLeft size={16}/></button>
          <button type="button" title={t('Redo', '重做')} aria-label={t('Redo', '重做')} disabled={!history?.future.length}
            onClick={() => setHistory(h => h ? redoBoard(h) : null)}><ArrowRight size={16}/></button>
          <button type="button" aria-label={t('Save board', '保存画布')} onClick={() => void save()} disabled={!dirty || busy || conflict}
            className={styles.primary + ' disabled:opacity-40'}>
            <Save size={13}/>{t('Save', '保存')}{dirty ? ' *' : ''}</button>
          <button type="button" aria-label={t('Reload board', '重新加载画布')} disabled={busy}
            onClick={() => {
              if (!dirty || window.confirm(t('Discard unsaved board changes?', '放弃尚未保存的画布修改？'))) void load();
            }}><RefreshCw size={13}/>{t('Reload', '重载')}</button>
        </div>
      </header>
      {message && <div role="status" className={'px-3 py-2 text-xs border-b border-panel-border ' +
        (conflict ? 'text-amber-300' : 'text-panel-muted')}>{message}</div>}
      {view === 'sandbox' ? (
        <SandboxConsole sessionId={sessionId} />
      ) : view === 'assets' ? (
        <AssetLibrary sessionId={sessionId} onAttach={attachAsset} onCatalogChanged={onAssetsChanged} />
      ) : view === 'diff' ? (
        <div className="flex-1 min-h-0 overflow-auto p-4">
          <p className="text-xs text-panel-muted mb-3">{t('Saved scripts/game.js changes compared with the Git index · First 12,000 characters',
            '已保存的 scripts/game.js 与项目 Git 暂存区的差异 · 最多显示前 12,000 字符')}</p>
          <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-6 bg-panel-bg p-4 rounded-lg">
            {remote?.codeDiff || t('No pending changes to game.js.', 'game.js 没有待提交的改动。')}</pre>
        </div>
      ) : (
        <div className={styles.layout}>
          <div className="flex-1 flex flex-col min-h-0 min-w-0">
            <nav aria-label={t('Add board nodes', '添加画布节点')} className={styles.add}>
              {(['scene','mechanic','note','asset'] as const).map(kind =>
                <button type="button" key={kind} onClick={() => addNode(kind)} disabled={!board || board.nodes.length >= 64}
                  className="px-2 py-1 rounded bg-panel-bg border border-panel-border text-xs hover:border-panel-accent disabled:opacity-30">
                  <Plus size={12} className="inline mr-1" />{kinds[kind]}</button>)}
              <span className="text-[11px] text-panel-muted ml-auto">{nodes.length}{t(' nodes', ' 个节点')} · {board?.edges.length ?? 0}{t(' links', ' 条连线')}</span>
            </nav>
            <div className="flex-1 min-h-0 overflow-auto relative" aria-label={t('Draggable board', '可拖动画布')}>
              <div ref={canvas} className={styles.board} style={{ width, height }}
                onPointerMove={onMove} onPointerUp={endDrag} onPointerCancel={() => { drag.current = null; setDragging(null); }}>
                <svg aria-hidden="true" className="absolute inset-0 pointer-events-none" width={width} height={height}>
                  {board?.edges.map(edge => {
                    const a = board.nodes.find(n => n.id === edge.from);
                    const b = board.nodes.find(n => n.id === edge.to);
                    if (!a || !b) return null;
                    const from = positions(a), to = positions(b);
                    return <g key={edge.id}>
                      <line x1={from.x + from.width / 2} y1={from.y + from.height / 2}
                        x2={to.x + to.width / 2} y2={to.y + to.height / 2}
                        stroke="#e94560" strokeOpacity=".65" strokeWidth="2" />
                    </g>;
                  })}
                </svg>
                {board?.nodes.map(node => {
                  const display = positions(node);
                  const chosen = node.id === selected;
                  return <button type="button" key={node.id}
                    data-node-id={node.id} aria-pressed={chosen}
                    onClick={() => setSelected(node.id)}
                    onPointerDown={event => {
                      if (event.button !== 0) return;
                      event.preventDefault();
                      setSelected(node.id);
                      drag.current = { id: node.id, startX: event.clientX,
                        startY: event.clientY, originX: node.x, originY: node.y };
                      canvas.current?.setPointerCapture(event.pointerId);
                    }}
                    className={'absolute text-left rounded-lg shadow-lg p-3 border touch-none select-none cursor-grab active:cursor-grabbing ' +
                      (chosen ? 'border-panel-accent bg-[#29334c]' : 'border-[#36415c] bg-[#1d273d]')}
                    style={{ left: display.x, top: display.y, width: node.width, height: node.height }}>
                    <span className="block text-[10px] uppercase tracking-wider text-panel-muted">{kinds[node.kind]}</span>
                    <strong className="block mt-1 text-sm truncate">{node.title}</strong>
                    <span className="block mt-1 text-xs text-panel-muted line-clamp-2">{node.description || node.reference || t('Click to inspect', '点按以编辑')}</span>
                    {node.kind === 'asset' && /assets\/[a-f0-9]{64}\.(png|jpg|webp)$/.test(node.reference || '') && (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img alt="" src={'/api/assets/' + sessionId + '/' + node.reference!.split('/')[1].split('.')[0]}
                        className="absolute bottom-1 right-2 w-10 h-10 object-contain" />
                    )}
                  </button>;
                })}
              </div>
            </div>
          </div>
          <aside className={styles.inspector} aria-label={t('Node inspector', '节点属性')}>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold">{t('Inspector', '节点属性')}</h3>
              {selectedNode && <button type="button" title={t('Delete selected node', '删除当前节点')} aria-label={t('Delete selected node', '删除当前节点')}
                className="text-red-300 p-1" onClick={() => { commit({ type: 'remove-node', id: selectedNode.id }); setSelected(null); }}>
                <Trash2 size={15}/></button>}
            </div>
            {!selectedNode ? <p className="text-xs text-panel-muted">{t('Select a node to edit its properties or connect it to another node.', '选择节点即可修改属性或连接其他节点。')}</p> : (
              <div className="flex flex-col gap-3 text-xs">
                <label className="flex flex-col gap-1">{t('Title', '标题')}
                  <input key={selectedNode.id + ':title'} value={emptyTitle ? '' : selectedNode.title} maxLength={100}
                    className="rounded bg-panel-bg border border-panel-border px-2 py-1"
                    onChange={e => {
                      setEmptyTitle(!e.target.value.trim());
                      if (e.target.value.trim()) commit({ type: 'update-node', id: selectedNode.id, patch: { title: e.target.value } }, 'title');
                    }}
                    onBlur={() => { setEmptyTitle(false); typing.current = ''; }} />
                </label>
                <label className="flex flex-col gap-1">{t('Description', '描述')}
                  <textarea key={selectedNode.id + ':desc'} value={selectedNode.description} maxLength={1200} rows={4}
                    className="rounded bg-panel-bg border border-panel-border px-2 py-1"
                    onChange={e => commit({ type: 'update-node', id: selectedNode.id, patch: { description: e.target.value } }, 'description')}
                    onBlur={() => { typing.current = ''; }} />
                </label>
                <p className="break-all text-panel-muted">{t('Node ID', '节点 ID')} · {selectedNode.id}</p>
                {selectedNode.kind === 'mechanic' && <label className="flex flex-col gap-1">{t('GDD mechanic', '游戏机制')}
                  <select aria-label={t('GDD mechanic reference', '对应的游戏机制')} value={selectedNode.reference || ''}
                    onChange={e => commit({type:'set-reference',id:selectedNode.id,reference:e.target.value || null})}
                    className="rounded bg-panel-bg border border-panel-border px-2 py-1">
                    <option value="">{t('No reference', '不引用')}</option>
                    {remote?.mechanics.map(m => <option key={m.id} value={m.id}>{m.id}</option>)}
                  </select>
                </label>}
                {selectedNode.kind === 'asset' && <label className="flex flex-col gap-1">{t('Workspace asset', '项目素材')}
                  <select aria-label={t('Asset reference', '对应的素材')} value={selectedNode.reference || ''}
                    onChange={e => commit({type:'set-reference',id:selectedNode.id,reference:e.target.value || null})}
                    className="rounded bg-panel-bg border border-panel-border px-2 py-1">
                    <option value="">{t('No reference', '不引用')}</option>
                    {remote?.assets.map(asset => <option key={asset} value={asset}>{asset}</option>)}
                  </select>
                </label>}
                <label className="flex flex-col gap-1">{t('Connect to', '连接至')}
                  <select aria-label={t('Connection target', '连接目标')} value={linkTo} onChange={e => setLinkTo(e.target.value)}
                    className="rounded bg-panel-bg border border-panel-border px-2 py-1">
                    <option value="">{t('Select target', '选择目标')}</option>
                    {board?.nodes.filter(n => n.id !== selectedNode.id).map(n =>
                      <option key={n.id} value={n.id}>{n.title} ({n.id.slice(-5)})</option>)}
                  </select>
                </label>
                <button type="button" disabled={!linkTo || !board?.nodes.some(n => n.id === linkTo && n.id !== selectedNode.id)}
                  onClick={() => { if (linkTo) commit({ type:'add-edge',edge:{
                    id:'edge_'+crypto.randomUUID().replace(/-/g,'').slice(0,20),
                    from:selectedNode.id,to:linkTo,label:'' } }); setLinkTo(''); }}
                  className="px-2 py-1 rounded bg-panel-accent text-white disabled:opacity-40 flex gap-1 items-center justify-center">
                  <GitBranch size={13}/>{t('Add connection', '添加连线')}</button>
                {board?.edges.filter(edge => edge.from === selectedNode.id || edge.to === selectedNode.id).map(edge =>
                  <div key={edge.id} className="flex justify-between items-center gap-2">
                    <span className="truncate">{edge.from === selectedNode.id ? '→' : '←'} {board.nodes.find(n =>
                      n.id === (edge.from === selectedNode.id ? edge.to : edge.from))?.title}</span>
                    <button type="button" aria-label={t('Remove connection', '移除连线')} title={t('Remove connection', '移除连线')}
                      onClick={() => commit({type:'remove-edge',id:edge.id})}><Trash2 size={12}/></button>
                  </div>)}
              </div>)}
            <div className="mt-5 border-t border-panel-border pt-3">
              <p className="font-semibold text-xs mb-2">{t('Referenced assets', '引用的素材')}</p>
              {remote?.assets.length ? remote.assets.map(a => <div key={a} className="text-xs text-panel-muted break-all mb-1">{a}</div>)
                : <p className="text-xs text-panel-muted">{t('No local assets yet.', '暂无本地素材。')}</p>}
            </div>
          </aside>
        </div>
      )}
      <footer className="shrink-0 px-3 py-1 text-[11px] text-panel-muted border-t border-panel-border">
        <span>{remote?.mechanics.length ?? 0}{t(' design mechanics', ' 项游戏机制')} · </span>
        {busy ? t('Syncing…', '同步中…') : dirty ? t('Unsaved changes', '尚未保存') : t('Saved', '已保存')}
      </footer>
    </section>
  );
}
