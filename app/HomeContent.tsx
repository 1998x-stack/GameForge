'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import SettingsModal, { type AppSettings } from '@/components/SettingsModal';
import ErrorConsole, { type GameError } from '@/components/ErrorConsole';
import ChatPanel, { type ChatMessage, type TodoUpdate } from '@/components/ChatPanel';
import Projects from '@/components/Projects';
import ForgePanel from '@/components/ForgePanel';
import GamePreview from '@/components/GamePreview';
import DesignCanvas from '@/components/DesignCanvas';
import Scene3DEditor from '@/components/Scene3DEditor';
import { Loader2 } from 'lucide-react';
import { CONFIG } from '@/lib/config';

const STORAGE_KEY = 'ai-game-settings';

const defaultSettings: AppSettings = {
  provider: 'DeepSeek',
  apiKey: '',
  model: CONFIG.providers.deepseek.defaultModel,
  baseUrl: CONFIG.providers.deepseek.defaultBaseUrl,
  githubToken: '',
};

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
  const [settings, setSettings] = useState<AppSettings>(defaultSettings);
  const [showSettings, setShowSettings] = useState(false);
  const [leftWidth, setLeftWidth] = useState(40);
  const [mobileView, setMobileView] = useState<'chat' | 'game'>('chat');
  const [studioView, setStudioView] = useState<'preview' | 'design' | 'scene3d' | 'forge'>('preview');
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
        if (view === 'design' || view === 'scene3d' || view === 'forge') {
          setStudioView(view);
          setMobileView('game');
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

  // Load settings from localStorage on mount
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AppSettings>;
        setSettings((prev) => ({ ...prev, ...parsed }));
      }
    } catch {
      setShowSettings(true);
    }
  }, []);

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
    async (content: string) => {
      if (isGenerating) return;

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
            config: settings,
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
        const errMsg: ChatMessage = {
          role: 'agent',
          content: `Network error: ${err instanceof Error ? err.message : 'Request failed'}`,
        };
        setMessages((prev) => [...prev, errMsg]);
      } finally {
        if (activeRequestRef.current === controller) activeRequestRef.current = null;
        setIsGenerating(false);
      }
    },
    [sessionId, settings, isGenerating]
  );

  const handleBuild = useCallback(() => {
    setGameUrl('/api/preview/' + sessionId + '?t=' + Date.now());
    setBuildSerial(value => value + 1);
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
    if (!settings.githubToken || !gameUrl) return;
    setIsPushing(true);
    handleSendMessage(
      'Please push the current game to GitHub using the github_push tool. Make it a public repository.'
    );
  }, [settings.githubToken, gameUrl, handleSendMessage]);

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
    const check = () => setIsMobile(window.innerWidth < 768);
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

  return (
    <div className="h-screen w-screen overflow-hidden flex">
      {/* Mobile toggle tabs */}
      {isMobile && (
        <div className="fixed top-0 left-0 right-0 z-30 flex border-b border-panel-border bg-panel-bg">
          <button
            onClick={() => setMobileView('chat')}
            className={`flex-1 py-2 text-xs font-medium transition-colors ${
              mobileView === 'chat'
                ? 'text-panel-accent border-b-2 border-panel-accent'
                : 'text-panel-muted'
            }`}
          >
            Chat
          </button>
          <button
            onClick={() => setMobileView('game')}
            className={`flex-1 py-2 text-xs font-medium transition-colors ${
              mobileView === 'game'
                ? 'text-panel-accent border-b-2 border-panel-accent'
                : 'text-panel-muted'
            }`}
          >
            Game
          </button>
        </div>
      )}

      {/* Left panel - Chat */}
      <div
        className={`flex flex-col ${
          isMobile
            ? `${mobileView === 'chat' ? 'flex-1 pt-10' : 'hidden'}`
            : ''
        }`}
        style={
          !isMobile
            ? { width: `${leftWidth}%`, minWidth: 350, maxWidth: 600 }
            : undefined
        }
      >
        <ChatPanel
          messages={messages}
          onSend={handleSendMessage}
          onOpenSettings={() => setShowSettings(true)}
          onNewGame={() => { if (!isGenerating) window.location.assign('/'); }}
          isGenerating={isGenerating || running}
          sessionId={sessionId}
          todoUpdate={todoUpdate}
        />
      </div>

      {/* Resizable divider (desktop only) */}
      {!isMobile && (
        <div
          onMouseDown={handleMouseDown}
          className="w-[4px] cursor-col-resize bg-panel-border hover:bg-panel-accent/70 active:bg-panel-accent hover:shadow-[0_0_12px_-2px_rgba(233,69,96,0.4)] transition-all duration-200 shrink-0 relative z-10"
        />
      )}

      {/* Right panel - Game Preview + ErrorConsole */}
      <div
        className={`flex flex-col flex-1 min-w-0 ${
          isMobile
            ? `${mobileView === 'game' ? 'flex-1 pt-10' : 'hidden'}`
            : ''
        }`}
      >
        <div className="flex shrink-0 overflow-x-auto whitespace-nowrap border-b border-panel-border bg-panel-bg" role="tablist" aria-label="Studio workspace views">
          <button type="button" role="tab" aria-selected={studioView === 'forge'}
            onClick={() => setStudioView('forge')}
            className={`px-4 py-2 text-xs font-semibold ${studioView === 'forge' ? 'border-b-2 border-emerald-300 text-emerald-300' : 'text-emerald-200'}`}>
            Forge{running ? ' ●' : ''}
          </button>
          <button type="button" role="tab" aria-selected={studioView === 'preview'}
            onClick={() => setStudioView('preview')}
            className={`px-4 py-2 text-xs font-medium ${studioView === 'preview' ? 'border-b-2 border-panel-accent text-panel-accent' : 'text-panel-muted'}`}>
            Game Preview
          </button>
          <button type="button" role="tab" aria-selected={studioView === 'design'}
            onClick={() => setStudioView('design')}
            className={`px-4 py-2 text-xs font-medium ${studioView === 'design' ? 'border-b-2 border-panel-accent text-panel-accent' : 'text-panel-muted'}`}>
            Design Canvas
          </button>
          <button type="button" role="tab" aria-selected={studioView === 'scene3d'}
            onClick={() => setStudioView('scene3d')}
            className={`px-4 py-2 text-xs font-medium ${studioView === 'scene3d' ? 'border-b-2 border-panel-accent text-panel-accent' : 'text-panel-muted'}`}>
            Three.js 3D
          </button>
        </div>
        <ForgePanel sessionId={sessionId} title={title} settings={settings} active={studioView === 'forge'}
          onSettings={() => setShowSettings(true)} onRunning={setRunning} onBuild={handleBuild}
          chatBusy={isGenerating} />
        <div className={`flex-1 min-h-0 ${studioView === 'preview' ? '' : 'hidden'}`}>
          <GamePreview
            sessionId={sessionId}
            buildSerial={buildSerial}
            gameUrl={gameUrl}
            onError={handleGameError}
            isBuilding={isGenerating}
            githubRepoUrl={githubRepoUrl}
            onPushToGitHub={handlePushToGitHub}
            isPushing={isPushing}
            hasGithubToken={!!settings.githubToken}
            onOpenSettings={() => setShowSettings(true)}
          />
        </div>
        <div className={`flex-1 min-h-0 ${studioView === 'design' ? '' : 'hidden'}`}>
          {sessionId && <DesignCanvas sessionId={sessionId} />}
        </div>
        <div className={`flex-1 min-h-0 ${studioView === 'scene3d' ? '' : 'hidden'}`}>
          {sessionId && <Scene3DEditor key={sessionId} sessionId={sessionId}
            onBuild={(url) => { setGameUrl(url); setBuildSerial(value => value + 1); setStudioView('preview'); }} />}
        </div>

        <ErrorConsole errors={errors} onClear={handleClearErrors} />
      </div>

      {/* Settings Modal */}
      <SettingsModal
        open={showSettings}
        onClose={() => setShowSettings(false)}
        onSave={handleSettingsSave}
      />
    </div>
  );
}
