'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, Maximize2, Minimize2, RotateCcw } from 'lucide-react';
import type { GameError } from './ErrorConsole';
import type { Genre } from './GameArt';
import { useLanguage } from './Language';
import styles from './GameFrame.module.css';

interface Props {
  url: string;
  title: string;
  hint?: string;
  onError?: (error: GameError) => void;
  onEscape?: () => void;
  arcade?: { genre: Genre; best: number; record: (genre: Genre, score: number) => void };
}

export default function GameFrame({ url, title, hint, onError, onEscape, arcade }: Props) {
  const t = useLanguage();
  const language = t('en', 'zh-CN');
  const iframe = useRef<HTMLIFrameElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const [serial, setSerial] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error' | 'unknown' | 'suspended'>('loading');
  const togglingFullscreen = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const focus = useCallback(() => iframe.current?.focus({ preventScroll: true }), []);

  useLayoutEffect(() => {
    let failed = false;
    let reported = 0;
    setStatus('loading');
    const timer = window.setTimeout(() => setStatus(s => s === 'loading' ? 'unknown' : s), 10000);
    const handler = (event: MessageEvent) => {
      if (!iframe.current || event.origin !== 'null' || event.source !== iframe.current.contentWindow ||
          !event.data || typeof event.data !== 'object') return;
      const { type, message, source, lineno, colno } = event.data;
      if (type === 'game-error') {
        failed = true;
        setStatus('error');
        if (reported++ < 10) onError?.({
          message: typeof message === 'string' ? message.slice(0, 1000) : 'Game error',
          source: typeof source === 'string' ? source.slice(0, 240) : '',
          lineno: Number.isSafeInteger(lineno) ? lineno : 0, colno: Number.isSafeInteger(colno) ? colno : 0,
        });
      } else if (type === 'scene3d:suspended') {
        setStatus('suspended');
      } else if ((!failed && type === 'game-ready') || type === 'scene3d:ready') {
        // A WebGL retry reloads the same iframe and can recover from an error.
        failed = false;
        setStatus('ready');
        if (!reported++) focus();
      }
    };
    window.addEventListener('message', handler);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('message', handler);
    };
  }, [url, onError, serial, focus]);

  useEffect(() => {
    const frame = iframe.current?.contentWindow;
    if (!frame || status !== 'ready') return;
    const starter = arcade && url === '/api/starters/' + arcade.genre ? arcade : undefined;
    function receive(event: MessageEvent) {
      if (!starter || event.source !== frame || event.origin !== 'null' || event.data?.type !== 'game-score') return;
      starter.record(starter.genre, event.data.score);
    }
    if (starter) window.addEventListener('message', receive);
    // The sandbox has an opaque origin. Only built-in games receive a score.
    frame.postMessage({ type: 'game-preferences', language, ...(starter && { best: starter.best }) }, '*');
    return () => window.removeEventListener('message', receive);
  }, [url, status, language, arcade]);

  useEffect(() => {
    function changed() { setExpanded(!!container.current && document.fullscreenElement === container.current); }
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.fullscreenElement) setExpanded(false);
    }
    function gameEscape(event: MessageEvent) {
      if (!iframe.current || event.source !== iframe.current.contentWindow ||
        event.data?.type !== 'game-escape' || document.fullscreenElement) return;
      if (expanded) setExpanded(false);
      else onEscape?.();
    }
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('keydown', escape);
    window.addEventListener('message', gameEscape);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('keydown', escape);
      window.removeEventListener('message', gameEscape);
    };
  }, [expanded, onEscape]);
  async function fullscreen() {
    const target = container.current;
    if (!target?.isConnected || togglingFullscreen.current) return;
    togglingFullscreen.current = true;
    try {
      if (expanded) {
        if (document.fullscreenElement === target) await document.exitFullscreen();
        setExpanded(false);
      } else await target.requestFullscreen();
    } catch {
      // The view may have closed, or the browser may not support fullscreen.
      if (target.isConnected) setExpanded(!expanded || document.fullscreenElement === target);
    } finally {
      togglingFullscreen.current = false;
      if (target.isConnected) focus();
    }
  }
  const action = expanded ? t('Exit fullscreen', '退出全屏') : t('Enter fullscreen', '全屏');
  return <div ref={container} className={styles.box} data-expanded={expanded}>
    <div className={styles.stage}>
      <iframe key={url + '#' + serial} ref={iframe} title={title} sandbox="allow-scripts"
        src={url} referrerPolicy="no-referrer" />
      {status === 'loading' && <div className={styles.loading} role="status">
        <Loader2 className="animate-spin" />{t('Loading game…', '正在加载游戏…')}
      </div>}
    </div>
    <div className={styles.bar}>
      <span role="status" data-status={status}>{status === 'error' ? t('Game error', '运行错误')
        : status === 'suspended' ? t('Graphics paused. Waiting for WebGL…', '画面暂停，等待 WebGL 恢复…')
        : status === 'unknown' ? t('No ready signal. Try restarting.', '没有收到就绪信号，请尝试重启。')
        : hint || t('Click the game to use the keyboard', '点击画面后即可使用键盘')}</span>
      <button aria-label={t('Refresh game', '重新开始')} title={t('Refresh game', '重新开始')}
        onClick={() => setSerial(n => n + 1)}><RotateCcw size={17}/></button>
      <button aria-label={action} title={action} onClick={fullscreen}>
        {expanded ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}
      </button>
    </div>
  </div>;
}
