const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');
const { createSecureStorage } = require('./secure-storage.cjs');

const profileKeys = ['adblock', 'sounds', 'lightning', 'restoreTabs', 'intelligenceMode',
  'intelligenceWebSearch'];
const authHosts = new Set(['accounts.google.com', 'auth.openai.com', 'login.microsoftonline.com',
  'login.live.com', 'appleid.apple.com']);
const sensitiveNames = new Set(['access_token', 'refresh_token', 'id_token', 'token', 'code',
  'authorization_code', 'client_secret', 'password', 'passwd', 'session', 'sessionid',
  'session_id', 'sid', 'samlresponse', 'samlrequest', 'oauth_token', 'oauth_verifier']);
const imageId = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const array = value => Array.isArray(value) ? value : [];
const text = (value, limit = 250) => typeof value === 'string' ? value.slice(0, limit) : '';
const timestamp = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const json = value => Buffer.from(JSON.stringify(value));

async function entry(filename) {
  try { return await fs.lstat(filename); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}

async function sourceDirectory(directory) {
  if (typeof directory !== 'string' || !directory.trim()) throw new Error('Specify a source profile directory.');
  const resolved = path.resolve(directory);
  const stat = await entry(resolved);
  if (!stat?.isDirectory() || stat.isSymbolicLink()) throw new Error('Source profile must be an existing regular directory.');
  return await fs.realpath(resolved);
}

async function regularFileIfPresent(filename) {
  if (!filename) return;
  const stat = await entry(filename);
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('Unexpected non-regular file in migration input.');
}

function privateReader(directory) {
  const storage = createSecureStorage(directory, { readOnly: true });
  const allowed = new Set(['preferences', 'session', 'wallpaper', 'wallpaperGallery']);
  const check = async kind => {
    if (!allowed.has(kind) && !/^wallpaperItem:[a-f0-9]{64}$/.test(kind)) throw new Error('Unsupported migration field.');
    await regularFileIfPresent(path.join(directory, 'profile-key.bin'));
    await regularFileIfPresent(storage.file(kind));
    const legacy = storage.legacyFile(kind);
    if (legacy) {
      await regularFileIfPresent(legacy);
      await regularFileIfPresent(legacy + '.tmp');
    }
  };
  return {
    async read(kind) { await check(kind); return storage.read(kind); },
    async readJson(kind) { await check(kind); return storage.readJson(kind); }
  };
}

// A URL is a navigation target, not a way of transferring authentication artifacts.
function safeUrl(value, { localFiles = false } = {}) {
  if (typeof value !== 'string' || value.length > 32768) return '';
  try {
    const url = new URL(value);
    if (url.username || url.password) return '';
    if (authHosts.has(url.hostname.toLowerCase())) return '';
    if (/(?:^|\/)oauth(?:2)?(?:\/|$)|(?:^|\/)auth\/callback(?:\/|$)/i.test(url.pathname)) return '';
    const fragment = new URLSearchParams(url.hash.slice(1).replace(/^.*?\?/, ''));
    if ([url.searchParams, fragment].some(params => [...params.keys()].some(key => sensitiveNames.has(key.toLowerCase())))) return '';
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
    if (localFiles && url.protocol === 'file:' && !url.hostname && /\.(?:html?|xhtml)$/i.test(fileURLToPath(url))) return url.href;
  } catch {}
  return '';
}

function bookmarks(entries) {
  return array(entries).flatMap(item => {
    const url = safeUrl(item?.url, { localFiles: true });
    return url ? [{ title: text(item.title) || new URL(url).hostname || 'Lokale Datei', url }] : [];
  });
}

function unique(entries, keyOf) {
  const seen = new Set();
  return entries.filter(item => {
    const key = keyOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function position(value) {
  function clamp(n, low, high, fallback) {
    return Number.isFinite(n) ? Math.min(high, Math.max(low, n)) : fallback;
  }
  return { x: clamp(value?.x, 0, 100, 50), y: clamp(value?.y, 0, 100, 50), zoom: clamp(value?.zoom, 1, 2.5, 1) };
}

function preferences(raw) {
  const result = {};
  for (const key of profileKeys) if (typeof raw?.[key] === 'boolean') result[key] = raw[key];
  if (['account', 'api'].includes(raw?.intelligenceProvider)) result.intelligenceProvider = raw.intelligenceProvider;
  if (typeof raw?.intelligenceModel === 'string') result.intelligenceModel = text(raw.intelligenceModel);
  if (Array.isArray(raw?.exceptions)) result.exceptions = unique(raw.exceptions.filter(item => typeof item === 'string' &&
    /^[a-z0-9.-]{1,253}$/i.test(item)), item => item.toLowerCase());
  if (Array.isArray(raw?.grid)) result.grid = unique(raw.grid.flatMap(item => {
    const url = safeUrl(item?.url);
    return url ? [{ url, title: text(item.title), icon: safeUrl(item.icon) }] : [];
  }), item => item.url);
  if (raw?.shortcuts && typeof raw.shortcuts === 'object') {
    result.shortcuts = {};
    for (const key of ['pvp', '1', '2', '3']) {
      const shortcut = raw.shortcuts[key];
      if (!shortcut || typeof shortcut !== 'object') continue;
      const target = shortcut.kind === 'file' && typeof shortcut.target === 'string' && path.isAbsolute(shortcut.target)
        ? text(shortcut.target, 32768) : shortcut.kind === 'url' ? safeUrl(shortcut.target) : '';
      if (target) result.shortcuts[key] = { kind: shortcut.kind, target, name: text(shortcut.name) };
    }
  }
  result.bookmarks = bookmarks(raw?.bookmarks);
  result.history = array(raw?.history).flatMap(item => {
    const url = safeUrl(item?.url);
    return url ? [{ url, title: text(item.title), time: timestamp(item.time) }] : [];
  });
  result.downloads = array(raw?.downloads).flatMap(item => {
    // The local path and download history are metadata. Never open/copy the file itself.
    const name = text(item?.name);
    if (!name) return [];
    return [{ id: text(item.id), name, url: safeUrl(item.url), time: timestamp(item.time),
      state: ['completed', 'cancelled', 'interrupted'].includes(item.state) ? item.state : 'interrupted',
      received: timestamp(item.received), total: timestamp(item.total),
      path: typeof item.path === 'string' && path.isAbsolute(item.path) ? text(item.path, 32768) : '' }];
  });
  result.wallpaperVersion = timestamp(raw?.wallpaperVersion);
  result.wallpaperId = imageId(raw?.wallpaperId) ? raw.wallpaperId : '';
  result.wallpaperGalleryVersion = timestamp(raw?.wallpaperGalleryVersion);
  result.wallpaperPosition = position(raw?.wallpaperPosition);
  return result;
}

function chatMessages(messages) {
  return array(messages).flatMap(message => {
    if (!message || !['user', 'assistant', 'system'].includes(message.role) || typeof message.text !== 'string') return [];
    const result = { role: message.role, text: message.text };
    if (Array.isArray(message.parts)) {
      result.parts = message.parts.flatMap(part => {
        if (!part || typeof part.text !== 'string') return [];
        const normalized = { text: part.text };
        if (Array.isArray(part.citations)) normalized.citations = part.citations.flatMap(citation => {
          const url = safeUrl(citation?.url);
          if (!url) return [];
          return [{ title: text(citation.title), url, start: timestamp(citation.start), end: timestamp(citation.end) }];
        });
        return [normalized];
      });
    }
    return [result];
  });
}

function session(raw) {
  const result = { version: 1, activeIndex: 0, tabs: [] };
  if (raw?.version !== 1) return result;
  result.tabs = array(raw.tabs).map(item => {
    if (item?.kind === 'intelligence') return {
      kind: 'intelligence', title: 'Intelligence', url: '', messages: chatMessages(item.messages),
      ...(typeof item.accountOwner === 'string' ? { accountOwner: text(item.accountOwner) } : {})
    };
    return { title: text(item?.title) || 'Neuer Tab', url: safeUrl(item?.url, { localFiles: true }) };
  });
  if (result.tabs.length && Number.isInteger(raw.activeIndex)) result.activeIndex = Math.max(0, Math.min(result.tabs.length - 1, raw.activeIndex));
  if (Array.isArray(raw.braveChats)) result.braveChats = raw.braveChats.flatMap(chat => {
    if (!chat || !Array.isArray(chat.messages)) return [];
    return [{ id: text(chat.id), title: text(chat.title), messages: chatMessages(chat.messages),
      ...(typeof chat.accountOwner === 'string' ? { accountOwner: text(chat.accountOwner) } : {}) }];
  });
  return result;
}

async function importBookmarks(filename) {
  if (!filename) return [];
  await regularFileIfPresent(filename);
  const tree = JSON.parse(await fs.readFile(filename, 'utf8'));
  const all = [];
  function walk(node) {
    if (node?.type === 'url') all.push({ title: node.name, url: node.url });
    for (const child of array(node?.children)) walk(child);
  }
  for (const root of Object.values(tree.roots || {})) walk(root);
  return bookmarks(all);
}

async function readSource(directory) {
  const resolved = await sourceDirectory(directory);
  const reader = privateReader(resolved);
  const prefs = await reader.readJson('preferences');
  if (!prefs) throw new Error('The selected source contains no AUREON preferences.');
  const archived = session(await reader.readJson('session'));
  const gallery = await reader.readJson('wallpaperGallery');
  return { resolved, reader, prefs: preferences(prefs), session: archived, gallery };
}

function mergePreferences(primary, companion, nativeBookmarks) {
  if (!companion) {
    return { ...primary, bookmarks: unique([...primary.bookmarks, ...nativeBookmarks], entry => entry.url) };
  }
  return {
    ...primary,
    bookmarks: unique([...primary.bookmarks, ...companion.bookmarks, ...nativeBookmarks], entry => entry.url),
    history: unique([...primary.history, ...companion.history], entry => JSON.stringify([entry.url, entry.time])).sort((a, b) => b.time - a.time),
    downloads: unique([...primary.downloads, ...companion.downloads], entry => JSON.stringify([entry.id, entry.path, entry.name, entry.time])).sort((a, b) => b.time - a.time),
    grid: unique([...(primary.grid ?? []), ...(companion.grid ?? [])], item => item.url),
    shortcuts: { ...(companion.shortcuts ?? {}), ...(primary.shortcuts ?? {}) }
  };
}

function mergeSessions(primary, companion) {
  if (!companion) return primary;
  const tabs = [...primary.tabs];
  const known = new Set(tabs.map(tab => JSON.stringify([tab.url, tab.kind || '', tab.messages || []])));
  for (const tab of companion.tabs) {
    const signature = JSON.stringify([tab.url, tab.kind || '', tab.messages || []]);
    if ((tab.url || tab.kind === 'intelligence') && !known.has(signature)) {
      known.add(signature);
      tabs.push(tab);
    }
  }
  return { ...primary, tabs, braveChats: unique([...(primary.braveChats || []), ...(companion.braveChats || [])],
    chat => JSON.stringify([chat.messages, chat.accountOwner])) };
}

async function migrateWallpaper(sources, destination, prefs) {
  const gallery = { version: 1, items: [] };
  const ids = new Set();
  let activeImage = null;
  let activeItem = null;
  for (const source of sources) {
    for (const item of array(source.gallery?.items)) {
      if (!imageId(item.id) || ids.has(item.id)) continue;
      const bytes = await source.reader.read('wallpaperItem:' + item.id);
      if (!bytes) continue;
      if (crypto.createHash('sha256').update(bytes).digest('hex') !== item.id) throw new Error('A wallpaper item failed its integrity check.');
      await destination.write('wallpaperItem:' + item.id, bytes);
      ids.add(item.id);
      const thumb = typeof item.thumbnail === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(item.thumbnail) ? item.thumbnail : '';
      gallery.items.push({ id: item.id, name: text(item.name, 100) || 'Hintergrundbild',
        lastUsed: timestamp(item.lastUsed), position: position(item.position), thumbnail: thumb });
      if (source === sources[0] && prefs.wallpaperId === item.id) { activeImage = bytes; activeItem = item.id; }
    }
  }
  if (prefs.wallpaperVersion && !activeImage) {
    activeImage = await sources[0].reader.read('wallpaper');
    if (activeImage) {
      const id = crypto.createHash('sha256').update(activeImage).digest('hex');
      if (!ids.has(id)) {
        await destination.write('wallpaperItem:' + id, activeImage);
        gallery.items.push({ id, name: 'Bisheriger Hintergrund', lastUsed: prefs.wallpaperVersion,
          position: prefs.wallpaperPosition, thumbnail: '' });
      }
      activeItem = id;
    }
  }
  if (prefs.wallpaperVersion && activeImage) {
    await destination.write('wallpaper', activeImage);
    prefs.wallpaperId = activeItem;
  } else {
    prefs.wallpaperVersion = 0;
    prefs.wallpaperId = '';
  }
  await destination.write('wallpaperGallery', json(gallery));
  if (gallery.items.length) prefs.wallpaperGalleryVersion = Math.max(1, prefs.wallpaperGalleryVersion);
  return gallery.items.length;
}

async function prepareMigration({ source, companion, braveBookmarks, destination }) {
  const primary = await readSource(source);
  const secondary = companion ? await readSource(companion) : null;
  const sources = secondary ? [primary, secondary] : [primary];
  if (secondary && secondary.resolved === primary.resolved) throw new Error('Select distinct source profiles.');
  if (typeof destination !== 'string' || !destination.trim()) throw new Error('Specify a new destination directory.');
  const absolute = path.resolve(destination);
  const parent = await fs.realpath(path.dirname(absolute));
  const target = path.join(parent, path.basename(absolute));
  if (sources.some(item => within(item.resolved, target) || within(target, item.resolved))) throw new Error('Migration destination must be separate from every source profile.');
  if (await entry(target)) throw new Error('Migration destination already exists. Use a new directory.');
  const native = await importBookmarks(braveBookmarks);
  const temporary = await fs.mkdtemp(path.join(parent, '.aureon-migration-'));
  try {
    const storage = createSecureStorage(temporary);
    const prefs = mergePreferences(primary.prefs, secondary?.prefs, native);
    // Create a new, CurrentUser-DPAPI-protected profile key.
    // The key file and account/token stores from either source are never copied.
    await storage.write('preferences', json(prefs));
    const wallpaperCount = await migrateWallpaper(sources, storage, prefs);
    await storage.write('preferences', json(prefs));
    const tabs = mergeSessions(primary.session, secondary?.session);
    await storage.write('session', json(tabs));
    if (await entry(target)) throw new Error('Migration destination appeared during preparation.');
    await fs.rename(temporary, target);
    return { bookmarks: prefs.bookmarks.length, history: prefs.history.length,
      downloads: prefs.downloads.length, tabs: tabs.tabs.length, wallpaperCount,
      chats: tabs.tabs.filter(tab => tab.kind === 'intelligence').length + array(tabs.braveChats).length };
  } finally {
    if (path.dirname(temporary) === parent && path.basename(temporary).startsWith('.aureon-migration-')) {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }
}

// Future privileged native bridge can import this projection using Chromium's
// BookmarkModel and normal navigation APIs. It contains no decrypted credentials,
// chat messages or cookies and is never written out as plaintext by the CLI.
async function readBrowserMetadata(sidecarDirectory) {
  const source = await readSource(sidecarDirectory);
  const tabs = source.prefs.restoreTabs === false ? [] : source.session.tabs.map(tab => ({
    url: safeUrl(tab.url),
    title: tab.title,
    ...(tab.kind === 'intelligence' ? { kind: 'intelligence' } : {})
  }));
  return {
    version: 1,
    bookmarks: source.prefs.bookmarks.filter(bookmark => safeUrl(bookmark.url)),
    tabs,
    activeIndex: tabs.length ? Math.min(source.session.activeIndex, tabs.length - 1) : 0,
    restoreTabs: source.prefs.restoreTabs !== false
  };
}

function parseArgs(args) {
  const names = { '--source': 'source', '--companion': 'companion', '--brave-bookmarks': 'braveBookmarks', '--destination': 'destination' };
  const result = {};
  for (let i = 0; i < args.length; i += 2) {
    const field = names[args[i]];
    if (!field || !args[i + 1] || args[i + 1].startsWith('--') || result[field]) throw new Error('Invalid migration arguments.');
    result[field] = args[i + 1];
  }
  if (!result.source || !result.destination) throw new Error('--source and --destination are required.');
  return result;
}

if (require.main === module) {
  Promise.resolve().then(() => prepareMigration(parseArgs(process.argv.slice(2))))
    .then(summary => console.log(JSON.stringify({ complete: true, ...summary })))
    .catch(error => { console.error('Migration failed: ' + (error.code ? 'A local file operation failed (' + error.code + ').' : error.message)); process.exitCode = 1; });
}

module.exports = { prepareMigration, readBrowserMetadata, safeUrl };
