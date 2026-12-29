'use client';

import { useEffect, useRef, useState } from 'react';
import { Trophy, X } from 'lucide-react';
import { CONFIG } from '@/lib/config';
import { gameInfo, type Genre } from './GameArt';
import { useLanguage } from './Language';
import styles from './Projects.module.css';

type Scores = Partial<Record<Genre, number>>;
const key = (genre: Genre) => 'gameforge.best.' + genre;
const games = CONFIG.forge.templates;

function readScore(genre: Genre) {
  const score = Number(localStorage.getItem(key(genre)));
  return Number.isSafeInteger(score) && score > 0 ? score : 0;
}
function readAll() {
  const scores: Scores = {};
  for (const genre of games) scores[genre] = readScore(genre);
  return scores;
}

/** Four local integers only. No project IDs, account, game code or session data. */
export function useArcadeScores() {
  const [scores, setScores] = useState<Scores>({});
  const [temporary, setTemporary] = useState(false);
  const accessedStorage = useRef(false);
  useEffect(() => {
    function load(event?: StorageEvent) {
      if (event?.key && !games.some(g => event.key === key(g))) return;
      try {
        setScores(readAll());
        accessedStorage.current = true;
      } catch { setTemporary(true); }
    }
    load();
    window.addEventListener('storage', load);
    return () => window.removeEventListener('storage', load);
  }, []);

  function record(genre: Genre, score: number) {
    if (!Number.isSafeInteger(score) || score <= (scores[genre] ?? 0)) return;
    let best = score;
    try {
      best = Math.max(readScore(genre), score);
      localStorage.setItem(key(genre), String(best));
      accessedStorage.current = true;
    } catch { setTemporary(true); }
    setScores(old => ({ ...old, [genre]: Math.max(old[genre] ?? 0, best) }));
  }
  function clear() {
    try {
      for (const game of games) localStorage.removeItem(key(game));
      setScores({});
      return true;
    } catch {
      if (temporary && !accessedStorage.current) {
        setScores({});
        return true;
      }
      return false;
    }
  }
  return { scores, record, clear, temporary };
}

export function ArcadeScores({ scores, clear, temporary }: ReturnType<typeof useArcadeScores>) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [clearFailed, setClearFailed] = useState(false);
  const t = useLanguage();
  const title = t('Personal bests', '本机成绩');
  const any = games.some(game => scores[game]);
  return <>
    <button className={styles.records} onClick={() => { setClearFailed(false); dialog.current?.showModal(); }}>
      <Trophy size={15}/>{title}
    </button>
    <dialog ref={dialog} aria-labelledby="arcade-scores-title" className={styles.scores}>
      <div className={styles.row}>
        <h2 id="arcade-scores-title">{title}</h2>
        <button aria-label={t('Close', '关闭')} onClick={() => dialog.current?.close()}><X size={18}/></button>
      </div>
      {!any && <h3>{t('No scores yet', '还没有成绩')}</h3>}
      <p>{temporary ? t('Storage unavailable. Scores last until you leave this page.', '浏览器存储不可用，成绩仅保留到离开本页。')
        : t('Only your best score per starter is saved in this browser.', '只在当前浏览器记录每款内置游戏的最高分。')}</p>
      <dl>
        {games.map(genre => {
          const info = gameInfo(genre, t);
          return <div key={genre}><dt><i style={{ background: info.color }}/>{info.title}</dt>
            <dd>{scores[genre] ? scores[genre]?.toLocaleString() : '—'}</dd></div>;
        })}
      </dl>
      {any && <button onClick={() => {
        if (window.confirm(t('Clear all four personal bests on this browser?', '确定清除本浏览器的四款游戏成绩？'))) {
          setClearFailed(!clear());
        }
      }}>{t('Clear scores', '清除成绩')}</button>}
      {clearFailed && <p role="alert">{t('Unable to clear browser storage.', '无法清除浏览器存储。')}</p>}
    </dialog>
  </>;
}
