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
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  process.stdout.write('sandbox-folders-regression-test: consent, persistence and scope cleanup passed\n');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
