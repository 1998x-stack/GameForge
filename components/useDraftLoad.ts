'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLanguage } from './Language';

/** A late load must never replace a newer edit, even after a Fast Refresh. */
export function useDraftLoad<T>(
  url: string, draft: unknown, accept: (data: T, version?: string) => void, message: (text: string) => void,
) {
  const t = useLanguage();
  const loaded = useRef('');
  const current = useRef({ draft, accept, message, t });
  const request = useRef<AbortController>();
  const [loading, setLoading] = useState(false);
  useLayoutEffect(() => { current.current = { draft, accept, message, t }; });

  const load = useCallback(async (version?: string) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const before = current.current.draft;
    const timeout = window.setTimeout(() => controller.abort('timeout'), 20000);
    setLoading(true);
    current.current.message('');
    try {
      const res = await fetch(url + (version ? '?build=' + encodeURIComponent(version) : ''), {
        signal: controller.signal, cache: 'no-store',
      });
      if (!res.ok) throw new Error('Load failed');
      const data: T = await res.json();
      if (controller.signal.aborted) return;
      const ui = current.current;
      if (ui.draft !== before) {
        ui.message(ui.t('Kept your newer edits. Reload skipped.', '已保留新修改，取消了本次重载。'));
        return;
      }
      ui.accept(data, version);
      loaded.current = url;
    } catch {
      const ui = current.current;
      if (request.current === controller) {
        ui.message(ui.t('Could not load the saved file. Please retry.', '无法读取保存的文件，请重试。'));
      }
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) { request.current = undefined; setLoading(false); }
    }
  }, [url]);

  useEffect(() => {
    // Strict Mode and Fast Refresh can re-run the effect without a mount.
    if (loaded.current !== url) void load();
    else setLoading(false);
    return () => {
      const pending = request.current;
      request.current = undefined;
      pending?.abort();
    };
  }, [load, url]);
  return { load, loading };
}
