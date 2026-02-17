require('dotenv').config();
const cheerio = require('cheerio');

const GENIUS_TOKEN = process.env.GENIUS_TOKEN;
const SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const SPOTIFY_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;

let spotifyToken = null;
let spotifyTokenExpiry = 0;

async function getSpotifyToken() {
  if (spotifyToken && Date.now() < spotifyTokenExpiry) return spotifyToken;

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Authorization': 'Basic ' + Buffer.from(SPOTIFY_CLIENT_ID + ':' + SPOTIFY_CLIENT_SECRET).toString('base64')
    },
    body: 'grant_type=client_credentials'
  });

  const data = await res.json();
  spotifyToken = data.access_token;
  spotifyTokenExpiry = Date.now() + (data.expires_in - 60) * 1000;
  return spotifyToken;
}

async function searchGenius(query) {
  const res = await fetch(`https://api.genius.com/search?q=${encodeURIComponent(query)}`, {
    headers: { 'Authorization': `Bearer ${GENIUS_TOKEN}` }
  });
  const data = await res.json();
  const hits = data.response.hits;
  if (!hits || hits.length === 0) return [];

  return hits.slice(0, 5).map(hit => ({
    title: hit.result.title,
    artist: hit.result.primary_artist.name,
    lyricsUrl: hit.result.url,
    thumbnail: hit.result.song_art_image_thumbnail_url
  }));
}

async function scrapeLyrics(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
  });
  const html = await res.text();
  const $ = cheerio.load(html);

  let lyrics = '';
  $('[data-lyrics-container="true"]').each((i, el) => {
    // Add spaces around inline elements to prevent word merging
    $(el).find('span, a, i, b, em, strong').each((_, child) => {
      $(child).prepend(' ').append(' ');
    });
    // Replace <br> with newlines before extracting text
    $(el).find('br').replaceWith('\n');
    lyrics += $(el).text() + '\n';
  });

  // Clean up: remove section headers like [Verse 1], [Chorus], etc.
  lyrics = lyrics.replace(/\[.*?\]/g, '');
  // Remove lines that look like metadata (Contributors, Translations, etc.)
  lyrics = lyrics.split('\n')
    .filter(line => {
      const trimmed = line.trim();
      if (!trimmed) return false;
      if (/^\d+\s*Contributors/i.test(trimmed)) return false;
      if (/^Translations/i.test(trimmed)) return false;
      if (/Lyrics$/i.test(trimmed) && trimmed.length > 50) return false;
      if (/Read More$/i.test(trimmed)) return false;
      return true;
    })
    .map(line => line.replace(/\s+/g, ' ').trim())
    .join('\n')
    .trim();

  return lyrics;
}

function findBestChunk(lyrics, query) {
  const lines = lyrics.split('\n').filter(l => l.trim().length > 0);
  if (lines.length === 0) return { snippet: '', position: 0, totalLines: 1 };

  const queryWords = new Set(query.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).filter(w => w.length > 2));
  let bestScore = -1;
  let bestChunk = '';
  let bestPos = 0;

  // Sliding window of 2-4 lines
  for (let size = 2; size <= Math.min(4, lines.length); size++) {
    for (let i = 0; i <= lines.length - size; i++) {
      const chunk = lines.slice(i, i + size);
      const chunkText = chunk.join(' ').toLowerCase().replace(/[^\w\s]/g, '');
      const chunkWords = new Set(chunkText.split(/\s+/));

      let score = 0;
      for (const word of queryWords) {
        if (chunkWords.has(word)) score++;
      }
      // Bonus for consecutive word matches
      const queryStr = query.toLowerCase().replace(/[^\w\s]/g, '');
      if (chunkText.includes(queryStr)) score += 10;

      if (score > bestScore) {
        bestScore = score;
        bestChunk = chunk.join('\n');
        bestPos = i;
      }
    }
  }

  // Fallback: if no good match, pick first 3 lines
  if (bestScore <= 0) {
    bestChunk = lines.slice(0, Math.min(3, lines.length)).join('\n');
    bestPos = 0;
  }

  return { snippet: bestChunk, position: bestPos, totalLines: lines.length, score: bestScore };
}

async function getSpotifyInfo(title, artist) {
  try {
    const token = await getSpotifyToken();
    const q = encodeURIComponent(`track:${title} artist:${artist}`);
    const res = await fetch(`https://api.spotify.com/v1/search?q=${q}&type=track&limit=1`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await res.json();
    const track = data.tracks?.items?.[0];
    if (!track) return { albumArt: null, durationMs: null };

    return {
      albumArt: track.album.images[0]?.url || null,
      durationMs: track.duration_ms
    };
  } catch (e) {
    console.error('Spotify error:', e.message);
    return { albumArt: null, durationMs: null };
  }
}

async function searchYouTube(title, artist) {
  try {
    const query = encodeURIComponent(`${title} ${artist} official audio`);
    const res = await fetch(`https://www.youtube.com/results?search_query=${query}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
    });
    const html = await res.text();
    // Extract video IDs from the page
    const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    return match ? match[1] : null;
  } catch (e) {
    console.error('YouTube search error:', e.message);
    return null;
  }
}

async function fetchSyncedLyrics(title, artist) {
  try {
    const url = `https://lrclib.net/api/get?track_name=${encodeURIComponent(title)}&artist_name=${encodeURIComponent(artist)}`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'liveweb-hw3/1.0' }
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.syncedLyrics || null;
  } catch (e) {
    console.error('LRCLIB error:', e.message);
    return null;
  }
}

function findTimestampFromLRC(syncedLyrics, queryText, geniusSnippet) {
  // Parse LRC lines: [mm:ss.xx] text
  const lrcLines = [];
  for (const line of syncedLyrics.split('\n')) {
    const match = line.match(/^\[(\d+):(\d+\.\d+)\]\s*(.*)/);
    if (match) {
      const timestamp = parseInt(match[1]) * 60 + parseFloat(match[2]);
      const text = match[3].trim();
      if (text.length > 0) {
        lrcLines.push({ timestamp, text });
      }
    }
  }
  if (lrcLines.length === 0) return null;

  const normalize = (s) => s.toLowerCase().replace(/[^\w\s]/g, '').replace(/\s+/g, ' ').trim();

  // Use Genius snippet as the primary matching source (it's actual lyrics),
  // plus the raw user query for substring bonus
  const snippetWords = geniusSnippet
    ? normalize(geniusSnippet).split(' ').filter(w => w.length > 1)
    : [];
  const queryWords = normalize(queryText).split(' ').filter(w => w.length > 1);
  // Combine both sources, deduplicated
  const allSearchWords = new Set([...snippetWords, ...queryWords]);

  // Build bigrams from the query for phrase matching
  const queryBigrams = [];
  for (let i = 0; i < queryWords.length - 1; i++) {
    queryBigrams.push(queryWords[i] + ' ' + queryWords[i + 1]);
  }

  const queryStr = normalize(queryText);
  const snippetStr = geniusSnippet ? normalize(geniusSnippet) : '';

  let bestScore = -1;
  let bestStartTime = 0;
  let bestSnippet = '';
  let bestEndIdx = 0;

  // Sliding window of 2-6 lines (some LRC files have very short lines)
  const maxWindow = Math.min(6, lrcLines.length);
  for (let size = 2; size <= maxWindow; size++) {
    for (let i = 0; i <= lrcLines.length - size; i++) {
      const chunk = lrcLines.slice(i, i + size);
      const chunkText = normalize(chunk.map(l => l.text).join(' '));
      const chunkWords = new Set(chunkText.split(' '));

      let score = 0;

      // Word overlap with combined search terms
      for (const word of allSearchWords) {
        if (chunkWords.has(word)) score++;
      }

      // Bigram bonus: consecutive words from query found in chunk
      for (const bigram of queryBigrams) {
        if (chunkText.includes(bigram)) score += 3;
      }

      // Exact query substring match (strong signal)
      if (chunkText.includes(queryStr)) score += 15;

      // Genius snippet substring match (strongest signal — these are known-correct lyrics)
      if (snippetStr && chunkText.includes(snippetStr)) score += 20;

      // Partial snippet line matches: check each Genius line against the chunk
      if (geniusSnippet) {
        const snippetLines = geniusSnippet.split('\n').map(normalize).filter(l => l.length > 3);
        for (const sLine of snippetLines) {
          if (chunkText.includes(sLine)) score += 5;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestStartTime = chunk[0].timestamp;
        bestSnippet = chunk.map(l => l.text).join('\n');
        bestEndIdx = i + size;
      }
    }
  }

  if (bestScore <= 0) return null;

  // Pass 2: Narrow down to just the lines that match the user's query
  // so playback only covers the "bold" text, not the full chunk
  const bestChunkStart = bestEndIdx - (bestSnippet.split('\n').length);
  const bestChunkEnd = bestEndIdx;
  const searchRegion = lrcLines.slice(
    Math.max(0, bestChunkStart),
    Math.min(lrcLines.length, bestChunkEnd)
  );

  let tightStart = bestStartTime;
  let tightEndIdx = bestEndIdx;
  let tightSnippet = bestSnippet;

  if (searchRegion.length > 1) {
    // Score each individual line against the user query
    const linescores = searchRegion.map((line, idx) => {
      const lineText = normalize(line.text);
      const lineWords = new Set(lineText.split(' '));
      let s = 0;
      for (const w of queryWords) {
        if (lineWords.has(w)) s++;
      }
      if (lineText.includes(queryStr)) s += 15;
      for (const bigram of queryBigrams) {
        if (lineText.includes(bigram)) s += 3;
      }
      return { score: s, idx: bestChunkStart + idx };
    });

    // Find the best consecutive 1-2 lines
    let narrowBest = -1;
    let narrowStart = 0;
    let narrowSize = 1;

    for (let sz = 1; sz <= Math.min(2, linescores.length); sz++) {
      for (let i = 0; i <= linescores.length - sz; i++) {
        const total = linescores.slice(i, i + sz).reduce((a, b) => a + b.score, 0);
        if (total > narrowBest) {
          narrowBest = total;
          narrowStart = linescores[i].idx;
          narrowSize = sz;
        }
      }
    }

    if (narrowBest > 0) {
      tightStart = lrcLines[narrowStart].timestamp;
      tightEndIdx = narrowStart + narrowSize;
      tightSnippet = lrcLines.slice(narrowStart, tightEndIdx).map(l => l.text).join('\n');
    }
  }

  // Duration: from first matching line to the next line after (+ small buffer)
  const endTime = tightEndIdx < lrcLines.length
    ? lrcLines[tightEndIdx].timestamp + 1
    : tightStart + 10;
  const duration = Math.max(4, Math.min(15, endTime - tightStart));

  return { startTime: Math.floor(tightStart), duration: Math.ceil(duration), snippet: tightSnippet };
}

function estimateTimestamp(position, totalLines, durationMs) {
  if (!durationMs) return { startTime: 30, duration: 30 };

  const durationSec = durationMs / 1000;
  // Skip intro (first 10%) and outro (last 10%)
  const effectiveStart = durationSec * 0.1;
  const effectiveDuration = durationSec * 0.8;
  const ratio = position / Math.max(totalLines, 1);
  const startTime = Math.floor(effectiveStart + ratio * effectiveDuration);
  const clipDuration = Math.min(30, durationSec - startTime);

  return { startTime, duration: clipDuration };
}

async function findMusic(text) {
  try {
    // Step 1: Search Genius — get multiple candidates
    const geniusResults = await searchGenius(text);
    if (geniusResults.length === 0) {
      return { title: null, artist: null, albumArt: null, lyricsSnippet: null, youtubeId: null, startTime: 0, duration: 30 };
    }

    // Step 2: Scrape lyrics for top candidates in parallel, score each
    const candidates = await Promise.all(
      geniusResults.slice(0, 3).map(async (result) => {
        try {
          const lyrics = await scrapeLyrics(result.lyricsUrl);
          const chunk = findBestChunk(lyrics, text);
          return { result, lyrics, chunk };
        } catch (e) {
          return { result, lyrics: '', chunk: { snippet: '', position: 0, totalLines: 1, score: -1 } };
        }
      })
    );

    // Step 3: Pick the candidate with the best lyric match
    candidates.sort((a, b) => b.chunk.score - a.chunk.score);
    const best = candidates[0];

    // If no candidate's lyrics actually contain the query words, don't return a song
    if (best.chunk.score <= 0) {
      return { title: null, artist: null, albumArt: null, lyricsSnippet: null, youtubeId: null, startTime: 0, duration: 30 };
    }

    const { result: geniusResult, chunk: { snippet, position, totalLines } } = best;

    // Step 4, 5, & LRCLIB in parallel
    const [spotifyInfo, youtubeId, syncedLyrics] = await Promise.all([
      getSpotifyInfo(geniusResult.title, geniusResult.artist),
      searchYouTube(geniusResult.title, geniusResult.artist),
      fetchSyncedLyrics(geniusResult.title, geniusResult.artist)
    ]);

    // Step 6: Use synced lyrics if available, otherwise fall back to estimation
    let startTime, duration, lyricsSnippet;

    if (syncedLyrics) {
      const lrcResult = findTimestampFromLRC(syncedLyrics, text, snippet);
      if (lrcResult) {
        startTime = lrcResult.startTime;
        duration = lrcResult.duration;
        lyricsSnippet = lrcResult.snippet;
      }
    }

    if (lyricsSnippet === undefined) {
      // Fallback to Genius lyrics + estimation
      const estimated = estimateTimestamp(position, totalLines, spotifyInfo.durationMs);
      startTime = estimated.startTime;
      duration = estimated.duration;
      lyricsSnippet = snippet;
    }

    return {
      title: geniusResult.title,
      artist: geniusResult.artist,
      albumArt: spotifyInfo.albumArt || geniusResult.thumbnail,
      lyricsSnippet,
      youtubeId,
      startTime,
      duration
    };
  } catch (e) {
    console.error('findMusic error:', e.message);
    return { title: null, artist: null, albumArt: null, lyricsSnippet: null, youtubeId: null, startTime: 0, duration: 30 };
  }
}

module.exports = { findMusic };
