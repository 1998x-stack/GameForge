'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import SettingsModal, { loadSettings, type AppSettings } from '@/components/SettingsModal';
import ErrorConsole, { type GameError } from '@/components/ErrorConsole';
import ChatPanel, { type ChatMessage, type TodoUpdate } from '@/components/ChatPanel';
import Projects from '@/components/Projects';
import ForgePanel from '@/components/ForgePanel';
import GamePreview from '@/components/GamePreview';
import { LanguageProvider, LanguageSwitch, useLanguage } from '@/components/Language';
import type { Genre } from '@/components/GameArt';
import { ArrowLeft, Box, Code2, Gamepad2, Hammer, Layers, Loader2, MessageSquare, Settings, X } from 'lucide-react';
import { CONFIG } from '@/lib/config';
import dynamic from 'next/dynamic';
import styles from './Studio.module.css';

const loading = () => <div className="h-full grid place-items-center"><Loader2 className="animate-spin"/></div>;
const DesignCanvas = dynamic(() => import('@/components/DesignCanvas'), { loading });
const Scene3DEditor = dynamic(() => import('@/components/Scene3DEditor'), { loading });
const SourceEditor = dynamic(() => import('@/components/SourceEditor'), { loading });
type View = 'forge' | 'preview' | 'source' | 'design' | 'scene3d';

function parseTodoForRestore(content: string): Array<{ task: string; status: 'pending' | 'done'; verify?: string }> {
  const tasks: Array<{ task: string; status: 'pending' | 'done'; verify?: string }> = [];
  for (const line of content.split('\n')) {
    const pendingMatch = line.match(/^[-*]\s*\[ \]\s*(.+)/);
    const doneMatch = line.match(/^[-*]\s*\[x\]\s*(.+)/i);
    if (pendingMatch) {
      tasks.push({ task: pendingMatch[1].trim(), status: 'pending' });
    } else if (doneMatch) {
      tasks.push({ task: doneMatch[1].trim(), status: 'done' });
    }
  }
  return tasks;
}

export default function HomeContent() {
  return <LanguageProvider><Studio/></LanguageProvider>;
}

function Studio() {
  const t = useLanguage();
  const [genre, setGenre] = useState<Genre>();
  const [visited, setVisited] = useState<Partial<Record<View, boolean>>>({});
  const [dirty, setDirty] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [studioView, setStudioView] = useState<View>('preview');
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const sessionId = params.get('session') ?? '';
  const [restoreError, setRestoreError] = useState('');
  const [title, setTitle] = useState('');
  const [running, setRunning] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [gameUrl, setGameUrl] = useState<string | null>(null);
  const [buildSerial, setBuildSerial] = useState(0);
  const [isGenerating, setIsGenerating] = useState(false);
  const [errors, setErrors] = useState<GameError[]>([]);
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [showSettings, setShowSettings] = useState(false);
  const [leftWidth, setLeftWidth] = useState(32);
  const [restoringSession, setRestoringSession] = useState(!!sessionId);
  const [todoUpdate, setTodoUpdate] = useState<TodoUpdate | null>(null);
  const [githubRepoUrl, setGithubRepoUrl] = useState<string | null>(null);
  const [isPushing, setIsPushing] = useState(false);

  const isDragging = useRef(false);
  const activeRequestRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!sessionId) return;
    if (!CONFIG.validation.uuidPattern.test(sessionId)) {
      setRestoreError('Invalid project link.');
      return;
    }
    const controller = new AbortController();
    fetch('/api/session/' + sessionId, { signal: controller.signal, cache: 'no-store' })
      .then(async res => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      })
      .then(data => {
        if (controller.signal.aborted) return;
        setTitle(data.title);
        const view = params.get('view') || data.surface;
        setGenre(data.genre);
        if (view === 'design' || view === 'scene3d' || view === 'forge' || view === 'source') {
          setStudioView(view);
          setVisited({ [view]: true });
        }
        const loaded: ChatMessage[] = [];
        for (const msg of data.messages) {
          if (msg.role === 'user') {
            loaded.push({ role: 'user', content: msg.content });
          } else if (msg.role === 'assistant') {
            const hasToolCalls = msg.tool_calls && (msg.tool_calls as unknown[]).length > 0;
            loaded.push({
              role: 'agent',
              content: msg.content || (hasToolCalls ? 'Done.' : ''),
              reasoningContent: msg.reasoning_content || undefined,
              toolCalls: msg.tool_calls || undefined,
              buildResult: msg.buildResult,
            });
          }
        }
        if (loaded.length > 0) {
          setMessages(loaded);
          if (!data.gameUrl && view === 'preview') setShowChat(true);
        }
        if (data.gameUrl) {
          setGameUrl(data.gameUrl);
        }
        if (data.gitPagesUrl) {
          setGithubRepoUrl(data.gitPagesUrl);
        }
        if (data.todoContent) {
          try {
            const tasks = parseTodoForRestore(data.todoContent);
            if (tasks.length > 0) {
              const done = tasks.filter(t => t.status === 'done').length;
              const pending = tasks.filter(t => t.status === 'pending').length;
              const next = tasks.find(t => t.status === 'pending');
              setTodoUpdate({ tasks, done, pending, next: next?.task });
            }
          } catch { /* invalid todo format */ }
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) setRestoreError(err.message === '403'
          ? 'Access unavailable. Open this project in the browser that created it.'
          : err.message === '404' ? 'Project unavailable.' : 'Unable to load the project. Please retry.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setRestoringSession(false);
      });
    return () => controller.abort();
  }, [sessionId, params]);

  // Keyboard shortcut
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setShowSettings((v) => !v);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const handleSendMessage = useCallback(
    async (content: string, publish = false) => {
      if (activeRequestRef.current || isGenerating || running || dirty) return;
      if (!settings.apiKey.trim()) { setShowSettings(true); return; }

      // Add user message
      const userMsg: ChatMessage = { role: 'user', content };
      setMessages((prev) => [...prev, userMsg]);
      setIsGenerating(true);

      const controller = new AbortController();
      activeRequestRef.current = controller;
      const requestSessionId = sessionId;
      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: requestSessionId,
            message: content,
            stream: true,
            config: { ...settings, githubToken: publish ? settings.githubToken : undefined },
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || `Server error: ${res.status}`);
        }

        const reader = res.body!.getReader();
        const decoder = new TextDecoder();

        const streamedToolCalls: ChatMessage['toolCalls'] = [];
        let streamedContent = '';
        let streamedReasoning = '';

        const agentMsg: ChatMessage = {
          role: 'agent',
          content: '',
          toolCalls: streamedToolCalls,
        };
        setMessages((prev) => [...prev, agentMsg]);

        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          controller.signal.throwIfAborted();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            if (!line.startsWith('data: ')) continue;
            try {
              const event = JSON.parse(line.slice(6));
              switch (event.type) {
                case 'reasoning':
                  streamedReasoning += event.content;
                  break;
                case 'message':
                  streamedContent += event.content;
                  break;
                case 'tool_call':
                  streamedToolCalls.push({
                    name: event.name,
                    arguments: event.arguments,
                  });
                  break;
                case 'github_push_result':
                  setIsPushing(false);
                  if (event.success) {
                    setGithubRepoUrl(event.pagesUrl || event.repoUrl || null);
                  }
                  // fall through to update agent message
                  agentMsg.githubPushResult = event.success;
                  if (event.pagesUrl) agentMsg.githubPagesUrl = event.pagesUrl;
                  break;
                case 'build_result':
                  if (event.success && event.previewUrl) {
                    setGameUrl(event.previewUrl);
                    setBuildSerial(value => value + 1);
                  }
                  // fall through to update buildResult
                  agentMsg.buildResult = event.success;
                  break;
                case 'todo_update':
                  setTodoUpdate({
                    tasks: event.tasks,
                    done: event.done,
                    pending: event.pending,
                    next: event.next,
                  } as TodoUpdate);
                  break;
                case 'error':
                  streamedContent += `\nError: ${event.message}`;
                  break;
              }
              agentMsg.content = streamedContent;
              agentMsg.reasoningContent = streamedReasoning || undefined;
              setMessages((prev) => {
                const updated = [...prev];
                updated[updated.length - 1] = { ...agentMsg };
                return updated;
              });
            } catch {
              // skip malformed SSE lines
            }
          }
        }

        if (requestSessionId !== sessionId) return;
        if (!streamedContent && streamedToolCalls.length > 0) {
          agentMsg.content = 'Done.';
        }
        setMessages((prev) => {
          const updated = [...prev];
          updated[updated.length - 1] = { ...agentMsg };
          return updated;
        });
      } catch (err) {
        const notice = controller.signal.aborted
          ? t('Generation stopped. Earlier edits remain and the provider may charge for work already sent.',
            '已停止生成。已完成的修改会保留，已发出的请求仍可能计费。')
          : err instanceof Error ? err.message : t('Request failed', '请求失败');
        setMessages(prev => {
          const last = prev.at(-1);
          if (last?.role !== 'agent') return [...prev, { role: 'agent', content: notice }];
          return [...prev.slice(0, -1), { ...last, content: [last.content, notice].filter(Boolean).join('\n\n') }];
        });
      } finally {
        if (activeRequestRef.current === controller) activeRequestRef.current = null;
        setIsGenerating(false);
        setIsPushing(false);
      }
    },
    [sessionId, settings, isGenerating, running, dirty, t]
  );

  const open = useCallback((view: View) => {
    setStudioView(view);
    setVisited(prev => ({ ...prev, [view]: true }));
    const url = new URL(window.location.href);
    url.searchParams.set('view', view);
    history.replaceState(history.state, '', url);
    if (window.innerWidth < 900) setShowChat(false);
  }, []);

  const handleBuild = useCallback((id: string, type?: Genre) => {
    setGameUrl('/api/preview/' + sessionId + '?build=' + id);
    setBuildSerial(n => n + 1);
    setErrors([]);
    setGenre(type);
  }, [sessionId]);

  const handleSettingsSave = useCallback((s: AppSettings) => {
    setSettings(s);
  }, []);

  const handleGameError = useCallback((err: GameError) => {
    setErrors((prev) => [...prev.slice(-49), err]);
  }, []);

  const handleClearErrors = useCallback(() => {
    setErrors([]);
  }, []);

  const handlePushToGitHub = useCallback(() => {
    if (!settings.githubToken || !gameUrl || dirty || running || isGenerating) return;
    if (!settings.apiKey) { setShowSettings(true); return; }
    if (!window.confirm(t('Ask the assistant to publish the current workspace to a public GitHub repository?',
      '让助手把当前工作区发布到公开的 GitHub 仓库？'))) return;
    setShowChat(true);
    setIsPushing(true);
    handleSendMessage(
      'Please push the current game to GitHub using the github_push tool. Make it a public repository.', true,
    );
  }, [settings.githubToken, settings.apiKey, dirty, running, isGenerating, gameUrl, handleSendMessage, t]);

  // Resizable divider logic
  const handleMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isDragging.current = true;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, []);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDragging.current) return;
      const pct = (e.clientX / window.innerWidth) * 100;
      setLeftWidth(Math.min(Math.max(pct, 30), 55));
    };

    const handleMouseUp = () => {
      if (isDragging.current) {
        isDragging.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  // Detect mobile
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 900);
    check();
    window.addEventListener('resize', check);
    return () => window.removeEventListener('resize', check);
  }, []);

  if (!params.has('session')) return <Projects />;
  if (!sessionId || restoreError) return (
    <main className="grid h-screen place-content-center gap-5 text-center px-6">
      <p role="alert">{restoreError || 'Invalid project link.'}</p>
      <button onClick={() => window.location.reload()}>Retry</button>
      <button onClick={() => window.location.assign('/')}>Back to Projects</button>
    </main>
  );
  if (restoringSession) return <div className="h-screen grid place-items-center"><Loader2 className="animate-spin" aria-label="Restoring project" /></div>;

  const tabs = [
    { key: 'forge', icon: Hammer, name: t('Forge', '工作台'), short: t('Forge', '工作台') },
    { key: 'preview', icon: Gamepad2, name: t('Game Preview', '游戏预览'), short: t('Play', '预览') },
    { key: 'source', icon: Code2, name: t('Code', '代码'), short: t('Code', '代码') },
    { key: 'design', icon: Layers, name: t('Design Canvas', '设计画布'), short: t('Canvas', '画布') },
    { key: 'scene3d', icon: Box, name: t('Three.js 3D', '3D 场景'), short: '3D' },
  ] as const;
  const chatOnly = showChat && isMobile;
  return <div className={styles.studio}>
    <header className={styles.header}>
      <button aria-label={t('Back to Projects', '返回项目列表')} onClick={() => window.location.assign('/')}>
        <ArrowLeft size={17}/><span>{t('Projects', '项目')}</span>
      </button>
      <h1 title={title}>{title}</h1>
      <LanguageSwitch/>
      <button aria-pressed={showChat} onClick={() => setShowChat(value => !value)}
        aria-label={t('AI assistant', 'AI 助手')}>
        {showChat ? <X size={17}/> : <MessageSquare size={17}/>}<span>{t('AI assistant', 'AI 助手')}</span>
      </button>
      <button aria-label={t('Open settings', '打开设置')} onClick={() => setShowSettings(true)}><Settings size={17}/></button>
    </header>
    <div className={styles.body}>
      <aside hidden={!showChat} className={styles.chat} style={isMobile ? undefined : { width: leftWidth + '%' }}>
        <ChatPanel messages={messages} onSend={handleSendMessage} onOpenSettings={() => setShowSettings(true)}
          onStop={() => activeRequestRef.current?.abort()}
          configured={!!settings.apiKey.trim()} visible={showChat} isGenerating={isGenerating}
          blocked={dirty ? t('Save or reload your code before sending.', '发送前请先保存或重新加载代码。') :
            running ? t('Wait for local verification to finish.', '请等待本地验证完成。') : undefined}
          sessionId={sessionId} todoUpdate={todoUpdate} provider={settings.provider}/>
      </aside>
      {showChat && !isMobile && <div className={styles.split} onMouseDown={handleMouseDown}/>}
      <main hidden={chatOnly} className={styles.main}>
        <nav className={styles.tabs} role="tablist" aria-label={t('Studio workspace views', '工作区视图')}>
          {tabs.map(({ key, icon: Icon, name, short }, index) => <button key={key} role="tab"
            type="button" aria-selected={studioView === key} aria-label={name} tabIndex={studioView === key ? 0 : -1}
            onClick={() => open(key)} onKeyDown={event => {
              const move = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              if (!move) return;
              event.preventDefault();
              const next = (index + move + tabs.length) % tabs.length;
              open(tabs[next].key);
              (event.currentTarget.parentElement?.children[next] as HTMLElement)?.focus();
            }}>
            <Icon size={17}/><span>{name}</span><small>{short}</small>
            {((key === 'forge' && running) || (key === 'source' && dirty)) && <i/>}
          </button>)}
        </nav>
        {dirty && studioView !== 'source' && <button className={styles.unsaved} onClick={() => open('source')}>
          {t('Unsaved code · Return to editor', '代码尚未保存 · 返回编辑器')} →
        </button>}
        <ForgePanel sessionId={sessionId} title={title} settings={settings} active={studioView === 'forge'}
          onSettings={() => setShowSettings(true)} onRunning={setRunning} onBuild={handleBuild}
          chatBusy={isGenerating || dirty} onCode={() => open('source')}
          onPreview={(buildId, type) => { handleBuild(buildId, type); open('preview'); }} />
        {studioView === 'preview' && !chatOnly && <>
          <GamePreview sessionId={sessionId} buildSerial={buildSerial} gameUrl={gameUrl} genre={genre}
            onLatest={() => {
              setGameUrl('/api/preview/' + sessionId);
              setBuildSerial(n => n + 1);
              setErrors([]);
            }}
            onError={handleGameError} isBuilding={isGenerating || running} githubRepoUrl={githubRepoUrl}
            onPushToGitHub={handlePushToGitHub} isPushing={isPushing} hasGithubToken={!!settings.githubToken}
            onForge={() => open('forge')} />
          <ErrorConsole errors={errors} onClear={handleClearErrors}/>
        </>}
        {visited.source && <div className={styles.pane} hidden={studioView !== 'source'}>
          <SourceEditor key={sessionId} sessionId={sessionId} active={studioView === 'source'} busy={running || isGenerating}
            onDirty={setDirty} onForge={() => open('forge')}/>
        </div>}
        {visited.design && <div className={styles.pane} hidden={studioView !== 'design'}>
          <DesignCanvas key={sessionId} sessionId={sessionId} active={studioView === 'design' && !chatOnly}/>
        </div>}
        {visited.scene3d && <div className={styles.pane} hidden={studioView !== 'scene3d'}>
          <Scene3DEditor key={sessionId} sessionId={sessionId} active={studioView === 'scene3d' && !chatOnly}
            onBuild={(_url, buildId) => { handleBuild(buildId); open('preview'); }}/>
        </div>}
      </main>
    </div>
    <SettingsModal initial={settings} open={showSettings} onClose={() => setShowSettings(false)} onSave={handleSettingsSave}/>
  </div>;
}
