const express = require('express');
const fs = require('fs');
const path = require('path');
const yts = require('yt-search');
const { LiveChat } = require('youtube-chat');
const cfg = require('./config.json');

const MUSIC = __dirname;
cfg.channelId = process.env.CHANNEL_ID || cfg.channelId;
let current = null, queue = [], nextId = 1, live = false;
const pending = new Set();

// !sr 13 -> music/13.mp3 (və ya "13 - Ad - İfaçı.mp3")
function findLocal(num) {
  const file = fs.readdirSync(MUSIC).find(f =>
    /\.(mp3|m4a|ogg|wav)$/i.test(f) && f.split(/[ .]/)[0] === num);
  if (!file) return null;
  const [, title, artist] = path.parse(file).name.split(' - ');
  return { url: '/music/' + encodeURIComponent(file), title: title || num, artist: artist || 'Naməlum' };
}

// !sr mahnı adı və ya YouTube linki
async function findYouTube(q) {
  const id = q.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{11})/)?.[1];
  const v = id ? await yts({ videoId: id }) : (await yts(q)).videos[0];
  if (!v || !v.seconds || v.seconds > cfg.maxMinutes * 60) return null;
  return { videoId: v.videoId, title: v.title, artist: v.author?.name || 'Naməlum' };
}

function next() { current = queue.shift() || null; }

async function onChat(msg) {
  const text = msg.message.map(p => p.text || p.emojiText || '').join('').trim();
  const user = msg.author.name;
  if (text === '!skip' && (msg.isOwner || msg.isModerator)) return next();
  const q = text.match(/^!sr\s+(.+)$/i)?.[1];
  if (!q) return;
  // hər istifadəçinin növbədə 1 mahnısı ola bilər
  if (pending.has(user) || queue.length >= cfg.maxQueue || queue.some(s => s.user === user)) return;
  pending.add(user);
  try {
    const song = /^\d+$/.test(q) ? findLocal(q) : await findYouTube(q);
    if (!song) return console.log('Tapılmadı:', q);
    queue.push({ ...song, id: nextId++, user, avatar: msg.author.thumbnail?.url || '' });
    console.log(user, '->', song.title);
    if (!current) next();
  } catch (e) {
    console.log('Axtarış xətası:', e.message);
  } finally {
    pending.delete(user);
  }
}

// Kanalda canlı yayımı tapır; yoxdursa 30 saniyədən bir yoxlayır
async function connect() {
  const chat = new LiveChat({ channelId: cfg.channelId });
  let done = false;
  const retry = () => { if (done) return; done = true; live = false; chat.stop(); setTimeout(connect, 30000); };
  chat.on('start', id => { live = true; console.log('Canlı tapıldı:', id); });
  chat.on('chat', onChat);
  chat.on('end', retry);
  chat.on('error', e => { console.log('Chat xətası:', e.message || e); if (!live) retry(); });
  if (!(await chat.start())) retry();
}

const app = express();
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/bg.jpg', (req, res) => res.sendFile(path.join(__dirname, 'bg.jpg'), e => e && res.status(404).end()));
app.get('/music/:file', (req, res) => /^\d+.*\.(mp3|m4a|ogg|wav)$/i.test(req.params.file)
  ? res.sendFile(path.basename(req.params.file), { root: MUSIC }) : res.status(404).end());
app.get('/state', (req, res) => res.json({ current, queue, live }));
app.post('/done/:id', (req, res) => {
  if (current && current.id === Number(req.params.id)) next();
  res.end();
});
const port = process.env.PORT || cfg.port;
app.listen(port, '0.0.0.0', () => console.log('Widget hazırdır, port ' + port));
connect();
