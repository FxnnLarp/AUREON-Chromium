const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { createSecureStorage } = require('./secure-storage.cjs');
const { prepareMigration, readBrowserMetadata, safeUrl } = require('./migrate.cjs');

const writeJson = (storage, key, value) => storage.write(key, Buffer.from(JSON.stringify(value)));
const fixtureImage = Buffer.from('synthetic image payload for encrypted round-trip');

async function manifest(directory) {
  const values = {};
  async function walk(current) {
    for (const item of await fs.readdir(current, { withFileTypes: true })) {
      const file = path.join(current, item.name);
      if (item.isDirectory()) await walk(file);
      else if (item.isFile()) values[path.relative(directory, file)] = createHash('sha256').update(await fs.readFile(file)).digest('hex');
    }
  }
  await walk(directory);
  return values;
}

test('migration accepts metadata navigation and drops authentication URLs', () => {
  assert.equal(safeUrl('https://example.test/a?topic=tabs'), 'https://example.test/a?topic=tabs');
  for (const value of [
    'https://accounts.google.com/signin',
    'https://example.test/oauth/callback?code=secret&state=state',
    'https://auth.openai.com/authorize',
    'https://example.test/#access_token=secret',
    'https://example.test/#/auth?refresh_token=secret',
    'https://user:password@example.test/',
    'javascript:alert(1)',
    'data:text/html,test'
  ]) assert.equal(safeUrl(value), '');
});

test('same-user DPAPI/AES migration preserves app data in a new encrypted sidecar without credential files',
  { skip: process.platform !== 'win32' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aureon-chromium-migration-test-'));
  t.after(async () => {
    if (path.dirname(root) !== os.tmpdir() || !path.basename(root).startsWith('aureon-chromium-migration-test-')) {
      throw new Error('Invalid test directory.');
    }
    await fs.rm(root, { recursive: true, force: true });
  });
  const primary = path.join(root, 'primary');
  const companion = path.join(root, 'companion');
  const destination = path.join(root, 'new-sidecar');
  await Promise.all([fs.mkdir(primary), fs.mkdir(companion)]);
  const first = createSecureStorage(primary);
  const second = createSecureStorage(companion);
  const photoId = createHash('sha256').update(fixtureImage).digest('hex');
  const credentials = 'synthetic secret used solely as a canary';
  const chat = { role: 'user', text: 'synthetic locally encrypted conversation' };
  const chat2 = { role: 'assistant', text: 'another synthetic response' };

  await writeJson(first, 'preferences', {
    restoreTabs: true, sounds: false, adblock: true, intelligenceMode: true, intelligenceProvider: 'account',
    intelligenceModel: 'test-model', intelligenceWebSearch: false,
    bookmarks: [{ title: 'Bookmark', url: 'https://example.test/start' },
      { title: 'Authentication', url: 'https://accounts.google.com/signin' }],
    history: [{ title: 'Visit', url: 'https://example.test/start', time: 100 }],
    downloads: [{ id: 'demofile', name: 'file.txt', path: path.join(root, 'file.txt'), url: 'https://example.test/file', time: 10, state: 'completed', total: 15, received: 15 }],
    exceptions: ['example.test'], grid: [{ title: 'Tile', url: 'https://example.test/grid', icon: '' }],
    shortcuts: { '1': { name: 'Shortcut', kind: 'url', target: 'https://example.test/shortcut' } },
    wallpaperVersion: 123, wallpaperId: photoId, wallpaperGalleryVersion: 456, wallpaperPosition: { x: 31, y: 62, zoom: 1.5 },
    accessToken: credentials
  });
  await writeJson(first, 'session', {
    version: 1, activeIndex: 1,
    tabs: [{ title: 'Current tab', url: 'https://example.test/start' },
      { kind: 'intelligence', title: 'Intelligence', url: '', messages: [chat, chat2], accountOwner: 'opaque-owner-id' },
      { title: 'Callback', url: 'http://127.0.0.1:8080/auth/callback?code=secret&state=secret' }]
  });
  await first.write('wallpaper', fixtureImage);
  await first.write('wallpaperItem:' + photoId, fixtureImage);
  await writeJson(first, 'wallpaperGallery', {
    version: 1, items: [{ id: photoId, name: 'Synthetic image', position: { x: 20, y: 30, zoom: 1 }, lastUsed: 200, thumbnail: '' }]
  });
  await writeJson(first, 'intelligenceKey', { apiKey: credentials });
  await writeJson(first, 'youtubeClient', { secret: credentials });
  await writeJson(first, 'youtubeToken', { refreshToken: credentials });
  await fs.writeFile(path.join(primary, 'Cookies'), credentials);
  await fs.writeFile(path.join(primary, 'Login Data'), credentials);
  await fs.writeFile(path.join(primary, 'Local State'), credentials);
  await fs.writeFile(path.join(primary, 'History'), credentials);
  await fs.mkdir(path.join(primary, 'chatgpt'));
  await fs.writeFile(path.join(primary, 'chatgpt', 'chatgpt-auth.json'), credentials);
  await fs.mkdir(path.join(primary, 'Partitions'));
  await fs.writeFile(path.join(primary, 'Partitions', 'Preferences'), credentials);
  await writeJson(second, 'preferences', {
    bookmarks: [{ title: 'Bookmark duplicate', url: 'https://example.test/start' },
      { title: 'Other bookmark', url: 'https://example.test/other' }],
    history: [{ title: 'Other history', url: 'https://example.test/extras', time: 200 }],
    shortcuts: { '1': { kind: 'url', name: 'Wrong', target: 'https://example.test/wrong' },
      '2': { kind: 'url', name: 'Second', target: 'https://example.test/second' } },
    sounds: true, grid: [{ title: 'Other tile', url: 'https://example.test/tile2' }]
  });
  await writeJson(second, 'session', {
    version: 1, tabs: [{ title: 'Current tab', url: 'https://example.test/start' },
      { title: 'Other tab', url: 'https://example.test/restored' }],
    braveChats: [{ id: 'synthetic-chat', title: 'Other chat', messages: [chat] }]
  });
  const braveFile = path.join(root, 'Bookmarks-fixture');
  await fs.writeFile(braveFile, JSON.stringify({ roots: { bookmark_bar: { children: [
    { type: 'url', name: 'Brave bookmark', url: 'https://example.test/brave' },
    { type: 'url', name: 'Token URL', url: 'https://example.test/?refresh_token=secret' }
  ] } } }));

  const before = await Promise.all([manifest(primary), manifest(companion)]);
  const summary = await prepareMigration({ source: primary, companion, braveBookmarks: braveFile, destination });
  const copied = createSecureStorage(destination, { readOnly: true });
  const prefs = await copied.readJson('preferences');
  const tabs = await copied.readJson('session');

  assert.equal(summary.bookmarks, 3);
  assert.equal(summary.wallpaperCount, 1);
  assert.equal(prefs.sounds, false);
  assert.equal(prefs.shortcuts['1'].name, 'Shortcut');
  assert.equal(prefs.shortcuts['2'].name, 'Second');
  assert.equal(prefs.history[0].url, 'https://example.test/extras');
  assert.equal(prefs.downloads[0].name, 'file.txt');
  assert.deepEqual(prefs.wallpaperPosition, { x: 31, y: 62, zoom: 1.5 });
  assert.equal(prefs.wallpaperId, photoId);
  assert.deepEqual(await copied.read('wallpaper'), fixtureImage);
  assert.deepEqual(await copied.read('wallpaperItem:' + photoId), fixtureImage);
  assert.equal((await copied.readJson('wallpaperGallery')).items[0].name, 'Synthetic image');
  assert.equal(tabs.activeIndex, 1);
  assert.deepEqual(tabs.tabs[1].messages, [chat, chat2]);
  assert.equal(tabs.tabs[1].accountOwner, 'opaque-owner-id');
  assert.equal(tabs.tabs[2].url, '');
  assert.equal(tabs.braveChats[0].id, 'synthetic-chat');
  assert.equal(prefs.accessToken, undefined);

  const names = await fs.readdir(destination);
  assert.deepEqual(names.sort(), [
    'preferences.enc', 'profile-key.bin', 'session-tabs.enc', 'wallpaper-gallery.enc',
    'wallpaper-item-' + photoId + '.enc', 'wallpaper.enc'
  ].sort());
  assert.notDeepEqual(await fs.readFile(path.join(primary, 'profile-key.bin')), await fs.readFile(path.join(destination, 'profile-key.bin')));
  const output = await manifest(destination);
  assert.ok(output['preferences.enc']);
  for (const filename of names.filter(name => name.endsWith('.enc'))) {
    const raw = await fs.readFile(path.join(destination, filename));
    assert.equal(raw.subarray(0, 8).toString(), 'AUREON01');
    assert.equal(raw.includes(Buffer.from(credentials)), false);
    assert.equal(raw.includes(Buffer.from(chat.text)), false);
    assert.equal(raw.includes(Buffer.from('https://example.test/start')), false);
  }
  const browser = await readBrowserMetadata(destination);
  assert.equal(browser.restoreTabs, true);
  assert.equal(browser.bookmarks.length, 3);
  assert.equal(browser.activeIndex, 1);
  assert.equal(browser.tabs[1].kind, 'intelligence');
  assert.equal(JSON.stringify(browser).includes(chat.text), false);
  assert.equal(browser.tabs.some(tab => tab.url === 'https://example.test/restored'), true);
  assert.equal(browser.tabs.some(tab => tab.url.includes('code=secret')), false);

  await assert.rejects(prepareMigration({ source: primary, destination }), /already exists/);
  await assert.rejects(prepareMigration({ source: primary, destination: path.join(primary, 'new') }), /separate/);
  assert.deepEqual(await Promise.all([manifest(primary), manifest(companion)]), before);
  assert.deepEqual(await manifest(destination), output);
});

test('an integrity failure leaves no destination and does not change sources',
  { skip: process.platform !== 'win32' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aureon-chromium-migration-test-'));
  t.after(async () => { if (path.dirname(root) === os.tmpdir() && path.basename(root).startsWith('aureon-chromium-migration-test-')) await fs.rm(root, { recursive: true, force: true }); });
  const source = path.join(root, 'source');
  const destination = path.join(root, 'new-sidecar');
  await fs.mkdir(source);
  const storage = createSecureStorage(source);
  const wrongHash = 'a'.repeat(64);
  await writeJson(storage, 'preferences', { restoreTabs: true });
  await writeJson(storage, 'wallpaperGallery', { version: 1, items: [{ id: wrongHash, name: 'Invalid image' }] });
  await storage.write('wallpaperItem:' + wrongHash, fixtureImage);
  const before = await manifest(source);
  await assert.rejects(prepareMigration({ source, destination }), /integrity check/);
  assert.deepEqual(await manifest(source), before);
  assert.deepEqual(await fs.readdir(root), ['source']);
});
