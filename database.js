const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'chat.db'));

// Enable WAL mode for better concurrent read performance
db.pragma('journal_mode = WAL');

// Create tables
db.exec(`
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    original_text TEXT NOT NULL,
    song_title TEXT,
    artist TEXT,
    album_art TEXT,
    lyrics_snippet TEXT,
    youtube_id TEXT,
    start_time REAL DEFAULT 0,
    duration REAL DEFAULT 30,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (room_id) REFERENCES rooms(id)
  );
`);

// Prepared statements
const insertRoom = db.prepare('INSERT INTO rooms (code, name) VALUES (?, ?)');
const findRoomByCode = db.prepare('SELECT * FROM rooms WHERE code = ?');
const insertMessage = db.prepare(`
  INSERT INTO messages (room_id, username, original_text, song_title, artist, album_art, lyrics_snippet, youtube_id, start_time, duration)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);
const getMessages = db.prepare('SELECT * FROM messages WHERE room_id = ? ORDER BY created_at ASC');

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function createRoom(name) {
  let code;
  // Retry if code collision (unlikely)
  for (let i = 0; i < 5; i++) {
    code = generateCode();
    try {
      insertRoom.run(code, name);
      return { code, name };
    } catch (e) {
      if (!e.message.includes('UNIQUE')) throw e;
    }
  }
  throw new Error('Failed to generate unique room code');
}

function getRoomByCode(code) {
  return findRoomByCode.get(code.toUpperCase());
}

function saveMessage(roomId, username, text, songData) {
  const result = insertMessage.run(
    roomId,
    username,
    text,
    songData.title || null,
    songData.artist || null,
    songData.albumArt || null,
    songData.lyricsSnippet || null,
    songData.youtubeId || null,
    songData.startTime || 0,
    songData.duration || 30
  );
  return result.lastInsertRowid;
}

function getMessagesByRoom(roomId) {
  return getMessages.all(roomId);
}

function getRoomsWithLastMessage(codes) {
  if (!codes || codes.length === 0) return [];
  const placeholders = codes.map(() => '?').join(',');
  const stmt = db.prepare(`
    SELECT r.code, r.name, r.created_at,
           m.username AS last_username,
           m.original_text AS last_text,
           m.song_title AS last_song_title,
           m.created_at AS last_message_at
    FROM rooms r
    LEFT JOIN messages m ON m.id = (
      SELECT m2.id FROM messages m2
      WHERE m2.room_id = r.id
      ORDER BY m2.created_at DESC LIMIT 1
    )
    WHERE r.code IN (${placeholders})
    ORDER BY COALESCE(m.created_at, r.created_at) DESC
  `);
  return stmt.all(...codes);
}

module.exports = { createRoom, getRoomByCode, saveMessage, getMessagesByRoom, getRoomsWithLastMessage };
