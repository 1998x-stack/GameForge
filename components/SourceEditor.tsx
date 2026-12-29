'use client';

import { useEffect, useRef, useState } from 'react';
import { FlaskConical, History, RefreshCw, Save } from 'lucide-react';
import { CONFIG } from '@/lib/config';
import { useLanguage } from './Language';
import styles from './SourceEditor.module.css';

interface SourceFile {
  source: string;
  revision: string;
  locked: boolean;
  runId: string | null;
  durableRevision?: number;
  versions: { buildId: string; createdAt: string }[];
  acceptedBuildId?: string;
}
interface Props {
  sessionId: string;
  active: boolean;
  busy: boolean;
  onDirty: (value: boolean) => void;
  onForge: () => void;
}

export default function SourceEditor({ sessionId, active, busy, onDirty, onForge }: Props) {
  const t = useLanguage();
  const [saved, setSaved] = useState<SourceFile>();
  const [source, setSource] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [readError, setReadError] = useState(false);
  const [selected, setSelected] = useState('');
  const [loaded, setLoaded] = useState('');
  const [loadingVersion, setLoadingVersion] = useState(false);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const numbers = useRef<HTMLPreElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const url = '/api/source/' + sessionId;
  const dirty = !!saved && source !== saved.source;
  const bytes = new TextEncoder().encode(source).length;
  const large = bytes > CONFIG.forge.maxSourceBytes;
  const readOnly = pending || saving || busy || loadingVersion || !saved || saved.locked;
  const chosen = saved?.versions.find(v => v.buildId === selected)?.buildId ?? saved?.versions[0]?.buildId;

  useEffect(() => {
    onDirty(dirty);
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty, onDirty]);

  useEffect(() => {
    if (!active || dirty || saving || busy) return;
    const controller = new AbortController();
    setPending(true);
    fetch(url, { signal: controller.signal, cache: 'no-store' })
      .then(async res => {
        if (!res.ok) throw new Error();
        const data: SourceFile = await res.json();
        if (controller.signal.aborted) return;
        setSaved(data);
        setSource(data.source);
        setReadError(false);
      }).catch(() => {
        if (!controller.signal.aborted) {
          setSaved(undefined);
          setReadError(true);
        }
      }).finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [active, url, dirty, saving, busy, reload]);

  async function loadVersion() {
    if (!saved || !chosen || readOnly) return;
    if (dirty && !window.confirm(t('Replace your unsaved code with this version?', '用此版本替换尚未保存的修改？'))) return;
    setError('');
    setLoadingVersion(true);
    try {
      const response = await fetch(url + '?build=' + chosen, { cache: 'no-store' });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (data.buildId !== chosen || typeof data.source !== 'string') throw new Error();
      // Keep the live revision originally read, even if another tab has since saved.
      setSource(data.source);
      setLoaded(data.source === saved.source ? '' : chosen);
      setMessage(data.source === saved.source ? t('Already current', '与已保存代码相同') : '');
      if (editor.current) editor.current.scrollTop = 0;
    } catch {
      setError(t('Unable to read this verified version.', '此版本的验证记录或源码不可用。'));
    } finally { setLoadingVersion(false); }
  }

  async function save(verify: boolean) {
    if (readOnly || !saved || large || !source.trim()) return;
    setSaving(true);
    setMessage('');
    setError('');
    const headers = { 'Content-Type': 'application/json' };
    try {
      let revision = saved.revision;
      if (dirty) {
        const res = await fetch(url, { method: 'PUT', headers, body: JSON.stringify({ source, revision }) });
        const data = await res.json();
        if (!res.ok) {
          if (res.status === 422) {
            if (data.line) {
              const lines = source.split('\n');
              const start = lines.slice(0, data.line - 1).join('\n').length + (data.line > 1 ? 1 : 0);
              editor.current?.focus();
              editor.current?.setSelectionRange(start, start + (lines[data.line - 1]?.length ?? 0));
            }
            throw new Error(t('Syntax error', '语法错误') + ' · ' + data.line + ':' + data.column);
          }
          if (res.status === 409) throw new Error(t('Save conflict. Copy your edits before reloading the saved file.',
            '保存冲突。请复制并保留本次修改，再重新加载最新文件。'));
          if (res.status === 423) throw new Error(t('This project is under review. Open Forge to finish it.', '项目正在验收，请先在工作台处理。'));
          throw new Error(data.error);
        }
        revision = data.revision;
        setSaved({ ...saved, source, revision });
        setLoaded('');
        setMessage(t('Saved', '已保存'));
      }
      if (verify) {
        const res = await fetch('/api/forge/' + sessionId, {
          method: 'POST', headers, body: JSON.stringify({ action: 'verify', runId: saved.runId,
            expectedDurableRunId: saved.durableRevision == null ? null : saved.runId, expectedRevision: saved.durableRevision ?? null,
            commandId: crypto.randomUUID(), sourceRevision: revision }),
        });
        if (!res.ok) {
          const reason = (await res.json()).error;
          if (reason?.startsWith('Open Forge')) {
            throw new Error(t('Open Forge and load a design before verifying.', '请先在工作台载入设计，再验证代码。'));
          }
          throw new Error(reason);
        }
        onForge();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Save failed', '保存失败'));
    } finally { setSaving(false); }
  }

  return <section className={styles.editor} aria-label={t('Source editor', '代码编辑器')}>
    <header>
      <strong>scripts/game.js{dirty && ' *'}</strong>
      <div>
        <button onClick={() => {
          if (dirty && !window.confirm(t('Discard your unsaved changes and reload?', '放弃未保存的修改并重新加载？'))) return;
          setSource(saved?.source ?? '');
          setMessage('');
          setError('');
          setLoaded('');
          setReload(v => v + 1);
        }} disabled={pending || saving || loadingVersion || busy} title={t('Reload saved file', '重新加载已保存文件')}
          aria-label={t('Reload saved file', '重新加载已保存文件')}><RefreshCw size={15}/></button>
        <button onClick={() => void save(false)} disabled={readOnly || !dirty || large || !source.trim()}>
          <Save size={15}/>{t('Save', '保存')}</button>
        <button className={styles.run} onClick={() => void save(true)} disabled={readOnly || large || !source.trim()}>
          <FlaskConical size={15}/>{t('Save & verify', '保存并验证')}</button>
      </div>
    </header>
    {saved && chosen && !saved.locked && <div className={styles.history}>
      <History size={16} aria-hidden="true"/>
      <select aria-label={t('Verified versions', '验证通过的版本')} value={chosen} disabled={readOnly}
        onChange={e => setSelected(e.target.value)}>
        {saved.versions.map(v => <option key={v.buildId} value={v.buildId}>
          {v.buildId.slice(0, 8)} · {new Date(v.createdAt).toLocaleString()}
          {v.buildId === saved.acceptedBuildId ? t(' · Accepted', ' · 已验收') : ''}
        </option>)}
      </select>
      <button disabled={readOnly} onClick={() => void loadVersion()}>{t('Load code', '载入代码')}</button>
    </div>}
    {loaded && dirty && <p>{t('Loaded only game.js from ', '仅载入了此版本的 game.js · ') + loaded.slice(0, 8) +
      t('. Save to apply. Use “Copy as draft” in Forge to include the design and assets.', '。保存后生效。如需同时恢复设计和素材，请在工作台选择“另存草稿”。')}</p>}
    {saved && (!saved.source || saved.locked) && <p>
      {saved.locked ? t('Read only while a run or review is active.', '运行或验收期间，代码只读。')
        : t('Load a design to get starter code and tests.', '载入模板即可获得起始代码和测试。')}
      <button onClick={onForge}>{t('Open Forge', '前往工作台')} →</button>
    </p>}
    {readError && <p role="alert">{t('Unable to read scripts/game.js', '无法读取 scripts/game.js')}</p>}
    {error && <p role="alert">{error}</p>}
    <div className={styles.code}>
      <pre ref={numbers} aria-hidden="true">{source.split('\n').map((_, index) => index + 1).join('\n')}</pre>
      <textarea ref={editor} value={source} aria-label={t('Game source', '游戏源码')} aria-busy={pending || loadingVersion} spellCheck={false}
        autoCapitalize="off" autoCorrect="off" wrap="off" readOnly={readOnly} onChange={e => {
          setSource(e.target.value); setMessage(''); setError(''); setLoaded('');
        }} onScroll={event => { if (numbers.current) numbers.current.scrollTop = event.currentTarget.scrollTop; }}
        onKeyDown={event => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            void save(false);
          }
        }}/>
    </div>
    <footer>
      <span role="status">{pending ? t('Loading…', '加载中…') : saving ? t('Saving…', '保存中…') :
        dirty ? t('Unsaved changes', '尚未保存') : message || saved?.revision.slice(0, 10)}</span>
      <span className={large ? styles.large : undefined}>{bytes.toLocaleString()} / {CONFIG.forge.maxSourceBytes.toLocaleString()} B</span>
    </footer>
  </section>;
}
