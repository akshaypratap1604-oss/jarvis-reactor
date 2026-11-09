/**
 * Key-less song lookup, so "alan walker ka song play kar" works without any API key.
 *  - YouTube: the public results page is fetched and the first video id is read from it.
 *  - Spotify: a web search for "<song> site:open.spotify.com/track" gives the first track id,
 *    which the desktop app can play with `spotify:track:<id>:play`.
 * Everything is best effort: any failure returns null and the caller falls back to a search page.
 */
type Fetch = typeof fetch;

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const ID22 = /^[A-Za-z0-9]{22}$/;
const ID11 = /^[A-Za-z0-9_-]{11}$/;

export async function findYoutubeVideo(query: string, f: Fetch = fetch): Promise<{ id: string } | null> {
  const q = query.trim().slice(0, 120);
  if (!q) return null;
  try {
    const res = await f(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&hl=en`, {
      headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', cookie: 'CONSENT=YES+1' },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    // Real videos only (not ads, shorts shelves or playlists): the first videoRenderer.
    const m = /"videoRenderer":\{"videoId":"([A-Za-z0-9_-]{11})"/.exec(html);
    return m && ID11.test(m[1]!) ? { id: m[1]! } : null;
  } catch {
    return null;
  }
}

export async function findSpotifyTrackKeyless(query: string, f: Fetch = fetch): Promise<{ id: string } | null> {
  const q = query.trim().slice(0, 120);
  if (!q) return null;
  try {
    const res = await f(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(`${q} site:open.spotify.com/track`)}`, {
      headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' },
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const m = /open\.spotify\.com(?:%2F|\/)(?:intl-[a-z]+(?:%2F|\/))?track(?:%2F|\/)([A-Za-z0-9]{22})/i.exec(html);
    return m && ID22.test(m[1]!) ? { id: m[1]! } : null;
  } catch {
    return null;
  }
}
