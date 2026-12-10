/* 运行视图的路径边界(纯 Node,不需要显示器):clay-run:// 的 URL 路径只能落到
 * 项目根目录内的真实文件上。 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { resolveProjectFile, mimeOf } = require('../run-view');

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'clay-run-view-test-')));
const root = path.join(dir, 'site');
try {
  fs.mkdirSync(path.join(root, 'docs', '子目录'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'site-evil'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'secret');
  fs.writeFileSync(path.join(dir, 'site-evil', 'x.txt'), 'evil');
  fs.writeFileSync(path.join(root, 'about.html'), 'about');
  fs.writeFileSync(path.join(root, 'docs', 'index.html'), 'docs');
  fs.writeFileSync(path.join(root, 'docs', '子目录', '页面 1.html'), 'cjk');

  assert.strictEqual(resolveProjectFile(root, '/about.html'), path.join(root, 'about.html'));
  assert.strictEqual(resolveProjectFile(root, '/docs/'), path.join(root, 'docs', 'index.html'), 'directory falls back to index.html');
  assert.strictEqual(resolveProjectFile(root, '/' + encodeURIComponent('docs') + '/' + encodeURIComponent('子目录') + '/' + encodeURIComponent('页面 1.html')),
    path.join(root, 'docs', '子目录', '页面 1.html'));
  assert.strictEqual(resolveProjectFile(root, '/missing.html'), null);
  assert.strictEqual(resolveProjectFile(root, '/../secret.txt'), null, 'parent traversal');
  assert.strictEqual(resolveProjectFile(root, '/%2e%2e/secret.txt'), null, 'encoded traversal');
  assert.strictEqual(resolveProjectFile(root, '/..%2fsecret.txt'), null, 'encoded separator traversal');
  assert.strictEqual(resolveProjectFile(root, '/../site-evil/x.txt'), null, 'sibling with shared prefix');
  assert.strictEqual(resolveProjectFile(root, '/a%00.html'), null, 'null byte');
  assert.strictEqual(resolveProjectFile(root, '/%E0%A4%A'), null, 'malformed encoding');
  assert.strictEqual(resolveProjectFile('', '/about.html'), null, 'no root');

  let linked = false;
  try {
    fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(root, 'leak.txt'));
    fs.symlinkSync(dir, path.join(root, 'up'), 'dir');
    linked = true;
  } catch (err) { /* Windows 无符号链接权限时跳过 */ }
  if (linked) {
    assert.strictEqual(resolveProjectFile(root, '/leak.txt'), null, 'file symlink escape');
    assert.strictEqual(resolveProjectFile(root, '/up/secret.txt'), null, 'directory symlink escape');
  }

  assert.strictEqual(mimeOf('a.CSS'), 'text/css; charset=utf-8');
  assert.strictEqual(mimeOf('a.woff2'), 'font/woff2');
  assert.strictEqual(mimeOf('a.unknown'), 'application/octet-stream');
  console.log('run-view regression: ok');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
