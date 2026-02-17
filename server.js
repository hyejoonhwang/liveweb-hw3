require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const db = require('./database');
const { findMusic } = require('./music');

const app = express();
const httpServer = http.createServer(app);
const io = new Server(httpServer);

app.use(express.json());
app.use(express.static('public'));

// --- HTTP Routes ---

// Create a new room
app.post('/api/rooms/create', (req, res) => {
  const { name } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Room name is required' });
  }
  try {
    const room = db.createRoom(name.trim());
    res.json(room);
  } catch (e) {
    res.status(500).json({ error: 'Failed to create room' });
  }
});

// Join an existing room
app.post('/api/rooms/join', (req, res) => {
  const { code } = req.body;
  if (!code || !code.trim()) {
    return res.status(400).json({ error: 'Room code is required' });
  }
  const room = db.getRoomByCode(code.trim());
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  res.json({ code: room.code, name: room.name });
});

// Get batch room info with last messages
app.post('/api/rooms/batch-info', (req, res) => {
  const { codes } = req.body;
  if (!Array.isArray(codes) || codes.length === 0) {
    return res.status(400).json({ error: 'codes array is required' });
  }
  const cleaned = codes.slice(0, 50).map(c => String(c).trim().toUpperCase());
  try {
    const rooms = db.getRoomsWithLastMessage(cleaned);
    res.json(rooms);
  } catch (e) {
    console.error('batch-info error:', e);
    res.status(500).json({ error: 'Failed to fetch room info' });
  }
});

// Get message history for a room
app.get('/api/rooms/:code/messages', (req, res) => {
  const room = db.getRoomByCode(req.params.code);
  if (!room) {
    return res.status(404).json({ error: 'Room not found' });
  }
  const messages = db.getMessagesByRoom(room.id);
  res.json(messages);
});

// --- Socket.io ---

// Track users in rooms: { socketId: { username, roomCode, roomId } }
const users = new Map();

io.on('connection', (socket) => {
  console.log('Connected:', socket.id);

  socket.on('joinRoom', ({ code, username }) => {
    const room = db.getRoomByCode(code);
    if (!room) {
      socket.emit('error', { message: 'Room not found' });
      return;
    }

    socket.join(code);
    users.set(socket.id, { username, roomCode: code, roomId: room.id });

    // Notify room
    socket.to(code).emit('userJoined', { username });
    socket.emit('roomJoined', { code: room.code, name: room.name });
  });

  socket.on('sendMessage', async ({ text }) => {
    const user = users.get(socket.id);
    if (!user) return;

    const { username, roomCode, roomId } = user;

    // Broadcast that we're searching
    io.to(roomCode).emit('searching', { username, text });

    try {
      // Run music search pipeline
      const songData = await findMusic(text);

      // Save to database
      const msgId = db.saveMessage(roomId, username, text, songData);

      // Broadcast the music message to everyone in the room
      io.to(roomCode).emit('musicMessage', {
        id: msgId,
        username,
        text,
        ...songData,
        timestamp: new Date().toISOString()
      });
    } catch (e) {
      console.error('Message processing error:', e);
      // Still send the message even if music search fails
      io.to(roomCode).emit('musicMessage', {
        username,
        text,
        title: null,
        artist: null,
        albumArt: null,
        lyricsSnippet: null,
        youtubeId: null,
        startTime: 0,
        duration: 30,
        timestamp: new Date().toISOString()
      });
    }
  });

  socket.on('disconnect', () => {
    const user = users.get(socket.id);
    if (user) {
      socket.to(user.roomCode).emit('userLeft', { username: user.username });
      users.delete(socket.id);
    }
    console.log('Disconnected:', socket.id);
  });
});

const PORT = process.env.PORT || 8080;
httpServer.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
