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

  function hasAccess(directory) {
    const saved = savedBookmarks();
    // The canonical path recorded in the workspace can be looked up before
    // accessing the filesystem, even if the sandbox currently denies access.
    const key = saved.has(directory) ? directory : canonicalDirectory(directory);
    if (active.has(key)) return true;
    const bookmark = saved.get(key);
    if (!bookmark) return false;
    try {
      const stop = startAccess(bookmark);
      if (canonicalDirectory(directory) !== key) {
        stop();
        return false;
      }
      active.set(key, stop);
      return true;
    } catch (err) {
      return false;
    }
  }

  async function authorize(directory, chooseFolder) {
    if (hasAccess(directory)) return true;
    if (pending.has(directory)) return pending.get(directory);
    const request = (async () => {
      const { canceled, filePaths, bookmarks: selected } = await chooseFolder(directory);
      if (canceled || !selected?.[0] || !filePaths[0]) return false;
      const key = canonicalDirectory(filePaths[0]);
      if (!key || canonicalDirectory(directory) !== key) return false;

      const next = new Map(savedBookmarks());
      next.set(key, selected[0]);
      const target = bookmarkPath();
      const temp = target + '.' + randomUUID() + '.tmp';
      const stop = startAccess(selected[0]);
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
      return true;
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

  return { authorize, hasAccess, release };
}

module.exports = { createSandboxFolders };
