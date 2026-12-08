import { normalizeLicense } from './licenses';
import { Ecosystem, Package } from './types';
import { exec, unique } from './util';

export type SyftArtifact = {
    name: string;
    version: string;
    type: string;
    purl?: string;
    licenses?: { value?: string; spdxExpression?: string }[];
    locations?: { path: string }[];
};

// Lockfiles describe everything we need; these folders only hold installed copies,
// build output or tooling, and scanning them adds noise (gradle-wrapper.jar, hermesc DLLs…).
const EXCLUDES = [
    '**/node_modules/**',
    // Yarn Berry's zip cache / unplugged packages and pnpm's store are installed copies
    // too; syft would otherwise open the zips and report jars bundled in npm packages.
    '**/.yarn/**',
    '**/.pnpm-store/**',
    '**/Pods/**',
    '**/build/**',
    '**/.build/**',
    '**/.dart_tool/**',
    '**/.gradle/**',
    '**/DerivedData/**',
    '**/.git/**',
    '**/gradle/wrapper/**',
];

// CI workflow actions, loose binaries and file metadata aren't app dependencies.
const SKIP_CATALOGERS = ['-github', '-binary', '-file', '-apple-app-bundle-cataloger'];

const ECOSYSTEMS: Record<string, Ecosystem> = {
    npm: 'npm',
    'dart-pub': 'pub',
    pod: 'cocoapods',
    swift: 'swift',
    'java-archive': 'maven',
};

export const scanDirectory = async (
    syft: string,
    dir: string,
    options: { dev: boolean },
): Promise<SyftArtifact[]> => {
    const args = [
        'scan',
        `dir:${dir}`,
        '--quiet',
        '--output',
        'syft-json',
        '--select-catalogers',
        SKIP_CATALOGERS.join(','),
        ...EXCLUDES.flatMap((e) => ['--exclude', e]),
    ];
    const result = await exec(syft, args, {
        env: {
            ...process.env,
            SYFT_CHECK_FOR_APP_UPDATE: 'false',
            SYFT_JAVASCRIPT_INCLUDE_DEV_DEPENDENCIES: String(options.dev),
        },
    });
    if (result.code !== 0) {
        throw new Error(`syft failed: ${result.stderr.trim()}`);
    }
    return JSON.parse(result.stdout).artifacts ?? [];
};

export const toPackage = (artifact: SyftArtifact): Package => ({
    ecosystem: ECOSYSTEMS[artifact.type] ?? artifact.type,
    name: artifact.name,
    version: artifact.version,
    licenses: unique(
        (artifact.licenses ?? [])
            .map((l) => normalizeLicense(l.spdxExpression || l.value))
            .filter((l) => l !== ''),
    ),
    purl: artifact.purl || undefined,
    direct: true,
    source: (artifact.locations?.[0]?.path ?? '').replace(/^\//, ''),
});
