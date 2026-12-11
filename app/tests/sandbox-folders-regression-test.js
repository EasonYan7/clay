const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSandboxFolders } = require('../sandbox-folders');

async function run() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clay-sandbox-folders-')));
  const data = path.join(root, 'data');
  const selected = path.join(root, 'selected');
  const other = path.join(root, 'other');
  fs.mkdirSync(selected);
  fs.mkdirSync(other);
  let starts = 0;
  let stops = 0;
  const options = {
    dataDirectory: () => data,
    startAccess(bookmark) {
      assert.equal(bookmark, 'selected-bookmark');
      starts++;
      return () => { stops++; };
    },
  };
  try {
    const session = createSandboxFolders(options);
    assert.equal(session.hasAccess(selected), false);
    assert.equal(await session.authorize(selected, async () => ({ canceled: true })), false);
    assert.equal(await session.authorize(selected, async () => ({ filePaths: [other], bookmarks: ['wrong'] })), false);
    assert.equal(await session.authorize(selected, async () => ({ filePaths: [selected], bookmarks: [''] })), false);
    assert.equal(starts, 0);

    const authorized = await Promise.all([
      session.authorize(selected, async () => ({ filePaths: [selected], bookmarks: ['selected-bookmark'] })),
      session.authorize(selected, async () => { throw new Error('Duplicate folder picker'); }),
    ]);
    assert.deepEqual(authorized, [true, true]);
    assert.equal(session.hasAccess(selected), true);
    assert.equal(session.hasAccess(other), false);
    assert.equal(starts, 1);
    session.release();
    assert.equal(stops, 1);

    const restarted = createSandboxFolders(options);
    assert.equal(restarted.hasAccess(other), false);
    assert.equal(restarted.hasAccess(selected), true);
    assert.equal(restarted.hasAccess(selected), true);
    assert.equal(starts, 2);
    restarted.release();
    assert.equal(stops, 2);

    // A parent-folder grant covers nested folders, so pages inside it never prompt again.
    const parent = path.join(root, 'parent');
    const nested = path.join(parent, 'site', 'pages');
    fs.mkdirSync(nested, { recursive: true });
    const parentOptions = { dataDirectory: () => data, startAccess: () => () => {} };
    const scoped = createSandboxFolders(parentOptions);
    assert.equal(scoped.hasAnyFolder(), true);
    const attempts = [];
    assert.equal(await scoped.authorize(nested, async (directory, state) => {
      attempts.push(state);
      return state.attempt === 0
        ? { filePaths: [other], bookmarks: ['wrong'] }
        : { filePaths: [parent], bookmarks: ['parent-bookmark'] };
    }), true);
    assert.deepEqual(attempts, [{ attempt: 0, mismatch: null }, { attempt: 1, mismatch: other }]);
    assert.equal(scoped.hasAccess(path.join(parent, 'site')), true);
    assert.equal(scoped.hasAccess(path.join(root, 'parent-sibling')), false);
    scoped.release();
    const reopened = createSandboxFolders(parentOptions);
    assert.equal(reopened.hasAccess(nested), true);
    assert.equal(await reopened.authorize(nested, async () => { throw new Error('Must not prompt'); }), true);

    // Repeated wrong picks stop after a few attempts instead of looping forever.
    let wrongPicks = 0;
    assert.equal(await reopened.authorize(other, async () => {
      wrongPicks++;
      return { filePaths: [nested], bookmarks: ['nested'] };
    }), false);
    assert.equal(wrongPicks, 3);

    // First-run setup grants any folder the user picks.
    const fresh = createSandboxFolders({ dataDirectory: () => path.join(root, 'fresh'), startAccess: () => () => {} });
    assert.equal(fresh.hasAnyFolder(), false);
    assert.equal(await fresh.addFolder(async () => ({ canceled: true })), null);
    assert.equal(await fresh.addFolder(async () => ({ filePaths: [other], bookmarks: ['other-bookmark'] })), fs.realpathSync.native(other));
    assert.equal(fresh.hasAnyFolder(), true);
    assert.equal(fresh.hasAccess(other), true);
    reopened.release();
    fresh.release();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.stdout.write('sandbox-folders-regression-test: consent, parent grants, retries, persistence and scope cleanup passed\n');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
