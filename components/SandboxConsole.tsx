'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from './Language';
import { PlayCircle, RefreshCw, Square } from 'lucide-react';

interface JobReceipt {
  schemaVersion: 1;
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  isolated: boolean;
  createdAt: string;
  updatedAt: string;
  result?: 'passed' | 'failed' | 'incomplete';
  reportPath?: string;
  error?: string;
}
const active = (job: JobReceipt | null) => job?.status === 'queued' || job?.status === 'running';

export default function SandboxConsole({ sessionId }: { sessionId: string }) {
  const t = useLanguage();
  const key = 'gameforge-sandbox-job-' + sessionId;
  const labels: Record<string, string> = { queued: '排队中', running: '运行中', succeeded: '已完成', failed: '失败',
    cancelled: '已取消', interrupted: '已中断', passed: '通过', incomplete: '未完成', pending: '等待中' };
  const [job, setJob] = useState<JobReceipt | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const refresh = useCallback(async (id: string) => {
    const response = await fetch('/api/sandbox-jobs/' + sessionId + '?id=' + encodeURIComponent(id),
      { cache: 'no-store' });
    const body = await response.json() as JobReceipt & { error?: string };
    if (!response.ok) throw new Error(body.error || 'Unable to read sandbox job');
    setJob(current => current && current.id !== body.id ? current : body);
  }, [sessionId]);
  useEffect(() => {
    try {
      const id = sessionStorage.getItem(key);
      if (id) void refresh(id).catch(() => sessionStorage.removeItem(key));
    } catch { /* browser storage is optional */ }
  }, [key, refresh]);
  useEffect(() => {
    if (!job || !active(job)) return;
    const interval = window.setInterval(() => {
      void refresh(job.id).catch(error =>
        setMessage(error instanceof Error ? error.message : 'Status refresh failed'));
    }, 2000);
    return () => window.clearInterval(interval);
  }, [job, refresh]);

  const submit = async () => {
    if (busy || active(job)) return;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/sandbox-jobs/' + sessionId, { method: 'POST' });
      const body = await response.json() as JobReceipt & { error?: string };
      if (!response.ok) throw new Error(body.error || 'Worker unavailable');
      setJob(body);
      try { sessionStorage.setItem(key, body.id); } catch { /* optional */ }
      setMessage(t('Isolated test queued. Game source and contract are loaded from existing workspace files.',
        '已提交隔离测试，使用项目现有的游戏文件和测试方案。'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not start isolated test');
    } finally { setBusy(false); }
  };
  const cancel = async () => {
    if (!job || !active(job) || busy) return;
    setBusy(true);
    try {
      const response = await fetch('/api/sandbox-jobs/' + sessionId + '?id=' + encodeURIComponent(job.id),
        { method: 'DELETE' });
      const body = await response.json() as JobReceipt & { error?: string };
      if (!response.ok) throw new Error(body.error || 'Cancellation failed');
      setJob(body);
      setMessage(t('Cancellation requested. The container may still be shutting down.', '已申请取消，容器可能仍在关闭。'));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Cancellation failed');
    } finally { setBusy(false); }
  };
  return (
    <section aria-label={t('Isolated test console', '隔离测试控制台')}
      className="flex flex-col flex-1 min-h-0 overflow-auto p-4 gap-4">
      <div>
        <h3 className="text-sm font-semibold mb-2">{t('Isolated game playtests', '游戏隔离测试')}</h3>
        <p className="text-xs text-panel-muted max-w-xl">
          {t('Run output/index.html against game.test.json or the saved design in a network-disabled Docker container with CPU, memory and time limits.',
            '在禁网的 Docker 容器中，根据 game.test.json 或已保存的设计验证 output/index.html。每次测试都限制 CPU、内存和执行时间。')}
        </p>
      </div>
      <div className="flex gap-2 flex-wrap">
        <button type="button" aria-label={t('Run isolated test', '运行隔离测试')} disabled={busy || active(job)}
          onClick={() => void submit()}
          className="bg-panel-accent text-white rounded px-3 py-2 text-xs flex items-center gap-2 disabled:opacity-40">
          <PlayCircle size={14}/>{t('Run isolated test', '运行隔离测试')}</button>
        <button type="button" aria-label={t('Cancel isolated test', '取消隔离测试')} disabled={busy || !active(job)}
          onClick={() => void cancel()}
          className="bg-panel-bg border border-panel-border rounded px-3 py-2 text-xs flex items-center gap-2 disabled:opacity-40">
          <Square size={14}/>{t('Cancel', '取消')}</button>
        <button type="button" aria-label={t('Refresh isolated test status', '刷新测试状态')} disabled={busy || !job}
          onClick={() => { if (job) void refresh(job.id).catch(error => setMessage(String(error))); }}
          className="bg-panel-bg border border-panel-border rounded px-3 py-2 text-xs flex items-center gap-2 disabled:opacity-40">
          <RefreshCw size={14}/>{t('Refresh status', '刷新状态')}</button>
      </div>
      {message && <p role="status" className="text-xs text-panel-muted">{message.includes('immutable image SHA-256')
        ? t(message, '未配置本地 Docker 镜像摘要，无法启动隔离测试。') : message}</p>}
      <div className="rounded-xl border border-panel-border p-4 bg-panel-bg text-xs max-w-xl">
        {job ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
            <dt className="text-panel-muted">{t('Job', '任务')}</dt><dd className="break-all font-mono">{job.id}</dd>
            <dt className="text-panel-muted">{t('Worker', '执行状态')}</dt><dd>{t(job.status, labels[job.status] || job.status)}</dd>
            <dt className="text-panel-muted">{t('Isolation', '隔离环境')}</dt>
            <dd>{job.isolated ? t('Docker verified', '已确认 Docker') : t('Not yet confirmed', '待确认')}</dd>
            <dt className="text-panel-muted">{t('Test result', '测试结果')}</dt><dd>{t(job.result ?? 'pending', labels[job.result ?? 'pending'])}</dd>
            <dt className="text-panel-muted">{t('Report', '报告')}</dt>
            <dd className="break-all">{job.reportPath ?? t('not available', '暂无')}</dd>
            {job.error && <><dt className="text-panel-muted">{t('Reason', '原因')}</dt><dd>{job.error}</dd></>}
          </dl>
        ) : <p className="text-panel-muted">{t('No isolated test started in this Studio view.', '此标签页尚未运行隔离测试。')}</p>}
      </div>
      <p className="text-[11px] text-panel-muted max-w-xl">
        {t('Requires a locally cached Docker image pinned by digest. Passing this test does not approve or publish a build.',
          '需要在本机缓存并通过摘要指定 Docker 镜像。测试通过后仍需人工验收，系统不会自动发布。')}
      </p>
    </section>
  );
}
