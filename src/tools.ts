import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { exec, log } from './util';

export type ToolName = 'syft' | 'grant';

// Pinned releases of https://github.com/anchore/syft and https://github.com/anchore/grant.
// Checksums come from each release's <tool>_<version>_checksums.txt.
// To upgrade: bump the version, paste the new checksums, run the tests.
export const TOOLS: Record<
    ToolName,
    { version: string; checksums: Record<string, string> }
> = {
    syft: {
        version: '1.57.2',
        checksums: {
            darwin_amd64:
                '73c6100bc43fbcc1c99aed3428d859c6289c4076be7e296dde7e427324c15908',
            darwin_arm64:
                '38afbcc03a9d9afac2d7572432fd2c435e051e03930582ea90f4710ffb515224',
            linux_amd64:
                'ad92bd3ec1b94a3df01d4d0aec199afa9c42b72e86da436ff5f837914d32706b',
            linux_arm64:
                '8efe605309c98798e1ee0cffdcf8c05ca26819b4cd44c0b03650f1e963e9bdb6',
            windows_amd64:
                '0a10e03ffd124c304fd7e7491262dba2e5f68eb12378b106d7525146675b2e3a',
            windows_arm64:
                '7f3cace29c2a7d2478de834aaa42663b8dbf82c9e8abc6a0917b437584ea54e1',
        },
    },
    grant: {
        version: '0.8.0',
        checksums: {
            darwin_amd64:
                'daeafa831d32f42d0a097aa8b5e271d654923150b320642685a6a9c03927dd93',
            darwin_arm64:
                '9c550f7b7be6bf1c5e367974b454c2446ef327ceba442ba498edf1f87bdf7734',
            linux_amd64:
                'd0e545dd4ce42566c1a0fc97c355777a4ad0375f67508359ade40d1d80a11074',
            linux_arm64:
                'be8f254217797aeedbc2211fbf9f6160b3f871891a511b2fddb1b2326fed44d6',
            windows_amd64:
                '10bd6ffd58702cb38ad82f497f6fc50fc2d12947ee7d68721c5b04485fb920a5',
            windows_arm64:
                '324cb8ca034b843686671562431357b09d9a8cfd30ef5627b3b037870a5da390',
        },
    },
};

export const platformKey = (
    platform: string = process.platform,
    arch: string = process.arch,
) => {
    const osName = (
        { darwin: 'darwin', linux: 'linux', win32: 'windows' } as Record<
            string,
            string
        >
    )[platform];
    const cpu = ({ x64: 'amd64', arm64: 'arm64' } as Record<string, string>)[
        arch
    ];
    return osName && cpu ? `${osName}_${cpu}` : null;
};

export const assetName = (tool: ToolName, version: string, key: string) =>
    `${tool}_${version}_${key}.${key.startsWith('windows') ? 'zip' : 'tar.gz'}`;

export const cacheDir = () => {
    if (process.env.FINDL_CACHE_DIR) {
        return process.env.FINDL_CACHE_DIR;
    }
    const home = os.homedir();
    switch (process.platform) {
        case 'win32':
            return path.join(
                process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'),
                'findl',
                'Cache',
            );
        case 'darwin':
            return path.join(home, 'Library', 'Caches', 'findl');
        default:
            return path.join(
                process.env.XDG_CACHE_HOME ?? path.join(home, '.cache'),
                'findl',
            );
    }
};

const exeName = (tool: ToolName) =>
    process.platform === 'win32' ? `${tool}.exe` : tool;

const findOnPath = (exe: string) => {
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
        const candidate = path.join(dir, exe);
        if (dir && fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return null;
};

/** Downloads the pinned release of `tool`, verifies its checksum and installs the binary at `destination`. */
export const installTool = async (tool: ToolName, destination: string) => {
    const { version, checksums } = TOOLS[tool];
    const key = platformKey();
    if (!key || !checksums[key]) {
        throw new Error(`no ${tool} build for ${process.platform}/${process.arch}`);
    }
    const asset = assetName(tool, version, key);
    const url = `https://github.com/anchore/${tool}/releases/download/v${version}/${asset}`;

    log.info(`Downloading ${tool} ${version}…`);
    const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    if (!res.ok) {
        throw new Error(`${url} returned ${res.status}`);
    }
    const archive = Buffer.from(await res.arrayBuffer());
    const sha = crypto.createHash('sha256').update(archive).digest('hex');
    if (sha !== checksums[key]) {
        throw new Error(`checksum mismatch for ${asset}`);
    }

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'findl-'));
    try {
        const archivePath = path.join(tmp, asset);
        fs.writeFileSync(archivePath, archive);
        // bsdtar (macOS, Windows 10+) and GNU tar both handle .tar.gz; bsdtar also handles .zip.
        const exe = exeName(tool);
        const result = await exec('tar', ['-xf', archivePath, '-C', tmp, exe]);
        if (result.code !== 0) {
            throw new Error(`couldn't extract ${asset}: ${result.stderr.trim()}`);
        }
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        const staged = `${destination}.${process.pid}.tmp`;
        fs.copyFileSync(path.join(tmp, exe), staged);
        fs.chmodSync(staged, 0o755);
        fs.renameSync(staged, destination);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
};

// The package root: lib/index.js and src/tools.ts both sit one level down.
const packageRoot = path.resolve(__dirname, '..');

/** Where the postinstall script puts the pinned binaries, inside the installed package. */
export const vendorPath = (tool: ToolName) =>
    path.join(packageRoot, 'vendor', `${tool}-${TOOLS[tool].version}`, exeName(tool));

const cachePath = (tool: ToolName) =>
    path.join(cacheDir(), `${tool}-${TOOLS[tool].version}`, exeName(tool));

export const isDevCheckout = () => fs.existsSync(path.join(packageRoot, 'src', 'tools.ts'));

/**
 * Returns a path to a usable syft/grant binary. Order:
 * FINDL_<TOOL>_PATH env → installed with the package (postinstall) → cached
 * download → fresh download (if the install skipped scripts) → PATH.
 */
export const resolveTool = async (tool: ToolName): Promise<string> => {
    const override = process.env[`FINDL_${tool.toUpperCase()}_PATH`];
    if (override) {
        return override;
    }

    const { version } = TOOLS[tool];
    const installed = [vendorPath(tool), cachePath(tool)].find((p) => fs.existsSync(p));
    if (installed) {
        return installed;
    }

    try {
        await installTool(tool, cachePath(tool));
        return cachePath(tool);
    } catch (e) {
        log.warn(`Couldn't download ${tool} ${version}: ${(e as Error).message}`);
    }

    const onPath = findOnPath(exeName(tool));
    if (onPath) {
        log.warn(`Using ${onPath} instead (findl is tested with ${tool} ${version}).`);
        return onPath;
    }

    throw new Error(
        `findl needs ${tool}. Install it (https://github.com/anchore/${tool}#installation) or set FINDL_${tool.toUpperCase()}_PATH.`,
    );
};
