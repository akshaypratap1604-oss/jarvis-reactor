/**
 * Turns "arijit singh kesariya" into a Spotify track id so the desktop app can be told to PLAY it
 * (`spotify:track:<id>:play`) instead of just showing a search page.
 *
 * Needs a free Spotify developer app (client id + secret) in server/.env: SPOTIFY_CLIENT_ID,
 * SPOTIFY_CLIENT_SECRET. Without them resolveTrack() returns null and the caller falls back to
 * opening the search page. No user login is required: only the public search endpoint is used.
 */
export type SpotifyCreds = { clientId: string; clientSecret: string };
export type Track = { id: string; name: string; artist: string };
type Fetch = typeof fetch;

let cached: { token: string; until: number; key: string } | null = null;

async function token(creds: SpotifyCreds, f: Fetch): Promise<string> {
  const key = `${creds.clientId}:${creds.clientSecret}`;
  if (cached && cached.key === key && cached.until > Date.now() + 30_000) return cached.token;
  const res = await f('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(key).toString('base64')}`,
    },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error(`Spotify token ${res.status}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: json.access_token, until: Date.now() + json.expires_in * 1000, key };
  return json.access_token;
}

export async function resolveTrack(query: string, creds: SpotifyCreds | null, f: Fetch = fetch): Promise<Track | null> {
  const q = query.trim().slice(0, 120);
  if (!creds || !creds.clientId || !creds.clientSecret || !q) return null;
  try {
    const t = await token(creds, f);
    const res = await f(`https://api.spotify.com/v1/search?type=track&limit=5&q=${encodeURIComponent(q)}`, {
      headers: { authorization: `Bearer ${t}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      tracks?: { items?: { id: string; name: string; popularity?: number; artists?: { name: string }[] }[] };
    };
    const items = (json.tracks?.items ?? []).filter((i) => /^[A-Za-z0-9]{22}$/.test(i.id));
    if (!items.length) return null;
    const best = items[0]!; // Spotify's own relevance order beats popularity (which favours remixes)
    return { id: best.id, name: best.name, artist: best.artists?.[0]?.name ?? '' };
  } catch {
    return null;
  }
}
