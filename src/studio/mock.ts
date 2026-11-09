/**
 * Mock data for the Studio shell (Progress, Instagram, Video Studio, Planner...). Replaced by real data once the
 * Instagram Graph API token, broker API etc. are connected. TOP_REELS are the owner's real numbers from the reel
 * insights screenshots (Sep 23 - Oct 16, 2026); everything else is an example.
 */
export type Platform = { id: string; name: string; value: number; unit: string; today: number; goal: number; note?: string };

export const PLATFORMS: Platform[] = [
  { id: 'instagram', name: 'Instagram (5 pages)', value: 29_800, unit: 'followers', today: 0, goal: 100_000 },
  { id: 'trading', name: 'Trading', value: 0, unit: 'paper P&L (₹)', today: 0, goal: 0, note: 'PAPER MODE' },
  { id: 'youtube', name: 'YouTube Shorts', value: 0, unit: 'subscribers', today: 0, goal: 10_000 },
  { id: 'facebook', name: 'Facebook Reels', value: 0, unit: 'followers', today: 0, goal: 5_000 },
];

/** Followers by day (example curve shaped like the real page: one viral spike, then a long tail). */
export const GROWTH = [0, 120, 260, 300, 340, 2_100, 9_800, 16_400, 20_200, 22_600, 24_100, 25_300, 26_200, 27_000, 27_600, 28_100, 28_500, 28_900, 29_200, 29_400, 29_600, 29_800];

export const GOALS = [
  { text: 'Instagram: 100K followers across 5 pages', due: 'set by owner', pct: 30 },
  { text: 'Post 2-5 reels/day per page with approval', due: 'ongoing', pct: 20 },
  { text: 'Paper trading 1-2 months before any live order', due: 'not started', pct: 0 },
];

export const MILESTONES = [
  { when: 'Oct 2026', text: 'New page crossed 29.8K followers in 27 days' },
  { when: 'Oct 2026', text: 'Guitar girl reel: 6.76M views, 23K follows' },
  { when: 'Nov 2026', text: 'Model router, kill switch and approval queue live in Jarvis' },
];

export const NEXT_ACTIONS = ['Connect the Instagram Graph API token', 'Set real goals (number + deadline) for each platform', 'Start the "0% Autotune, 100% Talent" series with permission-based clips'];

export type Reel = { title: string; views: number; avgWatch: number; likes: number; comments: number; shares: number; saves: number; follows: number };
/** Real numbers (owner's reel insights). */
export const TOP_REELS: Reel[] = [
  { title: 'Guitar girl, "0% Autotune 100% Talent"', views: 6_763_034, avgWatch: 44, likes: 336_000, comments: 3_900, shares: 41_200, saves: 22_800, follows: 23_086 },
  { title: 'Young singer, "the" word song', views: 1_532_996, avgWatch: 49, likes: 228_000, comments: 251, shares: 6_100, saves: 14_700, follows: 815 },
  { title: 'Dad + daughter studio', views: 487_489, avgWatch: 30, likes: 36_300, comments: 702, shares: 2_400, saves: 1_800, follows: 2_770 },
  { title: 'Judge reaction, "0% Autotune 100% Talent"', views: 420_039, avgWatch: 36, likes: 31_100, comments: 196, shares: 1_800, saves: 2_300, follows: 1_251 },
];

export const PAGES = [
  { name: 'Page 1 (live)', followers: 29_800, today: 0, reach7d: null as number | null, postsToday: 2 },
  { name: 'Page 2', followers: 0, today: 0, reach7d: null, postsToday: 0 },
  { name: 'Page 3', followers: 0, today: 0, reach7d: null, postsToday: 0 },
  { name: 'Page 4', followers: 0, today: 0, reach7d: null, postsToday: 0 },
  { name: 'Page 5', followers: 0, today: 0, reach7d: null, postsToday: 0 },
];

export type License = 'PERMITTED' | 'CC-CREDIT' | 'ROYALTY-FREE';
export const MEDIA_BIN: { name: string; type: 'video' | 'photo' | 'audio'; license: License }[] = [
  { name: 'indie-singer-clip.mp4', type: 'video', license: 'PERMITTED' },
  { name: 'artist-photo-commons.jpg', type: 'photo', license: 'CC-CREDIT' },
  { name: 'lofi-beat-01.mp3', type: 'audio', license: 'ROYALTY-FREE' },
  { name: 'crowd-reaction.mp4', type: 'video', license: 'PERMITTED' },
];

export const TEMPLATES = [
  { id: 'A', name: 'Photo + Hook + Clip' },
  { id: 'B', name: 'Artist story' },
  { id: 'C', name: 'Top 10' },
  { id: 'D', name: 'Lyrics meaning' },
  { id: 'E', name: 'Music trivia' },
];

export const PLANNER_COLUMNS = ['Idea', 'Script / Hook', 'Edit', 'Approval', 'Scheduled', 'Posted'] as const;
export const PLANNER_CARDS: { col: (typeof PLANNER_COLUMNS)[number]; page: string; title: string }[] = [
  { col: 'Idea', page: 'Page 1', title: 'Street violinist, no autotune' },
  { col: 'Idea', page: 'Page 2', title: 'Top 10 one-take vocals' },
  { col: 'Script / Hook', page: 'Page 1', title: 'At 13, she stunned the judges...' },
  { col: 'Edit', page: 'Page 3', title: 'Artist story: indie guitarist' },
  { col: 'Approval', page: 'Page 1', title: 'Dad + daughter duet (permission saved)' },
  { col: 'Scheduled', page: 'Page 1', title: 'Real talent #3' },
  { col: 'Posted', page: 'Page 1', title: 'Guitar girl, 0% Autotune' },
];

/** US posting windows (Eastern time) from the master plan. */
export const US_SLOTS = [
  { label: 'US morning', etHour: 7 },
  { label: 'US lunch', etHour: 12 },
  { label: 'US evening', etHour: 19 },
];
