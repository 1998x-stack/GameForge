'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { ArrowRight, Box, Download, Gamepad2, Play, Search, X } from 'lucide-react';
import { CONFIG } from '@/lib/config';
import { LanguageSwitch, useLanguage, type Translate } from './Language';
import { GameArt, gameInfo, type Genre } from './GameArt';
import GameFrame from './GameFrame';
import { ArcadeScores, useArcadeScores } from './ArcadeScores';
import styles from './Projects.module.css';

interface Project {
  sessionId: string;
  title: string;
  updatedAt: string;
  surface: 'preview' | 'design' | 'scene3d' | 'forge';
  workflowPhase?: string;
  sourceChanged?: boolean;
  hasBuild: boolean;
  buildFailed: boolean;
  buildId?: string;
  engine?: 'threejs' | '2d';
  acceptedBuildId?: string;
  genre?: Genre;
}

const filters = ['All', 'Drafts', 'Built', 'Needs attention'];
const filtersZh = ['全部', '草稿', '已构建', '待处理'];
type Player = { title: string; url: string; genre?: Genre; starter?: Genre; build?: string; three?: boolean; demo?: boolean };
function category(project: Project) {
  if (project.sourceChanged || project.workflowPhase === 'awaiting-approval' || project.workflowPhase === 'needs-human') {
    return 'Needs attention';
  }
  return project.buildFailed ? 'Needs attention' : project.hasBuild ? 'Built' : 'Drafts';
}

function status(project: Project, t: Translate) {
  const phase = project.workflowPhase;
  if (project.sourceChanged) return t('Changes to verify', '有修改待验证');
  if (phase === 'awaiting-approval') return t('Ready for review', '待验收');
  if (phase === 'needs-human') return t('Needs your input', '需要处理');
  if (phase && !['accepted', 'cancelled'].includes(phase)) return t('In progress', '处理中');
  if (project.buildFailed) return t('Latest build failed', '上次构建失败');
  if (project.buildId && project.buildId === project.acceptedBuildId) return t('Accepted', '已验收');
  return project.hasBuild ? t('Built', '已构建') : t('Draft', '草稿');
}

function editorUrl({ sessionId, surface }: Pick<Project, 'sessionId' | 'surface'>) {
  return '/?' + new URLSearchParams({ session: sessionId, view: surface });
}

function LastEdit({ date }: { date: string }) {
  const t = useLanguage();
  const minutes = Math.floor((Date.now() - Date.parse(date)) / 60000);
  const label = minutes < 1 ? t('Just now', '刚刚') : minutes < 60 ? minutes + t(' min ago', ' 分钟前')
    : minutes < 1440 ? Math.floor(minutes / 60) + t(' hr ago', ' 小时前')
    : new Date(date).toLocaleDateString();
  return <time dateTime={date} title={new Date(date).toLocaleString()}>{label}</time>;
}

// Decorative local covers never execute generated game code in the project list.
function drawCover(canvas: HTMLCanvasElement, seed: number) {
  const i = seed % 4;
  const c = canvas.getContext('2d');
  if (!c) return;
  const [top, bottom, sun, far, near, ink] = [
    ['#241959', '#ff8279', '#ffdfa4', '#804679', '#462860', '#1b173a'],
    ['#056791', '#8de5d2', '#ffedc4', '#379da2', '#16637b', '#103950'],
    ['#b93960', '#ffc772', '#fff0ad', '#db6951', '#9b3950', '#481e40'],
    ['#344470', '#e9a8a4', '#ffe8bf', '#736584', '#354868', '#142338']
  ][i];
  seed += 72;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const rect = (x: number, y: number, w: number, h: number, color: string | CanvasGradient) => {
    c.fillStyle = color;
    c.fillRect(Math.floor(x), Math.floor(y), w, h);
  };
  const sky = c.createLinearGradient(0, 0, 0, 90);
  sky.addColorStop(0, top); sky.addColorStop(1, bottom); rect(0, 0, 240, 120, sky);
  for (let j = 0; j < 80; j++) rect(rand() * 240, rand() * 60, 1, 1, sun);
  for (let y = -22; y <= 22; y++) {
    const r = Math.round(Math.sqrt(484 - y * y));
    if (y < 9 || y % 4) rect(166 - r, 43 + y, 2 * r, 1, sun);
  }
  for (let j = 0; j < 12; j++) rect(rand() * 240, 40 + rand() * 21, 8 + Math.floor(rand() * 33), 1, bottom);
  for (const [k, col] of [far, near].entries()) {
    for (let x = 0; x < 240; x++) {
      const h = 68 + k * 17 + Math.sin(x * .052 + i) * 9 + Math.sin(x * .13) * 4 + rand() * 3;
      rect(x, h, 1, 72, col);
      if (i === 0 && x % 10 === 0) {
        const y = Math.floor(h - rand() * 28);
        rect(x, y, 9, 55, col); rect(x + 3, y - 4, 1, 5, col);
        for (let a = 1; a < 8; a += 3) for (let b = 3; b < 29; b += 4) if (rand() < .25) rect(x + a, y + b, 2, 1, bottom);
      }
      if (i === 3 && x % 6 === 0) for (let t = 0; t < 14; t++) rect(x - (t >> 2), h - 13 + t, 1 + 2 * (t >> 2), 1, col);
    }
  }
  if (i === 1) {
    rect(0, 76, 240, 44, ink);
    for (let j = 0; j < 220; j++) rect(rand() * 240, 78 + rand() * 42, Math.ceil(rand() * 12), 1, j % 4 ? near : bottom);
    rect(90, 71, 34, 5, ink); rect(105, 45, 1, 28, ink);
    for (let j = 0; j < 21; j++) rect(104 - j * .6, 48 + j, Math.ceil(j * .6), 1, sun);
  } else if (i === 2) {
    for (let y = 0; y < 46; y++) {
      const x = 122 + Math.sin(y * .104) * 20;
      rect(x - y * 2, 74 + y, 4 + y * 4, 1, ink);
      if (y % 10 < 5) rect(x, 74 + y, 2, 1, sun);
    }
  } else {
    for (let x = 0; x < 240; x += 10) { rect(x, 88, 2, 16, ink); rect(x, 88, 10, 1, ink); }
    rect(0, 100, 240, 20, ink); rect(0, 99, 240, 1, sun);
    for (let j = 0; j < 26; j++) rect(rand() * 240, 104 + rand() * 16, 6, 1, near);
    rect(85, 81, 8, 18, ink); rect(83, 78, 12, 9, ink); rect(91, 81, 4, 2, sun);
    rect(82, 86, 12, 3, '#ff495b'); rect(70, 84, 14, 3, '#ff495b'); rect(65, 82, 8, 2, '#ff495b');
    rect(88, 96, 2, 3, near);
  }
}

function Cover({ id }: { id: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (canvas.current) drawCover(canvas.current, parseInt(id.slice(0, 7), 16));
  }, [id]);
  return <canvas ref={canvas} width={240} height={120} aria-hidden="true" />;
}

export default function Projects() {
  const t = useLanguage();
  const arcade = useArcadeScores();
  const [player, setPlayer] = useState<Player>();
  const [starter, setStarter] = useState<Genre>();
  const [level, setLevel] = useState<'starter' | 'crystal'>();
  const playDialog = useRef<HTMLDialogElement>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState('All');
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [creationError, setCreationError] = useState(false);
  const crystal = t('Crystal Relay', '晶体接力');
  const demoUrl = '/api/scene3d/demo?lang=' + t('en', 'zh');
  const openedDemo = useRef(false);
  useEffect(() => {
    if (openedDemo.current || new URLSearchParams(window.location.search).get('play') !== 'crystal') return;
    openedDemo.current = true;
    setPlayer({ title: crystal, url: demoUrl, demo: true, three: true });
    if (playDialog.current?.isConnected && !playDialog.current.open) playDialog.current.showModal();
  }, [crystal, demoUrl]);

  useEffect(() => {
    const controller = new AbortController();
    setState('loading');
    fetch('/api/projects', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const { projects } = await response.json() as { projects: Project[] };
        if (controller.signal.aborted) return;
        setProjects(projects.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
        setState('ready');
      })
      .catch(() => { if (!controller.signal.aborted) setState('error'); });
    function refresh(event: PageTransitionEvent) {
      if (!event.persisted) return;
      dialog.current?.close();
      playDialog.current?.close();
      setCreating(false);
      setName('');
      setAttempt(value => value + 1);
    }
    window.addEventListener('pageshow', refresh);
    return () => {
      controller.abort();
      window.removeEventListener('pageshow', refresh);
    };
  }, [attempt]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (creating || !name.trim()) return;
    setCreating(true);
    setCreationError(false);
    try {
      const response = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: name.trim(), template: starter, level,
          levelLanguage: level ? t('en', 'zh') : undefined }),
      });
      if (!response.ok) throw new Error();
      const { sessionId } = await response.json();
      if (!sessionId) throw new Error();
      window.location.assign(editorUrl({ sessionId, surface: level ? 'scene3d' : 'forge' }));
    } catch {
      setCreationError(true);
      setCreating(false);
    }
  }

  const latest = projects[0];
  const matches = projects.filter(project =>
    (filter === 'All' || category(project) === filter) &&
    project.title.toLowerCase().includes(query.trim().toLowerCase())
  );
  function start(template?: Genre, fromDemo = false) {
    playDialog.current?.close();
    setStarter(template);
    setLevel(fromDemo ? 'crystal' : undefined);
    setName(fromDemo ? crystal : template ? gameInfo(template, t).title : '');
    setCreationError(false);
    if (dialog.current?.isConnected && !dialog.current.open) dialog.current.showModal();
    const input = dialog.current?.querySelector('input');
    input?.focus();
    input?.select();
  }
  function play(game: Player) {
    setPlayer(game);
    if (playDialog.current?.isConnected && !playDialog.current.open) playDialog.current.showModal();
  }
  function actions(project: Project) {
    const three = project.engine === 'threejs';
    const id = three ? project.buildId : project.acceptedBuildId || project.buildId;
    if (!id) return null;
    const label = three ? t('Play 3D', '试玩 3D') :
      project.acceptedBuildId ? t('Play accepted', '玩已验收版') : t('Play latest', '玩最新版');
    return <>
      <button className={styles.play} onClick={() => play({
        genre: project.genre, title: project.title, build: id, three,
        url: '/api/preview/' + project.sessionId + '?build=' + id,
      })}><Play size={14} fill="currentColor"/>{label}</button>
      {three && project.acceptedBuildId && <button onClick={() => play({
        title: project.title, genre: project.genre, build: project.acceptedBuildId,
        url: '/api/preview/' + project.sessionId + '?build=' + project.acceptedBuildId,
      })}>{t('Play accepted 2D', '已验收 2D')}</button>}
      <a download href={'/api/builds/' + project.sessionId + '/' + id + '/download?format=html'}
        aria-label={t('Download HTML', '下载 HTML') + ' · ' + project.title + ' · ' + id}
        title={t('Download HTML', '下载 HTML') + ' · ' + id.slice(0, 8)}><Download size={16}/></a>
    </>;
  }
  const newGame = <button className={styles.primary} onClick={() => start()}>{t('＋ New game', '＋ 新建游戏')}</button>;
  const surface = { preview: t('Game preview', '游戏预览'), design: t('Design board', '设计画布'),
    scene3d: t('3D scene', '3D 场景'), forge: t('Forge', '工作台') };

  return <div className={styles.page}>
    <header className={styles.header}>
      <strong>GameForge</strong>
      <a href="#arcade"><Gamepad2 size={18}/>{t('Quick play', '试玩大厅')}</a>
      <LanguageSwitch/>
    </header>
    <main>
      <div className={styles.row}>
        <h1>{t('Projects', '我的项目')}</h1>
        {(latest || state !== 'ready') && newGame}
      </div>
      <p>{t('Available in this browser', '在当前浏览器中可用')}{!!projects.length && ' · ' + projects.length}</p>
      {state === 'loading' && <p role="status">{t('Loading projects…', '加载中…')}</p>}
      {state === 'error' && <nav>
        <p role="alert">{t('Couldn’t load your projects.', '无法加载项目。')}</p>
        <button onClick={() => setAttempt(n => n + 1)}>{t('Retry', '重试')}</button>
      </nav>}
      {state === 'ready' && <section className={styles.hero}>
        <Cover id={latest?.sessionId ?? '0'} />
        {latest ? <div>
          <small>{t('Continue editing', '继续创作')} &nbsp; / &nbsp; <LastEdit date={latest.updatedAt} /></small>
          <h2>{latest.title}</h2>
          <p>{surface[latest.surface]} · {status(latest, t)}</p>
          {latest.buildFailed && latest.buildId && <p>{t('Your previous build is still available.', '上一版仍可游玩。')}</p>}
          <nav>
            <a className={styles.primary} href={editorUrl(latest)}>
              {latest.surface === 'forge' ? t('Open Forge', '进入工作台') : t('Open project', '打开项目')}<ArrowRight size={16}/>
            </a>
            {actions(latest)}
          </nav>
        </div> : <div>
          <small>{t('New project', '新项目')}</small>
          <h2>{t('Start your first game', '创作你的第一款游戏')}</h2>
          <p>{t('Pick a starter, edit the code and test your game locally. No API key required.',
            '选个模板，修改玩法，在本地测试并导出游戏。无需 API 密钥。')}</p>
          <nav>{newGame}<a href="#arcade">{t('Try a game', '先玩一局')} ↓</a></nav>
        </div>}
      </section>}
      <section id="arcade" className={styles.arcade} aria-labelledby="arcade-label">
        <div className={styles.row}>
          <h2 id="arcade-label">{t('Quick play', '试玩大厅')}</h2>
          <ArcadeScores {...arcade}/>
        </div>
        <div className={styles.games}>
          {CONFIG.forge.templates.map(genre => {
            const info = gameInfo(genre, t);
            return <button key={genre} aria-label={t('Play ', '试玩') + info.title}
              onClick={() => play({ title: info.title, genre, starter: genre, url: '/api/starters/' + genre })}>
              <GameArt genre={genre}/>
              <span><b>{info.title}</b><small>{arcade.scores[genre]
                ? t('Best ', '最佳 ') + arcade.scores[genre]?.toLocaleString() : info.kind}</small>
                <i style={{ backgroundColor: info.color }}><Play size={16} fill="currentColor" /></i>
              </span>
            </button>;
          })}
        </div>
        <button type="button" className={styles.demo} aria-label={t('Play Crystal Relay 3D', '试玩晶体接力 3D')}
          onClick={() => play({ title: crystal, url: demoUrl, demo: true, three: true })}>
          <svg aria-hidden="true" viewBox="0 0 160 74">
            <path fill="#262c54" d="M0 0h160v74H0z"/>
            <path fill="none" stroke="#384370" d="m-24 9 130 65m-80-74 148 74M83 0l80 40M-10 55 100 0m-79 74 148-74M80 74l80-40"/>
            <path fill="#5b6dad" d="m40 47 40-20 40 20v9L80 76 40 56Z"/>
            <path fill="#96aafa" d="M40 47 80 27l40 20-40 20z"/>
            <path fill="#3c477d" d="m47 47 33-16 33 16-33 16z"/>
            <path fill="#ec8e53" d="M63 24 80 5l17 19-17 27z"/>
            <path fill="#ffdd84" d="m63 24 17-19v46z"/>
            <path fill="#fff3b9" d="m63 24 17-19 17 19-17 7z"/>
            <path fill="#ffe08c" d="m28 20 2 6 6 2-6 2-2 6-2-6-6-2 6-2zm98-7 2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/>
          </svg>
          <span><b>{crystal}</b><small>3D · {t('Collect the crystals and reach the portal', '集齐晶体，抵达传送门')}</small></span>
          <i><Play size={16} fill="currentColor"/></i>
        </button>
      </section>
      {state === 'ready' && latest && <>
        <h2 className={styles.subtitle}>{t('All projects', '全部项目')}</h2>
        <div className={styles.tools}>
          <div className={styles.filters}>
            {filters.map((group, i) => <button key={group} aria-pressed={filter === group}
              onClick={() => setFilter(group)}>{t(group, filtersZh[i])}</button>)}
          </div>
          <label className={styles.search}><Search size={16}/>
            <input type="search" aria-label={t('Search projects', '搜索项目')} placeholder={t('Search projects', '搜索项目')}
              value={query} onChange={event => setQuery(event.target.value)} />
          </label>
        </div>
        <div className={styles.cards} aria-live="polite">
          {matches.map(project => <article key={project.sessionId}>
            <a href={editorUrl(project)}>
              <Cover id={project.sessionId} />
              <div>
                <span aria-hidden="true">↗</span>
                <h3>{project.title}</h3>
                <p>{status(project, t)} · <LastEdit date={project.updatedAt}/></p>
              </div>
            </a>
            {(project.buildId || project.acceptedBuildId) && <nav>{actions(project)}</nav>}
          </article>)}
          {!matches.length && <p>{t('No matches. Try another name or filter.', '没有找到项目，请尝试其他名称或筛选条件。')}</p>}
        </div>
      </>}
      <footer><p>{t('Project access depends on this browser’s cookies. New 3D ZIPs include an editable level.',
        '项目保存在本机，访问权限与当前浏览器的 Cookie 绑定。新构建的 3D 压缩包包含可编辑的关卡。')}</p></footer>
    </main>
    <dialog ref={dialog} aria-labelledby="new-project" onCancel={event => { if (creating) event.preventDefault(); }}>
      <small>{starter ? gameInfo(starter, t).title : t('New game', '新建游戏')}</small>
      <h2 id="new-project">{t('Start a draft', '新建草稿')}</h2>
      <p>{starter ? t('Your copy includes the code, design and tests.', '草稿将包含游戏源码、设计和验收测试。')
        : t('Choose a starting point. You can switch tools later.', '选择创作起点，进入后仍可切换工具。')}</p>
      <form onSubmit={create}>
        {!starter && <fieldset className={styles.kind} disabled={creating}>
          <legend className="sr-only">{t('Starting point', '创作起点')}</legend>
          <button type="button" aria-pressed={!level} onClick={() => setLevel(undefined)}>
            <Gamepad2 size={19}/>{t('2D Forge', '2D 工作台')}</button>
          <button type="button" aria-pressed={!!level} onClick={() => setLevel(level || 'crystal')}>
            <Box size={19}/>{t('3D scene', '3D 场景')}</button>
          {level && <label>{t('Starting level', '初始关卡')}
            <select value={level} onChange={e => setLevel(e.target.value === 'crystal' ? 'crystal' : 'starter')}>
              <option value="crystal">{t('Crystal Relay · Collect and escape', '晶体接力 · 收集闯关')}</option>
              <option value="starter">{t('First Adventure · Reach the goal', '初次冒险 · 抵达终点')}</option>
            </select>
          </label>}
        </fieldset>}
        <label>{t('Project name', '项目名称')}
          <input required maxLength={100} autoComplete="off" disabled={creating}
            value={name} onChange={event => setName(event.target.value)} />
        </label>
        {creationError && <p role="alert">{t('Couldn’t create the draft. Try again.', '创建失败，请重试。')}</p>}
        <nav>
          <button className={styles.primary} disabled={creating || !name.trim()}>
            {creating ? t('Creating…', '创建中…') : t('Create draft', '创建草稿')}
          </button>
          <button type="button" disabled={creating} onClick={() => dialog.current?.close()}>{t('Cancel', '取消')}</button>
        </nav>
      </form>
    </dialog>
    <dialog ref={playDialog} className={styles.player} aria-labelledby="play-title" onClose={() => {
      setPlayer(undefined);
      const url = new URL(window.location.href);
      if (url.searchParams.get('play') === 'crystal') {
        url.searchParams.delete('play');
        window.history.replaceState(window.history.state, '', url.href);
      }
    }}>
      {player && <>
        <div className={styles.playHeader}>
          <h3 id="play-title">{player.title}</h3>
          {player.build && <small>{player.build.slice(0, 8)}</small>}
          {(player.starter || player.demo) && <button className={styles.primary} onClick={() => start(player.starter, player.demo)}>
            {t('Use this template', '用此模板创作')}<ArrowRight size={15}/>
          </button>}
          <button aria-label={t('Close game', '关闭游戏')} onClick={() => playDialog.current?.close()}><X size={18}/></button>
        </div>
        <GameFrame url={player.url} title={t('Quick play', '试玩') + ' · ' + player.title}
          onEscape={() => playDialog.current?.close()}
          arcade={player.starter && { genre: player.starter, best: arcade.scores[player.starter] ?? 0, record: arcade.record }}
          hint={player.three ? t('Use the on-screen arrows, arrow keys or WASD to move', '触屏箭头、方向键或 WASD 移动')
            : player.genre && gameInfo(player.genre, t).hint} />
      </>}
    </dialog>
  </div>;
}
