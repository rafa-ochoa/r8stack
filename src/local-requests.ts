// Browser checks may only reach the page's own origin and inline resources.
// The origin is compared exactly: http://127.0.0.1:5321 must not admit
// http://127.0.0.1:53210 or http://127.0.0.1:5321.example.com.
export function isLocalRequest(target: string, origin: string | null): boolean {
  if (target.startsWith('file:') || target.startsWith('data:') || target.startsWith('blob:')) return true;
  if (origin === null) return false;
  try {
    return new URL(target).origin === origin;
  } catch {
    return false;
  }
}

// Every browser context r8stack opens goes through this: requests that are not
// the page's own origin (or file:, data:, blob:) are aborted. One rule for all
// checkers, so a new checker cannot forget it.
//
// A route only sees the first request of a redirect chain; the browser follows
// a redirect on its own. So an allowed request is fetched here without
// following redirects, and a redirect to another origin is aborted; one that
// stays on the origin is handed back to the browser, whose next request comes
// through this route again. `inject` lets a checker answer a request itself
// (failure injection) before it is fetched.
export async function keepToOrigin(context: any, pageUrl: string, inject?: (url: string) => { status: number; body: string } | null): Promise<void> {
  const origin = pageUrl.startsWith('file:') ? null : new URL(pageUrl).origin;
  await context.route('**/*', async (route: any) => {
    const url: string = route.request().url();
    if (!isLocalRequest(url, origin)) return route.abort();
    const injected = inject?.(url) ?? null;
    if (injected !== null) return route.fulfill({ status: injected.status, contentType: 'application/json', body: injected.body });
    if (!/^https?:/.test(url)) return route.continue();
    let response: any;
    try {
      response = await route.fetch({ maxRedirects: 0 });
    } catch {
      return route.abort();
    }
    const location = response.headers()['location'];
    if (response.status() >= 300 && response.status() < 400 && location !== undefined) {
      let target: string;
      try { target = new URL(location, url).href; } catch { return route.abort(); }
      if (!isLocalRequest(target, origin)) return route.abort();
    }
    return route.fulfill({ response });
  });
}

// A browser context for a check: the network rule above, and no service
// workers, whose requests would bypass routing.
export async function openLocalContext(browser: any, pageUrl: string, options: Record<string, unknown>, inject?: (url: string) => { status: number; body: string } | null): Promise<any> {
  const context = await browser.newContext({ ...options, serviceWorkers: 'block' });
  await keepToOrigin(context, pageUrl, inject);
  return context;
}
