'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import styles from './Projects.module.css';

interface Project {
  sessionId: string;
  title: string;
  updatedAt: string;
  surface: 'preview' | 'design' | 'scene3d' | 'forge';
  workflowPhase?: string;
  hasBuild: boolean;
  buildFailed: boolean;
  buildId?: string;
}

const surfaces = { preview: 'Game preview', design: 'Design board', scene3d: '3D scene', forge: 'Forge' };
const filters = ['All', 'Drafts', 'Built', 'Needs attention'];

function category(project: Project) {
  if (project.workflowPhase === 'awaiting-approval' || project.workflowPhase === 'needs-human') {
    return 'Needs attention';
  }
  return project.buildFailed ? 'Needs attention' : project.hasBuild ? 'Built' : 'Drafts';
}

function workflowLabel(phase: string) {
  if (phase === 'awaiting-approval') return 'Ready for review';
  if (phase === 'needs-human') return 'Needs your input';
  return phase.charAt(0).toUpperCase() + phase.slice(1).replace(/-/g, ' ');
}

function editorUrl({ sessionId, surface }: Pick<Project, 'sessionId' | 'surface'>) {
  return '/?' + new URLSearchParams({ session: sessionId, view: surface });
}

function LastEdit({ date }: { date: string }) {
  const minutes = Math.floor((Date.now() - Date.parse(date)) / 60000);
  const label = minutes < 1 ? 'Just now' : minutes < 60 ? minutes + ' min ago'
    : minutes < 1440 ? Math.floor(minutes / 60) + ' hr ago'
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

function Download({ project }: { project: Project }) {
  if (!project.buildId) return null;
  return (
    <a className={styles.download} download
      href={`/api/builds/${project.sessionId}/${project.buildId}/download?format=html`}
      aria-label={`Download ${project.title} build ${project.buildId} as HTML`}>
      ↓ Build {project.buildId.slice(0, 8)}
    </a>
  );
}

export default function Projects() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState('All');
  const [query, setQuery] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [creationError, setCreationError] = useState(false);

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
        body: JSON.stringify({ title: name.trim() }),
      });
      if (!response.ok) throw new Error();
      const { sessionId } = await response.json();
      if (!sessionId) throw new Error();
      window.location.assign(editorUrl({ sessionId, surface: 'forge' }));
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
  const newGame = (
    <button className={styles.primary} onClick={() => {
      setCreationError(false);
      dialog.current?.showModal();
    }}>＋ New game</button>
  );

  return (
    <div className={styles.page}>
      <header>GameForge</header>
      <main>
        <div className={styles.row}>
          <h1>Projects</h1>
          {(latest || state !== 'ready') && newGame}
        </div>
        <p>Available in this browser</p>
        {state === 'loading' && <p role="status">Loading projects…</p>}
        {state === 'error' && (
          <nav>
            <p role="alert">Couldn’t load your projects.</p>
            <button onClick={() => setAttempt(value => value + 1)}>Retry</button>
          </nav>
        )}
        {state === 'ready' && (
          <section>
            <Cover id={latest?.sessionId ?? '0'} />
            {latest ? (
              <div>
                <small>Continue editing &nbsp; / &nbsp; <LastEdit date={latest.updatedAt} /></small>
                <h2>{latest.title}</h2>
                <p>{surfaces[latest.surface]} · {latest.buildFailed ? 'Latest build failed'
                  : latest.hasBuild ? 'Built' : 'Draft'}</p>
                {latest.workflowPhase && <p>{workflowLabel(latest.workflowPhase)}</p>}
                {latest.buildFailed && latest.buildId && <p>Your previous build is still available.</p>}
                <nav>
                  <a className={styles.primary} href={editorUrl(latest)}>{latest.surface === 'forge' ? 'Open Forge' : 'Resume draft'} →</a>
                  <Download project={latest} />
                </nav>
              </div>
            ) : (
              <div>
                <small>New project</small>
                <h2>Start your first game</h2>
                <p>Describe a game idea or sketch a scene on the design board.</p>
                <nav>{newGame}</nav>
              </div>
            )}
          </section>
        )}
        {state === 'ready' && latest && (
          <>
            <div className={styles.tools}>
              <div className={styles.filters}>
                {filters.map(group => (
                  <button key={group} aria-pressed={filter === group}
                    onClick={() => setFilter(group)}>{group}</button>
                ))}
              </div>
              <input type="search" aria-label="Search projects" placeholder="Search projects"
                value={query} onChange={event => setQuery(event.target.value)} />
            </div>
            <div className={styles.cards} aria-live="polite">
              {matches.map(project => (
                <article key={project.sessionId}>
                  <a href={editorUrl(project)}>
                    <Cover id={project.sessionId} />
                    <div>
                      <span aria-hidden="true">↗</span>
                      <h3>{project.title}</h3>
                      {project.workflowPhase && <p>{workflowLabel(project.workflowPhase)}</p>}
                      <p>{category(project) === 'Drafts' ? 'Draft' : category(project)} · <LastEdit date={project.updatedAt} /></p>
                    </div>
                  </a>
                  <Download project={project} />
                </article>
              ))}
              {!matches.length && <p>No matches. Try another name or filter.</p>}
            </div>
          </>
        )}
        <footer><p>Access depends on this browser’s cookies. A game download saves the playable build only.</p></footer>
      </main>
      <dialog ref={dialog} aria-labelledby="new-project" onCancel={event => {
        if (creating) event.preventDefault();
      }}>
        <small>New game</small>
        <h2 id="new-project">Start a draft</h2>
        <p>Your other projects stay here.</p>
        <form onSubmit={create}>
          <label>Project name
            <input required maxLength={100} autoComplete="off" disabled={creating}
              value={name} onChange={event => setName(event.target.value)} />
          </label>
          {creationError && <p role="alert">Couldn’t create the draft. Try again.</p>}
          <nav>
            <button className={styles.primary} disabled={creating || !name.trim()}>
              {creating ? 'Creating…' : 'Create draft'}
            </button>
            <button type="button" disabled={creating} onClick={() => dialog.current?.close()}>Back to projects</button>
          </nav>
        </form>
      </dialog>
    </div>
  );
}
