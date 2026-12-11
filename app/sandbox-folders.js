'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function canonicalDirectory(directory) {
  try {
    const resolved = fs.realpathSync.native(directory);
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch (err) {
    return null;
  }
}

// A security-scoped bookmark for a folder also grants every folder inside it,
// so one grant for e.g. ~/Documents covers all pages stored below it.
function covers(folder, directory) {
  if (!folder || !directory) return false;
  if (folder === directory) return true;
  const prefix = folder.endsWith(path.sep) ? folder : folder + path.sep;
  return directory.startsWith(prefix);
}

// Picking the wrong folder used to fail silently. The picker is asked again,
// with `mismatch` set, so the caller can explain what went wrong first.
const MAX_ATTEMPTS = 3;

function createSandboxFolders({ dataDirectory, startAccess }) {
  const active = new Map();
  const pending = new Map();
  let bookmarks;
  const bookmarkPath = () => path.join(dataDirectory(), 'folder-bookmarks.json');

  function savedBookmarks() {
    if (bookmarks) return bookmarks;
    try {
      const stored = JSON.parse(fs.readFileSync(bookmarkPath(), 'utf8'));
      bookmarks = new Map(Object.entries(stored).filter(([directory, bookmark]) =>
        path.isAbsolute(directory) && typeof bookmark === 'string' && bookmark));
    } catch (err) {
      bookmarks = new Map();
    }
    return bookmarks;
  }

  function hasAnyFolder() {
    return savedBookmarks().size > 0;
  }

  // Granted folders that could contain `directory`, nearest first.
  function candidateFolders(directory) {
    const saved = savedBookmarks();
    const names = new Set([directory]);
    const canonical = canonicalDirectory(directory);
    if (canonical) names.add(canonical);
    const keys = new Set([...saved.keys(), ...active.keys()]);
    return [...keys]
      .filter((key) => [...names].some((name) => covers(key, name)))
      .sort((a, b) => b.length - a.length);
  }

  function hasAccess(directory) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) return false;
    const saved = savedBookmarks();
    for (const key of candidateFolders(directory)) {
      if (active.has(key)) {
        if (covers(key, canonicalDirectory(directory) || directory)) return true;
        continue;
      }
      const bookmark = saved.get(key);
      if (!bookmark) continue;
      let stop;
      try {
        stop = startAccess(bookmark);
      } catch (err) {
        continue;
      }
      // The canonical path recorded in the workspace can be looked up before
      // accessing the filesystem, even if the sandbox currently denies access.
      // Once access has started, the real path must still sit inside the grant.
      const canonicalKey = canonicalDirectory(key);
      const canonical = canonicalDirectory(directory);
      if (canonicalKey !== key || !canonical || !covers(key, canonical)) {
        stop();
        continue;
      }
      active.set(key, stop);
      return true;
    }
    return false;
  }

  function remember(key, bookmark) {
    const next = new Map(savedBookmarks());
    next.set(key, bookmark);
    const target = bookmarkPath();
    const temp = target + '.' + randomUUID() + '.tmp';
    const stop = startAccess(bookmark);
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(next)), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, target);
    } catch (err) {
      stop();
      fs.rmSync(temp, { force: true });
      throw err;
    }
    bookmarks = next;
    active.get(key)?.();
    active.set(key, stop);
  }

  // Grants a folder the user picks freely (first-run setup, File menu).
  async function addFolder(chooseFolder) {
    const { canceled, filePaths, bookmarks: selected } = await chooseFolder();
    if (canceled || !selected?.[0] || !filePaths?.[0]) return null;
    const key = canonicalDirectory(filePaths[0]);
    if (!key) return null;
    remember(key, selected[0]);
    return key;
  }

  async function authorize(directory, chooseFolder) {
    if (hasAccess(directory)) return true;
    if (pending.has(directory)) return pending.get(directory);
    const request = (async () => {
      let mismatch = null;
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const { canceled, filePaths, bookmarks: selected } = await chooseFolder(directory, { attempt, mismatch });
        if (canceled || !selected?.[0] || !filePaths?.[0]) return false;
        const key = canonicalDirectory(filePaths[0]);
        const target = canonicalDirectory(directory);
        if (key && target && covers(key, target)) {
          remember(key, selected[0]);
          return true;
        }
        mismatch = filePaths[0];
      }
      return false;
    })();
    pending.set(directory, request);
    try {
      return await request;
    } finally {
      pending.delete(directory);
    }
  }

  function release() {
    for (const stop of active.values()) stop();
    active.clear();
  }

  return { authorize, addFolder, hasAccess, hasAnyFolder, release };
}

module.exports = { createSandboxFolders, covers };
