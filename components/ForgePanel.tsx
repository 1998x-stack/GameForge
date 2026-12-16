'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, FlaskConical, Play, RefreshCw } from 'lucide-react';
import { CONFIG } from '@/lib/config';
import type { LoopState, RunSummary } from '@/lib/agent-loop/state';
import type { GameAcceptance } from '@/lib/game-design/gdd';
import type { GameCoverage } from '@/lib/game-design/compiler';
import type { QualityReport } from '@/lib/runtime/quality-evaluator';
import type { AppSettings } from './SettingsModal';

interface Snapshot {
  state: (LoopState & {durable?:boolean; revision?:number}) | null;
  running: boolean;
  hasSource: boolean;
  design: { title: string; acceptance: GameAcceptance[]; coverage: GameCoverage } | null;
  report: QualityReport | null;
  history: RunSummary[];
}

interface Props {
  sessionId: string;
  title: string;
  settings: AppSettings;
  active: boolean;
  chatBusy: boolean;
  onSettings: () => void;
  onRunning: (running: boolean) => void;
  onBuild: () => void;
}

const box = 'border border-white/10 rounded-xl p-4 bg-white/[.035] space-y-3';
const button = 'inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-sm font-medium border border-white/20 hover:border-white/60 disabled:opacity-40 disabled:cursor-not-allowed';
const primary = button + ' bg-emerald-300 text-slate-950 hover:bg-emerald-200';
const label = 'text-xs tracking-widest font-semibold uppercase text-emerald-200';
const terminal = ['accepted', 'cancelled', 'needs-human'];

export default function ForgePanel({ sessionId, title, settings, active, chatBusy, onSettings, onRunning, onBuild }: Props) {
  const url = '/api/forge/' + sessionId;
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [goal, setGoal] = useState('');
  const [template, setTemplate] = useState<string>(CONFIG.forge.templates[0]);
  const [reviewed, setReviewed] = useState('');
  const latest = useRef(0);
  const build = useRef<string>();
  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const response = await fetch(url, { cache: 'no-store' });
      const value = await response.json();
      if (request !== latest.current) return;
      if (!response.ok) throw new Error(value.error);
      setData(value);
      onRunning(value.running);
      const visibleBuild = value.state?.durable && !['awaiting-approval','accepted'].includes(value.state.phase) ? undefined : value.state?.buildId;
      if (visibleBuild && visibleBuild !== build.current) {
        build.current = visibleBuild;
        onBuild();
      }
    } catch (err) {
      if (request === latest.current) setError(err instanceof Error ? err.message : 'Refresh failed');
    }
  }, [url, onBuild, onRunning]);

  useEffect(() => {
    if (!chatBusy) void refresh();
    if (!data?.running) return;
    const timer = window.setInterval(refresh, CONFIG.forge.pollMs);
    return () => window.clearInterval(timer);
  }, [active, chatBusy, data?.running, refresh]);

  if (!active) return null;
  const state = data?.state;
  const report = data?.report;
  const design = data?.design;
  const busy = pending || chatBusy;
  const canStart = !state || terminal.includes(state.phase);
  const waiting = state?.phase === 'awaiting-approval';
  const command = async (action: string) => {
    if (pending) return;
    const paid = action === 'develop' || (action === 'resume' && !state?.verifyOnly);
    if (paid && !settings.apiKey) return onSettings();
    if (action === 'cancel' && !window.confirm(state?.durable ? 'Cancel verification? Editable source and accepted builds remain unchanged.' : 'Restore scripts/game.js from before this run? Saved builds remain available.')) return;
    setPending(true);
    setError('');
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action, runId: state?.id ?? null, template, goal,
          commandId: crypto.randomUUID(), expectedDurableRunId:state?.durable?state.id:null,
          expectedRevision:state?.revision??null, candidateBuildId:state?.buildId, reportId:state?.reportId,
          reviewed: !!state && reviewed === state.id,
          ...(paid ? { apiKey: settings.apiKey, model: settings.model, baseUrl: settings.baseUrl } : {}),
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setReviewed('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      await refresh();
      setPending(false);
    }
  };

  return <div className="flex-1 min-h-0 overflow-y-auto bg-[#101016] text-sm text-slate-200">
    <div className="mx-auto max-w-3xl space-y-5 p-5 sm:p-8 break-words">
      <header className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className={label}>GameForge / 2D workflow</div>
          <h2 className="text-2xl font-semibold mt-1">{title || 'Game development'}</h2>
        </div>
        <button aria-label="Refresh workflow" className={button} onClick={() => { setError(''); void refresh(); }}>
          <RefreshCw size={16} className={data?.running ? 'animate-spin' : ''} />
        </button>
      </header>
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      {data && !design && <section className={box}>
        <h3 className="text-lg font-medium">Choose a starting design</h3>
        <p className="text-slate-300">Load a design and its acceptance tests. Empty projects also get starter code. Existing scripts stay intact.</p>
        <div className="flex flex-wrap gap-2">
          <select aria-label="Starting design" value={template} onChange={e => setTemplate(e.target.value)}
            className="bg-slate-900 rounded-lg border border-white/20 px-3 capitalize">
            {CONFIG.forge.templates.map(t => <option key={t}>{t}</option>)}
          </select>
          <button className={primary} disabled={busy || data.running} onClick={() => command('prepare')}>Load design</button>
        </div>
      </section>}
      {design && <section className={box}>
        <h3 className={label}>Acceptance plan · {design.title}</h3>
        {design.acceptance.map(item => <div key={item.id} className="flex justify-between gap-3">
          <span>{item.title}</span><span className="text-slate-400">{item.mode}</span>
        </div>)}
        {design.coverage.uncoveredMechanics.length > 0 && <p className="text-amber-200">
          Uncovered mechanics · {design.coverage.uncoveredMechanics.join(', ')}
        </p>}
        {canStart && <button className={button} disabled={busy || !data?.hasSource} onClick={() => command('verify')}>
          <FlaskConical size={16} /> Build &amp; verify locally
        </button>}
        {canStart && <p className="text-xs text-slate-400">Uses saved scripts and Chromium. No API key required.</p>}
      </section>}
      {state && <section className={box}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className={label} aria-live="polite">{state.phase.replaceAll('-', ' ')}</h3>
          <span className="text-xs text-slate-400">{state.modelCalls} model calls · {state.tokensUsed} tokens</span>
        </div>
        <p className="font-semibold">{state.goal}</p>
        {state.lastFailure && <p className="text-rose-300">{state.lastFailure}</p>}
        {data.running && <button className={button} disabled={pending} onClick={() => command('stop')}>Stop run</button>}
        {!state.durable && !data.running && !canStart && !waiting && <button className={button} disabled={busy} onClick={() => command('resume')}>
          {state.verifyOnly ? 'Resume verification' : 'Resume with DeepSeek'}
        </button>}
        {report && <div className="space-y-2">
          <div className="text-slate-400 text-xs">Test report · {report.durationMs} ms · seed {report.seed} · SHA-256 {report.gameSha256.slice(0, 12)}</div>
          {report.scenarios.map(test => <details className="p-3 bg-black/20 rounded-lg" key={test.id} open={test.status !== 'passed'}>
            <summary className="cursor-pointer">{test.id} · {test.status}</summary>
            {test.checks.map((check, i) => <p className="mt-2" key={i}>{check.passed ? '✓' : '✗'} {check.detail}</p>)}
            <p className="text-rose-300">{test.failure || test.pageErrors.join(' ')}</p>
            {test.screenshot && <a className="text-emerald-200 underline" target="_blank" rel="noreferrer"
              href={url + '?report=' + report.runId + '&screenshot=' + encodeURIComponent(test.id)}>View failure screenshot</a>}
            <pre className="mt-2 text-xs whitespace-pre-wrap break-all">{JSON.stringify(test.trace, null, 2)}</pre>
          </details>)}
          {state.buildId && state.htmlSha === report.gameSha256 && <a className="inline-block underline text-emerald-200"
            href={'/api/builds/' + sessionId + '/' + state.buildId + '/download?format=html'} download>Download tested HTML</a>}
        </div>}
        <details>
          <summary className="cursor-pointer text-slate-300">Run log · {state.events.length} events</summary>
          {state.tests?.map((test, i) => <a key={test.reportId} className="block my-2 underline text-emerald-200"
            href={url + '?report=' + test.reportId} target="_blank" rel="noreferrer">Test {i + 1} · {test.status} · JSON</a>)}
          {state.events.map((e, i) => <p key={i} className="my-2 text-xs"><time className="text-slate-400">{e.at.slice(11, 19)} UTC</time> · {e.detail}</p>)}
        </details>
        {waiting && <label className="flex gap-2 items-start"><input type="checkbox" className="mt-1"
          checked={reviewed === state.id} onChange={e => setReviewed(e.target.checked ? state.id : '')} />
          I checked the goal and manual criteria in Game Preview. Accepting this build will not publish it.</label>}
        <div className="flex flex-wrap gap-2">
          {waiting && <button className={primary} disabled={busy || reviewed !== state.id || report?.status !== 'passed'}
            onClick={() => command('approve')}><CheckCircle2 size={16} /> Accept version</button>}
          {!data.running && !['accepted','cancelled'].includes(state.phase) &&
            <button disabled={busy} className={button} onClick={() => command('cancel')}>{state.durable?'Cancel verification':'Restore pre-run source'}</button>}
        </div>
        {state.phase === 'cancelled' && <p>{state.durable?'Verification cancelled. Editable source and accepted build were preserved.':'Source restored. Verify again to replace the previous preview.'}</p>}
      </section>}
      {design && canStart && !state?.durable && <section className={box}>
        <h3 className={label}>Develop with DeepSeek</h3>
        <textarea aria-label="Iteration goal" className="w-full rounded-lg p-3 bg-black/25 border border-white/15" rows={3}
          maxLength={2000} value={goal} onChange={event => setGoal(event.target.value)}
          placeholder="Describe one change and how you will check it…" />
        <p className="text-slate-300">Rewrites game.js and tests it against the plan above. Review new behavior manually. Up to two paid model calls, including one repair. The server continues if you close this page.</p>
        <button className={primary} disabled={busy || goal.trim().length < 8} onClick={() => command('develop')}>
          <Play size={15} /> {settings.apiKey ? 'Start development' : 'Configure DeepSeek'}
        </button>
      </section>}
      {!!data?.history.length && <section className={box}>
        <h3 className={label}>Previous runs</h3>
        {data.history.map(run => <div key={run.id} className="space-y-1">
          <p>{run.goal} · {run.phase}</p>
          <p className="text-xs text-slate-400">{new Date(run.createdAt).toLocaleString()}</p>
          {run.tests?.map(test => <div key={test.reportId} className="flex flex-wrap gap-4 text-emerald-200 underline">
            <a href={url + '?report=' + test.reportId} target="_blank" rel="noreferrer">Report · {test.status}</a>
            <a href={'/api/builds/' + sessionId + '/' + test.buildId + '/download?format=html'} download>
              Build {test.buildId.slice(0, 8)}
            </a>
          </div>)}
        </div>)}
      </section>}
    </div>
  </div>;
}
