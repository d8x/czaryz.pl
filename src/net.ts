/** fetch that retries network errors and 5xx/429 answers (GitHub Pages returns brief 503s after a deploy). */
export async function fetchRetry(url: string, tries = 4): Promise<Response> {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url);
      if (i >= tries || (r.status < 500 && r.status !== 429)) return r;
    } catch (e) {
      if (i >= tries) throw e;
    }
    await new Promise((ok) => setTimeout(ok, 400 * 2 ** (i - 1)));
  }
}
