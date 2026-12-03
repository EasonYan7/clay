'use strict';

const { execFileSync } = require('node:child_process');
const { X509Certificate } = require('node:crypto');
const path = require('node:path');
const { Arch, Platform, build } = require('electron-builder');
const { build: base } = require('../package.json');

function readIdentities(policy) {
  const output = execFileSync('security', ['find-identity', '-v', '-p', policy], { encoding: 'utf8' });
  return Array.from(output.matchAll(/^\s*\d+\) ([A-F0-9]{40}) "(.+)"\s*$/gm), ([, hash, name]) => ({ hash, name }));
}

function signingOptions(target) {
  const profile = process.env.CLAY_MAS_PROFILE;
  if (!profile) throw new Error('Set CLAY_MAS_PROFILE to the macOS provisioning profile for com.clay.editor.');
  const provisioningProfile = path.resolve(profile);
  const decoded = execFileSync('security', ['cms', '-D', '-i', provisioningProfile]);
  const extract = (key, format = 'raw') => execFileSync('plutil', ['-extract', key, format, '-o', '-', '-'], {
    input: decoded,
    encoding: 'utf8',
  }).trim();
  const team = extract('TeamIdentifier.0');
  const entitlements = JSON.parse(extract('Entitlements', 'json'));
  const development = target === 'mas-dev';
  const identifier = entitlements['com.apple.application-identifier'];
  if (!(identifier === `${team}.${base.appId}` || (development && identifier === `${team}.*`))
    || entitlements['com.apple.developer.team-identifier'] !== team
    || !JSON.parse(extract('Platform', 'json')).includes('OSX')) {
    throw new Error(`The profile must be for macOS and the explicit App ID ${base.appId}.`);
  }
  if (Date.parse(extract('ExpirationDate')) <= Date.now()) throw new Error('The provisioning profile has expired.');
  const hasDevices = (() => {
    try { return Number(extract('ProvisionedDevices')) > 0; } catch (err) { return false; }
  })();
  if (hasDevices !== development) {
    throw new Error(`Select a macOS ${development ? 'development' : 'App Store Connect distribution'} profile for this build.`);
  }

  const fingerprints = new Set(Array.from({ length: Number(extract('DeveloperCertificates')) }, (_, index) =>
    new X509Certificate(Buffer.from(extract(`DeveloperCertificates.${index}`), 'base64')).fingerprint.replace(/:/g, '')));
  const certificateType = development ? /^(Apple Development|Mac Developer): / : /^(Apple Distribution|3rd Party Mac Developer Application): /;
  const identities = readIdentities('codesigning').filter(({ name }) => certificateType.test(name)
    && (development || name.endsWith(`(${team})`)));
  const identity = identities.find(({ hash }) => fingerprints.has(hash));
  if (!identity) throw new Error('Install the signing certificate from the provisioning profile, together with its private key.');
  if (identities.filter(({ name }) => name === identity.name).length !== 1 || (!development && identities.length !== 1)) {
    throw new Error('The signing identity is ambiguous. Use a keychain with only the intended signing identity.');
  }
  if (!development && !readIdentities('basic').some(({ name }) =>
    name.startsWith('3rd Party Mac Developer Installer: ') && name.endsWith(`(${team})`))) {
    throw new Error('Install the Mac Installer Distribution certificate and its private key for the profile’s team.');
  }
  // electron-builder uses the same qualifier for the app and installer identities.
  return { provisioningProfile, identity: development ? identity.hash : team };
}

async function main() {
  if (process.platform !== 'darwin') throw new Error('Mac App Store builds require macOS.');
  const mode = process.argv[2];
  const unsigned = mode === 'unsigned';
  const target = unsigned ? 'mas' : mode;
  if (!['mas', 'mas-dev'].includes(target)) throw new Error('Select mas, mas-dev or unsigned.');
  const signing = unsigned ? { identity: null } : signingOptions(target);
  const artifacts = await build({
    targets: Platform.MAC.createTarget([target], Arch.arm64),
    publish: 'never',
    config: {
      ...base,
      ...(process.env.CLAY_MAS_BUILD_NUMBER ? { buildVersion: process.env.CLAY_MAS_BUILD_NUMBER } : {}),
      copyright: 'Copyright © 2026 EasonYan7',
      directories: { ...base.directories, output: `dist/${unsigned ? 'mas-unsigned' : target}` },
      forceCodeSigning: !unsigned,
      // Clay only has English and Chinese UI; extra .lproj folders make the App Store list dozens of languages.
      electronLanguages: ['en', 'zh_CN'],
      // App Store rejects arm64-only updates to apps that supported Intel unless they require macOS 13 (ITMS-90981).
      // electron-builder reads this from `mac`, also for mas targets.
      mac: { category: base.mac.category, minimumSystemVersion: '13.0' },
      mas: {
        ...signing,
        artifactName: '${productName}-${version}-mac-app-store.${ext}',
        entitlements: 'build/entitlements.mas.plist',
        entitlementsInherit: 'build/entitlements.mas.inherit.plist',
        signIgnore: '\\.lproj/locale\\.pak$',
      },
    },
  });
  if (target === 'mas' && !unsigned) {
    const packages = artifacts.filter(file => path.extname(file) === '.pkg');
    if (packages.length !== 1) throw new Error('Expected one signed Mac App Store installer.');
    execFileSync('pkgutil', ['--check-signature', packages[0]], { stdio: 'inherit' });
  }
}

main().catch(err => {
  console.error(err.message);
  process.exitCode = 1;
});
