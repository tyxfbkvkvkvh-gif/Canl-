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

// Rəsmi YouTube API: kanalın son videoları arasında canlını axtarır
const KEY = process.env.YT_API_KEY;
async function api(route, params) {
  const r = await fetch(`https://www.googleapis.com/youtube/v3/${route}?` + new URLSearchParams({ ...params, key: KEY }));
  const d = await r.json();
  if (!r.ok) throw new Error(d.error?.message || r.status);
  return d.items || [];
}
async function findLive() {
  const playlistId = 'UU' + String(cfg.channelId).trim().slice(2);
  const items = await api('playlistItems', { part: 'contentDetails', playlistId, maxResults: 10 });
  if (!items.length) return null;
  const videos = await api('videos', { part: 'snippet', id: items.map(i => i.contentDetails.videoId).join(',') });
  return videos.find(v => v.snippet.liveBroadcastContent === 'live')?.id || null;
}

// Canlını kanal ID ilə və ya əl ilə verilən linklə tapır
let chat = null, timer = null, manualId = null, error = '';
async function connect() {
  clearTimeout(timer);
  const old = chat; chat = null; old?.stop(); live = false;
  let liveId = manualId;
  if (!liveId && KEY) {
    try { liveId = await findLive(); error = liveId ? '' : 'public canlı görünmür'; }
    catch (e) { error = e.message; console.log('API xətası:', error); }
    clearTimeout(timer);
    if (chat) return;
    if (!liveId && !manualId) { timer = setTimeout(connect, 30000); return; }
    liveId = manualId || liveId;
  }
  const c = chat = new LiveChat(liveId ? { liveId } : { channelId: String(cfg.channelId).trim() });
  const retry = () => { if (chat !== c) return; chat = null; live = false; c.stop(); timer = setTimeout(connect, 30000); };
  c.on('start', id => { live = true; error = ''; console.log('Canlı tapıldı:', id); });
  c.on('chat', m => { if (chat === c) onChat(m); });
  c.on('end', () => { manualId = null; retry(); });
  c.on('error', e => { error = String(e.message || e); console.log('Chat xətası:', error); if (!live) retry(); });
  if (!(await c.start())) retry();
}

const app = express();
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/bg.jpg', (req, res) => res.sendFile(path.join(__dirname, 'bg.jpg'), e => e && res.status(404).end()));
app.get('/music/:file', (req, res) => /^\d+.*\.(mp3|m4a|ogg|wav)$/i.test(req.params.file)
  ? res.sendFile(path.basename(req.params.file), { root: MUSIC }) : res.status(404).end());
app.get('/state', (req, res) => res.json({ current, queue, live, error }));
// /canli?link=YOUTUBE_LINKI
app.get('/canli', (req, res) => {
  const id = String(req.query.link || '').match(/(?:youtu\.be\/|v=|live\/|^)([\w-]{11})(?![\w-])/)?.[1];
  if (!id) return res.send('<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<form style="font:18px sans-serif;padding:16px"><p>Canlının linkini yapışdırın</p>'
    + '<input name="link" required style="width:100%;font-size:18px;padding:10px">'
    + '<button style="font-size:18px;padding:10px 20px;margin-top:10px">Qoş</button></form>');
  manualId = id; error = ''; connect();
  res.redirect('/');
});
app.post('/done/:id', (req, res) => {
  if (current && current.id === Number(req.params.id)) next();
  res.end();
});
const port = process.env.PORT || cfg.port;
app.listen(port, '0.0.0.0', () => console.log('Widget hazırdır, port ' + port));
connect();
