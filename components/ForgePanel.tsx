'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CheckCircle2, Code2, Copy, Download, FlaskConical, Loader2, Play, RefreshCw } from 'lucide-react';
import { CONFIG } from '@/lib/config';
import type { LoopState, RunSummary } from '@/lib/agent-loop/state';
import type { GameAcceptance } from '@/lib/game-design/gdd';
import type { GameCoverage } from '@/lib/game-design/compiler';
import type { QualityReport } from '@/lib/runtime/quality-evaluator';
import { GameArt, gameInfo, type Genre } from './GameArt';
import { useLanguage } from './Language';
import styles from './ForgePanel.module.css';
import type { AppSettings } from './SettingsModal';
import { providerLabel } from '@/lib/provider';

interface Snapshot {
  state: (LoopState & { durable?: boolean }) | null;
  running: boolean;
  hasSource: boolean;
  sourceChanged: boolean;
  sourceRevision: string;
  jobStatus: 'queued' | 'running' | 'idle';
  lastHeartbeat?: string;
  execution?: number;
  design: { genre: Genre; title: string; acceptance: GameAcceptance[]; coverage: GameCoverage } | null;
  report: QualityReport | null;
  history: RunSummary[];
  versions: { buildId: string; createdAt: string }[];
}

interface Props {
  sessionId: string;
  title: string;
  settings: AppSettings;
  active: boolean;
  chatBusy: boolean;
  onSettings: () => void;
  onRunning: (running: boolean) => void;
  onBuild: (id: string, genre?: Genre) => void;
  onPreview: (id: string, genre?: Genre) => void;
  onCode: () => void;
}

const criteria: Record<string, string> = {
  'Canvas initializes without browser errors': '画布初始化成功，浏览器无报错',
  'Slide twice and score a merge': '移动两次，合并并获得分数',
  'Each tile merges at most once per move': '每次移动中，同一方块至多合并一次',
  'A full board ends play only when no merges remain': '棋盘已满且无法合并时游戏结束',
  'Move the paddle and serve the ball': '移动挡板并发球',
  'A broken brick disappears and increases the score': '击碎的砖块消失，分数增加',
  'Missing the ball costs one life. The last miss ends play': '漏接减少一条生命，耗尽后游戏结束',
  'Start the game and turn up': '开始游戏并向上转向',
  'Eating food adds 10 points and one segment': '吃到食物加 10 分，身体增长一节',
  'Hitting a wall ends the run. Restart resets the score': '撞墙后游戏结束，重新开始时分数清零',
  'Move, rotate and drop a piece': '移动、旋转并落下方块',
  'A filled row clears and the score increases': '填满一整行后消除并加分',
  'A landed piece locks without overlapping the next piece': '落下后锁定方块，与下一个方块不重叠',
};
const phases: Record<string, string> = {
  'planning': '准备中', 'building': '构建中', 'generating': '生成代码中', 'testing': '运行测试中',
  'reviewing': '核对报告中', 'repairing': '修复中', 'awaiting-approval': '待验收',
  'accepted': '已验收', 'cancelled': '已取消', 'needs-human': '需要处理', 'queued': '排队中',
  'passed': '通过', 'failed': '未通过', 'incomplete': '未完成',
};
const terminal = ['accepted', 'cancelled', 'needs-human'];

export default function ForgePanel({ sessionId, title, settings, active, chatBusy, onSettings, onRunning, onBuild, onCode, onPreview }: Props) {
  const t = useLanguage();
  const url = '/api/forge/' + sessionId;
  const [data, setData] = useState<Snapshot>();
  const [readError, setReadError] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [goal, setGoal] = useState('');
  const [template, setTemplate] = useState<Genre>(CONFIG.forge.templates[0]);
  const [reviewed, setReviewed] = useState('');
  const [copyId, setCopyId] = useState('');
  const [copyTitle, setCopyTitle] = useState('');
  const [copyError, setCopyError] = useState(false);
  const copyDialog = useRef<HTMLDialogElement>(null);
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
      setReadError('');
      onRunning(value.running);
      if (value.state?.phase === 'awaiting-approval' && !value.state.staged && value.report?.status === 'passed' &&
          value.state.buildId && value.state.buildId !== build.current) {
        build.current = value.state.buildId;
        onBuild(value.state.buildId, value.design?.genre);
      }
    } catch (err) {
      if (request === latest.current) setReadError(err instanceof Error ? err.message : 'Refresh failed');
    }
  }, [url, onBuild, onRunning]);

  useEffect(() => {
    if (!chatBusy && (active || data?.running)) void refresh();
    if (!data?.running) return;
    const timer = window.setInterval(refresh, CONFIG.forge.pollMs);
    return () => window.clearInterval(timer);
  }, [active, chatBusy, data?.running, refresh]);

  if (!active) return null;
  const state = data?.state;
  const report = data?.report;
  const design = data?.design;
  const busy = pending || chatBusy || !!readError;
  const canStart = !state || terminal.includes(state.phase);
  const waiting = state?.phase === 'awaiting-approval';
  const command = async (action: string) => {
    if (pending) return;
    const paid = action === 'develop' || (action === 'resume' && !state?.verifyOnly);
    if (paid && !settings.apiKey) return onSettings();
    if (action === 'cancel' && !window.confirm(state?.durable ? t('Cancel verification and preserve source?', '取消验证并保留源码？') : t('Restore scripts/game.js from before this run? Saved builds remain available.', '恢复到本次运行前的代码？构建记录会保留。'))) return;
    setPending(true);
    setError('');
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action, runId: state?.id ?? null, template, goal, commandId: crypto.randomUUID(),
          expectedDurableRunId: state?.durable ? state.id : null, candidateBuildId: state?.buildId, reportId: state?.reportId,
          expectedRevision: state?.revision ?? null, buildId: state?.buildId ?? null,
          sourceRevision: action === 'verify' ? data?.sourceRevision : undefined,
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

  const info = gameInfo(design?.genre ?? template, t);
  const displayPhase = (phase: string) => t(phase.replaceAll('-', ' '), phases[phase] || phase);
  const status = data?.jobStatus === 'queued' ? 'queued' : state?.phase;
  const testedId = state?.buildId && !state.staged && state.htmlSha === report?.gameSha256 &&
    report?.status === 'passed' ? state.buildId : undefined;
  const acceptedId = state?.acceptedBuildId;
  const copyButton = (id: string) => data?.versions.some(v => v.buildId === id) && (
    <button disabled={busy} onClick={() => {
      setCopyId(id);
      setCopyError(false);
      setCopyTitle(title.slice(0, 88) + t(' · Copy', ' · 副本'));
      copyDialog.current?.showModal();
      copyDialog.current?.querySelector('input')?.focus();
    }} aria-label={t('Copy as draft', '另存草稿') + ' · ' + id.slice(0, 8)}>
      <Copy size={14}/>{t('Copy as draft', '另存草稿')}
    </button>
  );
  async function copyVersion() {
    if (!copyTitle.trim() || !copyId || busy) return;
    setPending(true);
    setCopyError(false);
    try {
      const response = await fetch('/api/session', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: copyTitle.trim(), from: { sessionId, buildId: copyId } }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      window.location.assign('/?session=' + result.sessionId + '&view=forge');
    } catch {
      setCopyError(true);
      setPending(false);
    }
  }
  const download = (id: string, format: string) => '/api/builds/' + sessionId + '/' + id + '/download?format=' + format;
  return <div className={styles.scroll}>
    <div className={styles.content}>
      <header className={styles.heading}>
        <div>
          <small>{t('GameForge / 2D studio', 'GameForge / 2D 工作台')}</small>
          <h2>{design ? title || design.title : t('Choose a starting design', '选择起始模板')}</h2>
        </div>
        <button aria-label={t('Refresh workflow', '刷新工作台')} disabled={pending} onClick={() => {
          setError(''); void refresh();
        }}><RefreshCw size={16}/></button>
      </header>
      {(error || readError) && <p className={styles.error} role="alert">{error || readError}</p>}
      {!data && !readError && <p role="status">{t('Loading project…', '正在加载项目…')}</p>}
      {data && !design && <>
        <p>{t('Start with code and playable tests. Your existing scripts stay intact.',
          '加载游戏代码和可运行的验收测试。已有脚本会保留。')}</p>
        <div className={styles.starters} role="group" aria-label={t('Starting design', '起始模板')}>
          {CONFIG.forge.templates.map(genre => {
            const item = gameInfo(genre, t);
            return <button key={genre} aria-pressed={template === genre} disabled={busy} onClick={() => setTemplate(genre)}>
              <GameArt genre={genre}/>
              <span><strong>{item.title}</strong>{genre === template && <Check size={18}/>}</span>
              <p>{item.goal}</p>
            </button>;
          })}
        </div>
        <section className={styles.launch}>
          <div>
            <h3>{info.title}</h3>
            <p>{info.hint}</p>
          </div>
          <button className={styles.primary} disabled={busy || data.running} onClick={() => command('prepare')}>
            {pending && <Loader2 className="animate-spin" size={15}/>}{t('Load design', '载入设计')}
          </button>
        </section>
        <p>{t('After loading a design, you can edit the code, build and test it without an API key.',
          '载入后可直接修改代码、构建和验证，无需 API 密钥。')}</p>
      </>}
      {design && data && <div className={styles.grid}>
        <div className={styles.work}>
          {canStart && <section>
            <small>{t('Local development', '本地开发')}</small>
            <h3>{data.sourceChanged ? t('Changes ready for testing', '有新修改待验证')
              : t('Build your game', '构建游戏')}</h3>
            <p>{t('Run the saved scripts in Chromium. Only a passing build replaces the preview. No API key required.',
              '用 Chromium 验证已保存的脚本。测试通过后才会更新预览，无需 API 密钥。')}</p>
            <div className={styles.actions}>
              <button className={styles.primary} disabled={busy || data.running || !data.hasSource} onClick={() => command('verify')}>
                <FlaskConical size={16}/>{t('Build & verify locally', '本地构建并验证')}
              </button>
              <button onClick={onCode}><Code2 size={16}/>{t('Edit code', '修改代码')}</button>
            </div>
          </section>}
          {state && <section>
            <div className={styles.row}>
              <small role="status" data-state={status}>{displayPhase(status!)}</small>
              <span className={styles.meta}>{state.modelCalls}{t(' model calls', ' 次模型调用')} · {state.tokensUsed} tokens</span>
            </div>
            <h3>{waiting ? t('Play and review this build', '试玩并验收此版本')
              : state.verifyOnly ? t('Local verification', '本地验证') : state.goal}</h3>
            {waiting && !state.verifyOnly && <p>{state.goal}</p>}
            {state.lastFailure && <p className={styles.error}>{state.lastFailure}</p>}
            {data.running && <>
              <p>{t('The server continues if you close this tab.', '关闭标签页后服务器仍会继续运行。')}</p>
              <div className={styles.actions}>
                <Loader2 size={17} className="animate-spin"/>
                <button disabled={pending} onClick={() => command('stop')}>{t('Stop run', '停止任务')}</button>
              </div>
            </>}
            {!state.durable && !data.running && !canStart && !waiting && <button disabled={busy} onClick={() => command('resume')}>
              {state.verifyOnly ? t('Resume verification', '继续验证')
                : t('Resume with ' + providerLabel(settings.provider), '授权 ' + providerLabel(settings.provider) + ' 继续')}
            </button>}
            {testedId && <div className={styles.actions + ' ' + styles.tested}>
              <button className={styles.play} onClick={() => onPreview(testedId, design.genre)}>
                <Play size={15} fill="currentColor"/>{t('Play tested build', '试玩验证版')} · {testedId.slice(0, 8)}
              </button>
              {['html', 'zip'].map(format => <a key={format} download href={download(testedId, format)}
                aria-label={t('Download tested ', '下载验证版 ') + format.toUpperCase()}>
                <Download size={14}/>{format.toUpperCase()}</a>)}
            </div>}
            {testedId && !waiting && copyButton(testedId)}
            {acceptedId && acceptedId !== testedId && <div className={styles.actions}>
              <button onClick={() => onPreview(acceptedId, design.genre)}>
                <Play size={15}/>{t('Play accepted', '玩已验收版')} · {acceptedId.slice(0, 8)}
              </button>
              {copyButton(acceptedId)}
            </div>}
            {state.reportId && !report && <p role="alert" className={styles.error}>
              {t('The saved report is missing or changed. Cancel this run and verify again.',
                '报告缺失或内容已变化。请结束本次任务并重新验证。')}
            </p>}
            {report && <div className={styles.report}>
              <p className={styles.meta}>{t('Test report', '测试报告')} · {report.durationMs} ms · SHA-256 {report.gameSha256.slice(0, 12)}</p>
              {report.scenarios.map(test => {
                const title = design.acceptance.find(item => item.id === test.id)?.title || test.id;
                return <details key={test.id} open={test.status !== 'passed'}>
                  <summary><span data-state={test.status}>{displayPhase(test.status)}</span> · {t(title, criteria[title] || title)}</summary>
                  {test.checks.map((check, i) => <p key={i}>{check.passed ? '✓' : '✗'} {check.detail}</p>)}
                  {(test.failure || test.pageErrors.length > 0) && <p className={styles.error}>{test.failure || test.pageErrors.join(' ')}</p>}
                  {test.screenshot && <a target="_blank" rel="noreferrer"
                    href={url + '?report=' + report.runId + '&screenshot=' + encodeURIComponent(test.id)}>
                    {t('View failure screenshot', '查看失败截图')}</a>}
                  <pre>{JSON.stringify(test.trace, null, 2)}</pre>
                </details>;
              })}
            </div>}
            {waiting && <label className={styles.review}>
              <input type="checkbox" checked={reviewed === state.id} onChange={e => setReviewed(e.target.checked ? state.id : '')}/>
              {t('I checked this build against the goal and manual criteria. Acceptance keeps it in this project and does not publish it.',
                '我已试玩并核对目标和手动检查项。验收只保留此版本，不会对外发布。')}
            </label>}
            {!data.running && !['accepted', 'cancelled'].includes(state.phase) && <div className={styles.actions}>
              {waiting && <button className={styles.primary} disabled={busy || reviewed !== state.id || !testedId}
                onClick={() => command('approve')}><CheckCircle2 size={16}/>{t('Accept version', '验收此版本')}</button>}
              <button disabled={busy} onClick={() => command('cancel')}>
                {state.verifyOnly ? t('End review', '结束本次验证') : t('Restore pre-run source', '恢复运行前代码')}
              </button>
            </div>}
            {state.phase === 'cancelled' && <p>{t('Run ended. Verify again to update the preview.', '本次任务已结束，重新验证后可更新预览。')}</p>}
            <details>
              <summary>{t('Run log', '运行记录')} · {state.events.length}</summary>
              <p>{t('Run', '轮次')} {state.id} {data.execution ? ' · #' + data.execution : ''}</p>
              {data.lastHeartbeat && <p>{t('Worker last active', '执行进程最近活跃时间')} · {new Date(data.lastHeartbeat).toLocaleString()}</p>}
              {!!state.takeovers && <p>{t('Recovered after interruption', '中断后恢复')} × {state.takeovers}</p>}
              {state.tests?.map((test, i) => <a key={test.reportId}
                href={url + '?report=' + test.reportId} target="_blank" rel="noreferrer">
                {t('Test ', '测试 ')}{i + 1} · {displayPhase(test.status)} · JSON</a>)}
              {state.events.map((event, i) => <p key={i}><time>{event.at.slice(11, 19)} UTC</time> · {event.detail}</p>)}
            </details>
          </section>}
          {canStart && !state?.durable && <section>
            <details className={styles.develop}>
              <summary>{t('Develop with ' + providerLabel(settings.provider), '用 ' + providerLabel(settings.provider) + ' 修改游戏')} · {t('Optional', '可选')}</summary>
              <p>{t('Rewrites game.js and tests the result. This can use two paid calls including a repair. Review any new behavior manually.',
                '将重写 game.js 并验证结果，可能产生两次付费调用，包含一次修复。新增玩法仍需手动验收。')}</p>
              <textarea aria-label={t('Iteration goal', '迭代目标')} rows={3} maxLength={2000} value={goal}
                onChange={event => setGoal(event.target.value)}
                placeholder={t('Describe one change and how to check it…', '描述一项修改及验收方法…')}/>
              <button disabled={busy || (!!settings.apiKey && goal.trim().length < 8)} onClick={() => command('develop')}>
                {settings.apiKey ? t('Start development', '开始开发') : t('Configure ' + providerLabel(settings.provider), '配置 ' + providerLabel(settings.provider))}
              </button>
            </details>
          </section>}
          {!!data.history.length && <section>
            <h3>{t('Previous runs', '历史版本')}</h3>
            {data.history.map(run => <div key={run.id} className={styles.history}>
              <p>{run.goal === 'Verify current saved game' ? t('Local verification', '本地验证') : run.goal} · {displayPhase(run.phase)}</p>
              <span className={styles.meta}>{new Date(run.createdAt).toLocaleString()}</span>
              {run.tests?.map(test => <div key={test.reportId} className={styles.actions}>
                {test.status === 'passed' && <button onClick={() => onPreview(test.buildId, design.genre)}>
                  <Play size={13}/>{test.buildId.slice(0, 8)}</button>}
                <a href={url + '?report=' + test.reportId} target="_blank" rel="noreferrer">
                  {t('Report', '报告')} · {displayPhase(test.status)}</a>
                <a href={download(test.buildId, 'html')} download>HTML</a>
                <a href={download(test.buildId, 'zip')} download>ZIP</a>
                {test.buildId !== acceptedId && copyButton(test.buildId)}
              </div>)}
            </div>)}
          </section>}
        </div>
        <aside className={styles.plan}>
          <GameArt genre={design.genre}/>
          <div>
            <small>{t('Acceptance plan', '验收计划')}</small>
            <h3>{t(design.title, info.title)}</h3>
            <p>{info.hint}</p>
            {design.acceptance.map(item => <div key={item.id} className={styles.criterion}>
              <span>{t(item.title, criteria[item.title] || item.title)}</span>
              <small>{item.mode === 'automated' ? t('Auto', '自动') : t('Manual', '手动')}</small>
            </div>)}
            {design.coverage.uncoveredMechanics.length > 0 && <p className={styles.error}>
              {t('Uncovered mechanics', '未覆盖的机制')} · {design.coverage.uncoveredMechanics.join(', ')}
            </p>}
          </div>
        </aside>
      </div>}
    </div>
    <dialog className={styles.copy} ref={copyDialog} aria-labelledby="copy-version"
      onCancel={e => { if (pending) e.preventDefault(); }}>
      <form onSubmit={event => { event.preventDefault(); void copyVersion(); }}>
        <h3 id="copy-version">{t('Copy as draft', '另存草稿')} · {copyId.slice(0, 8)}</h3>
        <p>{t('Start a new project with this version’s scripts, assets and design. Run verification again in the copy.',
          '使用该版本的脚本、素材和设计创建独立项目。新项目需要重新验证。')}</p>
        <label>{t('Project name', '项目名称')}
          <input required maxLength={100} value={copyTitle} onChange={e => setCopyTitle(e.target.value)}/>
        </label>
        {copyError && <p role="alert">{t('Could not copy this version. Check the original build and retry.',
          '复制失败，请检查原构建并重试。')}</p>}
        <div className={styles.actions}>
          <button className={styles.primary} disabled={busy || !copyTitle.trim()}>{t('Create copy', '创建副本')}</button>
          <button type="button" disabled={pending} onClick={() => copyDialog.current?.close()}>{t('Cancel', '取消')}</button>
        </div>
      </form>
    </dialog>
  </div>;
}
