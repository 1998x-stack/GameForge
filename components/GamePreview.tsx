'use client';

import { useEffect, useState } from 'react';
import { Download, Gamepad2, Globe, Loader2, Package, Upload } from 'lucide-react';
import type { GameError } from '@/components/ErrorConsole';
import { gameInfo, type Genre } from './GameArt';
import { useLanguage } from './Language';
import GameFrame from './GameFrame';

interface Props {
  sessionId: string;
  buildSerial: number;
  gameUrl: string | null;
  genre?: Genre;
  onError: (err: GameError) => void;
  isBuilding: boolean;
  githubRepoUrl?: string | null;
  onPushToGitHub?: () => void;
  isPushing?: boolean;
  hasGithubToken: boolean;
  onLatest: () => void;
  onForge: () => void;
}

type Latest = { buildId: string; engine: string; offline: boolean };

export default function GamePreview({ sessionId, buildSerial, gameUrl, genre, onError, isBuilding,
  githubRepoUrl, onPushToGitHub, isPushing, hasGithubToken, onLatest, onForge }: Props) {
  const t = useLanguage();
  const [latest, setLatest] = useState<Latest | null>();
  const pinned = gameUrl && new URL(gameUrl, window.location.origin).searchParams.get('build');
  const id = pinned || latest?.buildId;
  const url = id ? '/api/preview/' + sessionId + '?build=' + id : gameUrl;
  const current = !!id && latest?.buildId === id;
  const base = '/api/builds/' + sessionId + '/' + id + '/download?format=';
  const button = 'flex items-center gap-1.5 rounded-lg border border-white/15 hover:bg-white/10 px-3 py-2 text-sm';
  useEffect(() => {
    if (!gameUrl) return;
    const controller = new AbortController();
    setLatest(undefined);
    fetch('/api/builds/' + sessionId, { cache: 'no-store', signal: controller.signal })
      .then(async res => {
        if (!res.ok) throw new Error();
        const data = await res.json();
        if (!controller.signal.aborted) setLatest(data.latest ?? null);
      })
      .catch(() => { if (!controller.signal.aborted) setLatest(null); });
    return () => controller.abort();
  }, [sessionId, gameUrl, buildSerial]);

  if (!url) return <div className="flex flex-col items-center justify-center gap-4 flex-1 text-center p-6">
    <Gamepad2 className="text-rose-300" size={42}/>
    <h2 className="text-xl font-semibold">{t('Your game will appear here', '在这里试玩你的游戏')}</h2>
    <p className="text-sm text-slate-300">{isBuilding ? t('Your game is being built.', '游戏正在构建中。') :
      t('Load a design and verify your first build in Forge.', '前往工作台载入设计并验证第一版游戏。')}</p>
    <button className={button} onClick={onForge}>{t('Open Forge', '前往工作台')} →</button>
  </div>;
  const three = current && latest?.engine === 'threejs';
  return <section className="flex flex-col flex-1 min-h-0">
    <div className="flex flex-wrap gap-2 justify-between items-center border-b border-white/10 bg-[#1b1b25] px-3 py-2">
      <span className="text-sm text-slate-300 font-mono">{id?.slice(0, 8) || t('Preview', '预览')}
        {isBuilding && <Loader2 className="inline ml-2 animate-spin" size={14}/>}
      </span>
      <div className="flex flex-wrap items-center gap-2 text-emerald-200">
        {pinned && latest && !current && <button onClick={onLatest} className={button}>
          {t('Play latest', '试玩最新版')} · {latest.buildId.slice(0, 8)}
        </button>}
        {id && <>
          <a href={base + 'html'} download className={button} aria-label={t('Download game HTML', '下载游戏 HTML')}>
            <Download size={14}/> HTML
          </a>
          <a href={base + 'zip'} download className={button} aria-label={t('Download game ZIP', '下载游戏 ZIP')}>
            <Package size={14}/> ZIP
          </a>
        </>}
        {githubRepoUrl ? <a href={githubRepoUrl} rel="noopener noreferrer" target="_blank" className={button}>
          <Globe size={14}/> GitHub
        </a> : current && hasGithubToken && <button className={button} onClick={onPushToGitHub}
          disabled={isBuilding || isPushing}><Upload size={14}/>{t('Publish', '发布')}</button>}
      </div>
    </div>
    {(pinned || latest !== undefined) ? <GameFrame key={buildSerial} url={url} title="Game Preview" onError={onError}
      hint={three ? t('Use the on-screen arrows, arrow keys or WASD to move', '触屏箭头、方向键或 WASD 移动') : genre && gameInfo(genre, t).hint}/>
      : <div className="grid flex-1 place-items-center"><Loader2 className="animate-spin"/></div>}
  </section>;
}
