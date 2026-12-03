'use strict';

const { execFile, execFileSync } = require('node:child_process');
const path = require('node:path');
const { promisify } = require('node:util');
const { build } = require('../package.json');

const run = promisify(execFile);
const developerId = '=anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';

if (process.platform !== 'darwin') {
  throw new Error('Clay release signing requires macOS.');
}

const keychainIdentities = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' });
const developerIds = Array.from(keychainIdentities.matchAll(/"Developer ID Application: (.+)"/g), match => match[1]);
const identityHint = process.env.CSC_NAME;
const matchingIds = developerIds.filter(name => !identityHint || name.includes(identityHint));
if (matchingIds.length === 0) {
  throw new Error('No matching Developer ID Application certificate with a private key in the local keychain.');
}
if (matchingIds.length > 1) {
  throw new Error('Multiple Developer ID Application identities match. Set CSC_NAME to select one.');
}

const notaryProfile = process.env.APPLE_KEYCHAIN_PROFILE;
if (!notaryProfile) {
  throw new Error('Set APPLE_KEYCHAIN_PROFILE to the notarytool keychain profile for this release.');
}

module.exports = {
  ...build,
  directories: { ...build.directories, output: 'dist/signed' },
  forceCodeSigning: true,
  mac: {
    ...build.mac,
    identity: matchingIds[0],
    type: 'distribution',
    hardenedRuntime: true,
    notarize: false,
    // The framework signature seals these data files as resources.
    signIgnore: '\\.lproj/locale\\.pak$',
  },
  dmg: { ...build.dmg, sign: true, writeUpdateInfo: false },
  afterSign({ appOutDir }) {
    const app = path.join(appOutDir, `${build.productName}.app`);
    execFileSync('codesign', ['--verify', '--deep', '--strict', '-R', developerId, app], { stdio: 'inherit' });
  },
  async afterAllArtifactBuild({ artifactPaths }) {
    const images = artifactPaths.filter(file => path.extname(file) === '.dmg');
    if (images.length === 0) throw new Error('No DMG was built for notarization.');

    await Promise.all(images.map(async image => {
      await run('codesign', ['--verify', '-R', developerId, image]);
      const options = ['--keychain-profile', notaryProfile, '--output-format', 'json'];
      const submission = await run('xcrun', ['notarytool', 'submit', image, ...options]);
      const { id } = JSON.parse(submission.stdout);
      console.log(`Submitted ${path.basename(image)} to Apple for notarization (${id})`);
      const result = await run('xcrun', ['notarytool', 'wait', id, ...options]);
      const { status } = JSON.parse(result.stdout);
      if (status !== 'Accepted') throw new Error(`Apple returned ${status} for ${path.basename(image)} (${id}).`);
      await run('xcrun', ['stapler', 'staple', image]);
      await run('xcrun', ['stapler', 'validate', image]);
      console.log(`Verified notarization ticket on ${path.basename(image)}`);
    }));
  },
};
