import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Octokit } from '@octokit/rest';
import { Arch, Platform, build as electronBuild } from 'electron-builder';
import type { Configuration } from 'electron-builder';
import canaryConfig from '../../electron-builder.canary.config.ts';
import stableConfig from '../../electron-builder.config.ts';
import {
  duplicateChannelManifests,
  findManifests,
  mergeUpdateManifests,
  resolvePublishChannels,
} from './lib/artifacts.ts';
import {
  createGitHubPackageConfig,
  createLocalFastPackageConfig,
  createReleaseBuildConfig,
  FAST_BUILD_OUTPUT,
} from './lib/build-config.ts';
import { GITHUB_OWNER, GITHUB_REPO, requireEnv } from './lib/config.ts';
import { retainDesktopRuntimeDependencies } from './lib/deploy-runtime-dependencies.ts';
import { exec } from './lib/exec.ts';
import { verifyLanguageServerAssets } from './lib/language-servers.ts';
import {
  prepareMacArm64Prebuilds,
  prepareSqlite,
  verifyPackagedMacArm64NativeModules,
} from './lib/local-fast-native.ts';
import { fail, info, step, warn } from './lib/log.ts';
import {
  packagedLanguageServerApp,
  verifyPackagedLanguageServers,
  type PackagedLanguageServerApp,
} from './lib/packaged-language-servers.ts';
import { releaseHasOwnership } from './lib/release-ownership.ts';
import { resolveReleaseVersion } from './lib/version.ts';
import type { ReleaseChannel } from './lib/version.ts';

const { values } = parseArgs({
  options: {
    platform: { type: 'string' },
    arch: { type: 'string', default: 'both' },
    targets: { type: 'string' },
    config: { type: 'string', default: 'electron-builder.config.ts' },
    channel: { type: 'string', default: 'stable' },
    'release-id': { type: 'string' },
    'package-only': { type: 'boolean' },
    'local-fast': { type: 'boolean' },
  },
  strict: true,
});

const platform = values.platform;
if (!platform || !['mac', 'linux', 'win'].includes(platform)) {
  fail(
    'Usage: build.ts --platform mac|linux|win [--arch arm64|x64|both] [--targets dmg,zip] [--config electron-builder.config.ts] [--channel stable|canary] (--release-id id | --package-only [--local-fast])'
  );
}

const channel = (values.channel ?? 'stable') as ReleaseChannel;
if (!['stable', 'canary'].includes(channel)) {
  fail(`Unknown channel "${channel}"; must be "stable" or "canary"`);
}

const archInput = values.arch ?? 'both';
if (!['x64', 'arm64', 'both'].includes(archInput)) {
  fail(`Unknown arch: ${archInput}`);
}
const archs: Array<'x64' | 'arm64'> =
  archInput === 'both' ? ['x64', 'arm64'] : [archInput as 'x64' | 'arm64'];

const defaultTargets: Record<string, string[]> = {
  mac: ['dmg', 'zip'],
  linux: ['AppImage', 'deb', 'rpm'],
  win: ['nsis', 'msi'],
};
const targetList = values.targets ? values.targets.split(',') : defaultTargets[platform];
const localFast = values['local-fast'] === true;
if (
  localFast &&
  (!values['package-only'] ||
    platform !== 'mac' ||
    archInput !== 'arm64' ||
    values.targets !== 'dmg' ||
    process.platform !== 'darwin' ||
    process.arch !== 'arm64')
) {
  fail(
    '--local-fast requires a native Apple Silicon Mac and --platform mac --arch arm64 --targets dmg --package-only'
  );
}

const platformMap: Record<string, Platform> = {
  mac: Platform.MAC,
  linux: Platform.LINUX,
  win: Platform.WINDOWS,
};

const archMap: Record<string, Arch> = {
  x64: Arch.x64,
  arm64: Arch.arm64,
};

const ebPlatform = platformMap[platform];

const { version: overrideVersion, tag, isCanary } = resolveReleaseVersion(channel);
if (isCanary) {
  info(`Canary build: packaging as version ${overrideVersion} (tag ${tag})`);
}

if (values['package-only']) {
  if (values['release-id'] !== undefined) fail('--package-only cannot be used with --release-id');
} else {
  const releaseId = Number(values['release-id']);
  if (!Number.isSafeInteger(releaseId) || releaseId <= 0) {
    fail('--release-id must be a positive integer from prepare-release');
  }
  const octokit = new Octokit({ auth: requireEnv('GH_TOKEN') });
  const { data: draft } = await octokit.rest.repos.getRelease({
    owner: GITHUB_OWNER,
    repo: GITHUB_REPO,
    release_id: releaseId,
  });
  const ownership = {
    runId: requireEnv('GITHUB_RUN_ID'),
    sha: requireEnv('GITHUB_SHA'),
  };
  if (!draft.draft || draft.tag_name !== tag || !releaseHasOwnership(draft.body, ownership)) {
    fail(`Release ${releaseId} is not the owned ${tag} draft for this workflow run and commit`);
  }
  if (draft.target_commitish !== ownership.sha) {
    fail(`Release ${releaseId} targets ${draft.target_commitish}, expected ${ownership.sha}`);
  }
}

const electronVersion = exec(`node -p "require('electron/package.json').version"`);

const configName = basename(values.config ?? 'electron-builder.config.ts');
const channelConfig: Configuration =
  configName === 'electron-builder.config.ts'
    ? stableConfig
    : configName === 'electron-builder.canary.config.ts'
      ? canaryConfig
      : fail(`Unknown electron-builder config "${configName}"`);
const baseConfig = values['package-only']
  ? createGitHubPackageConfig(
      channelConfig,
      process.env.GITHUB_REPOSITORY ?? `${GITHUB_OWNER}/${GITHUB_REPO}`
    )
  : channelConfig;
const publishArray = Array.isArray(baseConfig.publish)
  ? baseConfig.publish
  : baseConfig.publish
    ? [baseConfig.publish]
    : [];
const { githubChannel, r2Channel } = resolvePublishChannels(
  publishArray as Array<Record<string, unknown>>
);
const collectedManifests = new Map<string, string[]>();
const buildStarted = performance.now();
let stageStarted = buildStarted;
function recordFastStage(label: string): void {
  if (!localFast) return;
  const now = performance.now();
  info(`[fast-build] ${label}: ${((now - stageStarted) / 1000).toFixed(1)}s`);
  stageStarted = now;
}

const workspaceRoot = resolve(process.cwd(), '../..');
const deployDir = mkdtempSync(join(workspaceRoot, '.emdash-deploy-'));
try {
  step('Creating deployment directory with production dependencies');
  if (localFast) {
    // Don't repeat workspace postinstall during staging. Native preparation and
    // verification below operate on the actual deployment, not workspace binaries.
    execFileSync(
      'pnpm',
      [
        '--filter',
        '@ply/ply-desktop',
        'deploy',
        '--legacy',
        '--prod',
        '--ignore-scripts',
        deployDir,
      ],
      {
        cwd: workspaceRoot,
        stdio: 'inherit',
      }
    );
  } else {
    exec(`pnpm --filter @ply/ply-desktop deploy --legacy --prod ${deployDir}`, {
      cwd: workspaceRoot,
      echo: true,
    });
  }
  verifyLanguageServerAssets(deployDir);
  recordFastStage('Deploy dependencies');

  step('Copying built assets into deployment directory');
  cpSync('out', join(deployDir, 'out'), { recursive: true });
  cpSync('drizzle', join(deployDir, 'drizzle'), { recursive: true });
  if (values['package-only']) retainDesktopRuntimeDependencies(deployDir);
  recordFastStage('Stage compiled assets');

  for (const arch of archs) {
    step(`Building ${platform} ${targetList.join(' ')} for ${arch}`);

    if (localFast) {
      prepareMacArm64Prebuilds(deployDir);
      const sqlite = prepareSqlite(workspaceRoot, deployDir, electronVersion, () => {
        info('[fast-build] SQLite cache miss: rebuilding for Electron');
        execFileSync(
          process.execPath,
          [
            '--experimental-strip-types',
            'scripts/release/rebuild-native.ts',
            '--arch',
            arch,
            '--deploy-dir',
            deployDir,
            '--sqlite-only',
          ],
          { stdio: 'inherit' }
        );
      });
      if (sqlite === 'prebuild') info('[fast-build] Using the macOS arm64 SQLite prebuild');
      if (sqlite === 'hit') info('[fast-build] SQLite cache hit');
      recordFastStage('Prepare native modules');
    } else {
      exec(
        `node --experimental-strip-types scripts/release/rebuild-native.ts --arch ${arch} --deploy-dir ${deployDir}`,
        { echo: true }
      );
    }

    const archEnum = archMap[arch];
    if (!archEnum) fail(`Unknown arch: ${arch}`);

    const buildTargets = ebPlatform.createTarget(targetList, archEnum);
    const config = createReleaseBuildConfig(
      localFast ? createLocalFastPackageConfig(baseConfig) : baseConfig,
      electronVersion,
      isCanary ? overrideVersion : undefined
    );
    const packagedApps: PackagedLanguageServerApp[] = [];

    // dmg-builder reads the zlib level from the environment, independently of ASAR compression.
    if (localFast) process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL = '1';
    await electronBuild({
      targets: buildTargets,
      config: {
        ...config,
        afterPack: async (context) => {
          packagedApps.push(packagedLanguageServerApp(context));
          recordFastStage('Assemble app');
        },
        ...(localFast && { afterSign: async () => recordFastStage('Sign app') }),
      },
      projectDir: deployDir,
      // Platform verification and notarization must run against the exact bytes that ship.
      // A later explicit step uploads those final files to the owned GitHub draft.
      publish: 'never',
    });
    recordFastStage('Create DMG');

    if (arch === process.arch && ebPlatform.nodeName === process.platform) {
      if (packagedApps.length !== 1)
        fail('Expected one finished app for language-server verification');
      step('Verifying bundled language servers in the finished app with an empty PATH');
      await verifyPackagedLanguageServers(packagedApps[0]);
      recordFastStage('Verify packaged language servers');
      if (localFast) {
        step('Verifying packaged native modules and PTY');
        verifyPackagedMacArm64NativeModules(packagedApps[0]);
        recordFastStage('Verify packaged native modules');
      }
    } else {
      warn(
        `Cannot execute the ${platform}/${arch} app on this host; language-server runtime verification requires a matching host`
      );
    }

    for (const manifest of localFast
      ? []
      : findManifests(githubChannel, join(deployDir, 'release'))) {
      const name = basename(manifest);
      const versions = collectedManifests.get(name) ?? [];
      versions.push(readFileSync(manifest, 'utf8'));
      collectedManifests.set(name, versions);
    }

    info(`Built ${platform} ${targetList.join(' ')} for ${arch}`);
  }

  if (localFast) {
    step('Moving verified local artifacts to app directory');
    rmSync(FAST_BUILD_OUTPUT, { recursive: true, force: true });
    // A same-workspace rename avoids copying the entire app and preserves framework symlinks.
    renameSync(join(deployDir, FAST_BUILD_OUTPUT), FAST_BUILD_OUTPUT);
    recordFastStage('Move artifacts');
  } else {
    for (const [name, manifests] of collectedManifests) {
      writeFileSync(join(deployDir, 'release', name), mergeUpdateManifests(manifests));
    }

    step('Copying release artifacts to app directory');
    rmSync('release', { recursive: true, force: true });
    // Keep the macOS app's relative framework symlinks valid after deployDir is removed.
    cpSync(join(deployDir, 'release'), 'release', {
      recursive: true,
      verbatimSymlinks: platform === 'mac',
    });

    step('Preparing GitHub and R2 channel manifests');
    const generatedManifests = findManifests(githubChannel);
    if (r2Channel && githubChannel !== r2Channel) {
      const duplicated = duplicateChannelManifests(githubChannel, r2Channel);
      if (duplicated.length > 0) {
        info(`Duplicated ${duplicated.length} manifest(s): "${githubChannel}" → "${r2Channel}"`);
        generatedManifests.push(...duplicated);
      } else {
        warn(`No "${githubChannel}" manifests found to duplicate for R2 channel "${r2Channel}"`);
      }
    }
    info(
      `Prepared ${generatedManifests.length} local update manifest(s) for post-verification upload`
    );
  }
} finally {
  rmSync(deployDir, { recursive: true, force: true });
  recordFastStage('Clean staging directory');
  if (localFast)
    info(
      `[fast-build] Packaging total: ${((performance.now() - buildStarted) / 1000).toFixed(1)}s`
    );
}
