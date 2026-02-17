// Parse URL params, fall back to localStorage
const params = new URLSearchParams(window.location.search);
const roomCode = params.get('code');
const username = params.get('username') || localStorage.getItem('mc_username') || '';

if (!roomCode || !username) {
  window.location.href = '/';
}

// DOM elements
const messagesContainer = document.getElementById('messages');
const messageInput = document.getElementById('messageInput');
const sendBtn = document.getElementById('sendBtn');
const roomNameEl = document.getElementById('roomName');
const roomCodeEl = document.getElementById('roomCode');
const copyCodeBtn = document.getElementById('copyCodeBtn');

// Socket connection
const socket = io();

// YouTube player
let ytPlayer = null;
let ytReady = false;
let activePlayer = null; // track which waveform is currently playing
let progressInterval = null;

// Load YouTube IFrame API
const tag = document.createElement('script');
tag.src = 'https://www.youtube.com/iframe_api';
document.head.appendChild(tag);

window.onYouTubeIframeAPIReady = function () {
  ytPlayer = new YT.Player('ytPlayer', {
    height: '1',
    width: '1',
    playerVars: {
      autoplay: 0,
      controls: 0,
      disablekb: 1,
      fs: 0,
      modestbranding: 1,
      origin: window.location.origin
    },
    events: {
      onReady: () => {
        ytReady = true;
        // Add allow="autoplay" to the iframe for HTTP origins
        const iframe = document.querySelector('#ytPlayer iframe');
        if (iframe) {
          iframe.setAttribute('allow', 'autoplay; encrypted-media');
        }
      },
      onStateChange: (e) => {
        if (e.data === YT.PlayerState.ENDED) {
          stopActivePlayer();
        }
      }
    }
  });
};

function stopActivePlayer() {
  if (activePlayer) {
    activePlayer.btn.innerHTML = playSvg();
    activePlayer.btn.classList.remove('playing');
    clearInterval(progressInterval);
    // Reset progress
    if (activePlayer.fill) activePlayer.fill.style.width = '0%';
    activePlayer = null;
  }
}

function togglePlay(videoId, startTime, duration, btn, fill, timeEl) {
  if (!ytReady || !videoId) return;

  // If this button is already playing, pause it
  if (activePlayer && activePlayer.btn === btn) {
    const state = ytPlayer.getPlayerState();
    if (state === YT.PlayerState.PLAYING) {
      ytPlayer.pauseVideo();
      btn.innerHTML = playSvg();
      btn.classList.remove('playing');
      clearInterval(progressInterval);
    } else {
      ytPlayer.playVideo();
      btn.innerHTML = pauseSvg();
      btn.classList.add('playing');
      startProgress(startTime, duration, fill, timeEl);
    }
    return;
  }

  // Stop any other active player
  stopActivePlayer();

  // Start new playback
  activePlayer = { btn, fill, timeEl, startTime, duration };
  btn.innerHTML = pauseSvg();
  btn.classList.add('playing');
  fill.style.width = '0%';

  ytPlayer.loadVideoById({
    videoId: videoId,
    startSeconds: startTime,
    endSeconds: startTime + duration
  });
  ytPlayer.unMute();
  ytPlayer.setVolume(100);

  startProgress(startTime, duration, fill, timeEl);
}

function startProgress(startTime, duration, fill, timeEl) {
  clearInterval(progressInterval);
  progressInterval = setInterval(() => {
    if (!ytPlayer || ytPlayer.getPlayerState() !== YT.PlayerState.PLAYING) return;
    const current = ytPlayer.getCurrentTime() - startTime;
    const pct = Math.min(100, (current / duration) * 100);
    fill.style.width = pct + '%';
    const remaining = Math.max(0, Math.ceil(duration - current));
    const mins = Math.floor(remaining / 60);
    const secs = remaining % 60;
    timeEl.textContent = `${mins}:${secs.toString().padStart(2, '0')}`;
  }, 100);
}

function playSvg() {
  return '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
}

function pauseSvg() {
  return '<svg viewBox="0 0 24 24" width="22" height="22"><path fill="currentColor" d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>';
}

// Generate waveform bars (random heights to mimic voice memo look)
function generateWaveformBars(seed) {
  let bars = '';
  // Use seed to make waveform consistent per message
  let s = seed || 1;
  for (let i = 0; i < 40; i++) {
    s = (s * 9301 + 49297) % 233280;
    const h = 20 + (s % 80); // height between 20% and 100%
    bars += `<div class="wave-bar" style="height:${h}%"></div>`;
  }
  return bars;
}

// Highlight matching words in lyrics
function highlightLyrics(lyricsSnippet, userText) {
  if (!lyricsSnippet || !userText) return escapeHtml(lyricsSnippet || '');

  const queryWords = new Set(
    userText.toLowerCase().replace(/[^\w\s]/g, '').split(/\s+/).filter(w => w.length > 2)
  );

  // Process lyrics line by line, word by word
  return lyricsSnippet.split('\n').map(line => {
    return line.split(/(\s+)/).map(token => {
      const clean = token.toLowerCase().replace(/[^\w]/g, '');
      if (clean.length > 2 && queryWords.has(clean)) {
        return `<strong>${escapeHtml(token)}</strong>`;
      }
      return escapeHtml(token);
    }).join('');
  }).join('\n');
}

// Join room
socket.emit('joinRoom', { code: roomCode, username });

socket.on('roomJoined', ({ code, name }) => {
  roomNameEl.textContent = name;
  roomCodeEl.textContent = code;

  // Save room to localStorage so landing page can show it
  try {
    const rooms = JSON.parse(localStorage.getItem('mc_rooms') || '[]');
    if (!rooms.find(r => r.code === code)) {
      rooms.push({ code, name });
      localStorage.setItem('mc_rooms', JSON.stringify(rooms));
    }
  } catch { /* ignore */ }

  loadHistory();
});

socket.on('error', ({ message }) => {
  alert(message);
  window.location.href = '/';
});

// Copy room code
copyCodeBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(roomCodeEl.textContent);
  copyCodeBtn.textContent = 'Copied!';
  setTimeout(() => { copyCodeBtn.textContent = 'Copy Code'; }, 2000);
});

// Load message history
async function loadHistory() {
  try {
    const res = await fetch(`/api/rooms/${roomCode}/messages`);
    const messages = await res.json();
    messages.forEach(msg => {
      renderMessage({
        username: msg.username,
        text: msg.original_text,
        title: msg.song_title,
        artist: msg.artist,
        albumArt: msg.album_art,
        lyricsSnippet: msg.lyrics_snippet,
        youtubeId: msg.youtube_id,
        startTime: msg.start_time,
        duration: msg.duration,
        timestamp: msg.created_at
      });
    });
    scrollToBottom();
  } catch (e) {
    console.error('Failed to load history:', e);
  }
}

// Render a message bubble
function renderMessage(data) {
  const isMine = data.username === username;
  const wrapper = document.createElement('div');
  wrapper.className = `message-wrapper ${isMine ? 'sent' : 'received'}`;

  const nameLabel = document.createElement('div');
  nameLabel.className = 'msg-username';
  nameLabel.textContent = data.username;

  const bubble = document.createElement('div');
  bubble.className = `bubble ${isMine ? 'sent' : 'received'}`;

  if (data.title) {
    // Music card with song info
    const card = document.createElement('div');
    card.className = 'music-card';

    const cardTop = document.createElement('div');
    cardTop.className = 'music-card-top';

    if (data.albumArt) {
      const img = document.createElement('img');
      img.src = data.albumArt;
      img.alt = 'Album art';
      img.className = 'album-art';
      cardTop.appendChild(img);
    }

    const info = document.createElement('div');
    info.className = 'song-info';
    info.innerHTML = `<div class="song-title">${escapeHtml(data.title)}</div><div class="song-artist">${escapeHtml(data.artist)}</div>`;
    cardTop.appendChild(info);

    card.appendChild(cardTop);

    // Lyrics with highlighted matching words
    if (data.lyricsSnippet) {
      const lyrics = document.createElement('div');
      lyrics.className = 'lyrics-snippet';
      lyrics.innerHTML = highlightLyrics(data.lyricsSnippet, data.text);
      card.appendChild(lyrics);
    }

    bubble.appendChild(card);

    // Waveform player (voice memo style)
    if (data.youtubeId) {
      const wavePlayer = document.createElement('div');
      wavePlayer.className = 'wave-player';

      const playPauseBtn = document.createElement('button');
      playPauseBtn.className = 'wave-play-btn';
      playPauseBtn.innerHTML = playSvg();

      const waveTrack = document.createElement('div');
      waveTrack.className = 'wave-track';

      const waveFill = document.createElement('div');
      waveFill.className = 'wave-fill';

      const waveBars = document.createElement('div');
      waveBars.className = 'wave-bars';
      // Use message id or title hash as seed for consistent waveform
      const seed = (data.id || data.title.length * 137) + (data.startTime || 0);
      waveBars.innerHTML = generateWaveformBars(seed);

      waveTrack.appendChild(waveFill);
      waveTrack.appendChild(waveBars);

      const timeLabel = document.createElement('span');
      timeLabel.className = 'wave-time';
      const dur = Math.ceil(data.duration || 30);
      const mins = Math.floor(dur / 60);
      const secs = dur % 60;
      timeLabel.textContent = `${mins}:${secs.toString().padStart(2, '0')}`;

      playPauseBtn.addEventListener('click', () => {
        togglePlay(data.youtubeId, data.startTime || 0, data.duration || 30, playPauseBtn, waveFill, timeLabel);
      });

      wavePlayer.appendChild(playPauseBtn);
      wavePlayer.appendChild(waveTrack);
      wavePlayer.appendChild(timeLabel);
      bubble.appendChild(wavePlayer);
    }
  } else {
    // No song found — just show text
    const textEl = document.createElement('div');
    textEl.className = 'msg-text';
    textEl.textContent = data.text;
    bubble.appendChild(textEl);
  }

  // Timestamp
  if (data.timestamp) {
    const time = document.createElement('div');
    time.className = 'msg-time';
    const d = new Date(data.timestamp);
    time.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    bubble.appendChild(time);
  }

  wrapper.appendChild(nameLabel);
  wrapper.appendChild(bubble);
  messagesContainer.appendChild(wrapper);
}

// Searching indicator
let searchingEl = null;

socket.on('searching', ({ username: who, text }) => {
  removeSearching();
  searchingEl = document.createElement('div');
  searchingEl.className = 'searching-indicator';
  searchingEl.innerHTML = `<div class="dot-pulse"></div> Finding a song for "${escapeHtml(text)}"...`;
  messagesContainer.appendChild(searchingEl);
  scrollToBottom();
});

function removeSearching() {
  if (searchingEl) {
    searchingEl.remove();
    searchingEl = null;
  }
}

// Receive music message
socket.on('musicMessage', (data) => {
  removeSearching();
  renderMessage(data);
  scrollToBottom();
});

// User join/leave notifications
socket.on('userJoined', ({ username: who }) => {
  addNotification(`${who} joined the room`);
});

socket.on('userLeft', ({ username: who }) => {
  addNotification(`${who} left the room`);
});

function addNotification(text) {
  const el = document.createElement('div');
  el.className = 'notification';
  el.textContent = text;
  messagesContainer.appendChild(el);
  scrollToBottom();
}

// Send message
function sendMessage() {
  const text = messageInput.value.trim();
  if (!text) return;
  socket.emit('sendMessage', { text });
  messageInput.value = '';
  messageInput.focus();
}

sendBtn.addEventListener('click', sendMessage);
messageInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') sendMessage();
});

function scrollToBottom() {
  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

function escapeHtml(str) {
  if (!str) return '';
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// Focus input on load
messageInput.focus();
