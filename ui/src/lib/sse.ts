// Server-sent events over fetch. Native EventSource cannot send the
// Authorization header, so this reads the stream by hand, parses `data:`
// frames as JSON, and reconnects with backoff until unsubscribed.

export function subscribeSse<T>(url: string, onEvent: (evt: T) => void): () => void {
  const controller = new AbortController();
  let stopped = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const headers = (): Record<string, string> => {
    const token = localStorage.getItem('nixre_token');
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  const connect = async () => {
    while (!stopped) {
      let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
      try {
        const res = await fetch(url, { headers: headers(), signal: controller.signal });
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          return;
        }
        if (!res.ok || !res.body) throw new Error(`event stream HTTP ${res.status}`);
        attempt = 0;
        reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done || stopped) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            if (stopped) break;
            const line = buf.slice(0, idx).trim();
            buf = buf.slice(idx + 1);
            if (!line.startsWith('data:')) continue;
            try {
              onEvent(JSON.parse(line.slice(5).trim()) as T);
            } catch {
              /* malformed frame — skip */
            }
          }
        }
        // Clean EOF without explicit unsubscribe: back off before reconnecting.
        attempt += 1;
      } catch {
        // Aborting the fetch throws when we stop; anything else retries.
        if (stopped || controller.signal.aborted) return;
        attempt += 1;
      } finally {
        if (reader) {
          try { await reader.cancel(); } catch { /* ignore */ }
        }
      }
      if (stopped) return;
      await new Promise<void>(resolve => {
        const onAbort = () => {
          if (retryTimer) clearTimeout(retryTimer);
          retryTimer = null;
          resolve();
        };
        controller.signal.addEventListener('abort', onAbort, { once: true });
        retryTimer = setTimeout(() => {
          controller.signal.removeEventListener('abort', onAbort);
          retryTimer = null;
          resolve();
        }, Math.min(5000, 500 * 2 ** Math.min(attempt, 6)));
      });
    }
  };

  void connect();
  return () => {
    stopped = true;
    if (retryTimer) clearTimeout(retryTimer);
    controller.abort();
  };
}
