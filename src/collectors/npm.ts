import * as fs from 'fs';
import * as path from 'path';
import { githubLicenseFiles, githubRepo } from '../github';
import { licensesAgree, normalizeLicense, pointsToFile, readLicenseFiles } from '../licenses';
import { Options, Package } from '../types';
import {
    cleanRepoUrl,
    fetchJSON,
    findFiles,
    isOffline,
    log,
    mapLimit,
    readJSON,
    unique,
} from '../util';

type Manifest = {
    name?: string;
    version?: string;
    description?: string;
    homepage?: string;
    license?: string | { type?: string };
    licenses?: unknown;
    repository?: string | { url?: string; directory?: string };
    /** The commit a version was published from (registry metadata only). */
    gitHead?: string;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
};

type LegacyLicense = string | { type?: string } | undefined;

const licenseValue = (l: LegacyLicense) => (typeof l === 'string' ? l : l?.type ?? '');

export const manifestLicenses = (m: Manifest): string[] => {
    // Old packages use `licenses` (an array, or sometimes a single object/string).
    const legacy = m.licenses as LegacyLicense | LegacyLicense[];
    const raw = m.license
        ? [licenseValue(m.license)]
        : (Array.isArray(legacy) ? legacy : [legacy]).map(licenseValue);
    return unique(raw.map(normalizeLicense).filter((l) => l !== ''));
};

const repositoryUrl = (m: Manifest) =>
    cleanRepoUrl(typeof m.repository === 'string' ? m.repository : m.repository?.url);

export const manifestUrl = (m: Manifest) => {
    const url = repositoryUrl(m);
    const directory =
        typeof m.repository === 'object' ? m.repository.directory : undefined;
    if (url && directory && url.includes('github.com')) {
        return `${url}/tree/HEAD/${directory.replace(/^\.?\//, '')}`;
    }
    return url ?? cleanRepoUrl(m.homepage);
};

/**
 * Compares the license a package declares with the license files it ships (or
 * its repo holds). When they disagree the package keeps both and is flagged, so
 * a wrong declaration can't quietly pass for the right one.
 */
export const crossCheck = (pkg: Package, found: string[], foundIn: string) => {
    if (found.length === 0) {
        return;
    }
    if (pkg.licenses.length === 0 || pkg.licenses.every(pointsToFile)) {
        pkg.licenses = found;
        return;
    }
    if (!licensesAgree(pkg.licenses, found)) {
        pkg.licenseConflict = [
            { source: 'package.json', licenses: pkg.licenses },
            { source: foundIn, licenses: found },
        ];
        pkg.licenses = unique([...pkg.licenses, ...found]);
    }
};

const apply = (pkg: Package, m: Manifest) => {
    pkg.description ??= m.description || undefined;
    pkg.url ??= manifestUrl(m);
    if (pkg.licenses.length === 0) {
        pkg.licenses = manifestLicenses(m);
    }
};

type Installed = { manifest: Manifest; dir: string };

/** Indexes every installed package.json under node_modules by name@version (and name). */
const indexNodeModules = (
    nodeModules: string,
    index: Map<string, Installed>,
    depth = 0,
) => {
    let entries: string[];
    try {
        entries = fs.readdirSync(nodeModules);
    } catch {
        return;
    }
    const visit = (dir: string) => {
        const m = readJSON<Manifest>(path.join(dir, 'package.json'));
        if (m?.name) {
            index.set(`${m.name}@${m.version}`, { manifest: m, dir });
            if (!index.has(m.name)) {
                index.set(m.name, { manifest: m, dir });
            }
        }
        if (depth < 8) {
            indexNodeModules(path.join(dir, 'node_modules'), index, depth + 1);
        }
    };
    for (const entry of entries) {
        if (entry.startsWith('.')) {
            continue;
        }
        if (entry.startsWith('@')) {
            for (const scoped of safeReaddir(path.join(nodeModules, entry))) {
                visit(path.join(nodeModules, entry, scoped));
            }
        } else {
            visit(path.join(nodeModules, entry));
        }
    }
};

const safeReaddir = (dir: string) => {
    try {
        return fs.readdirSync(dir);
    } catch {
        return [];
    }
};

export const enrichNpm = async (
    pkgs: Package[],
    options: Options,
): Promise<Package[]> => {
    if (pkgs.length === 0) {
        return pkgs;
    }
    const lockDirs = unique(
        pkgs.map((p) => path.dirname(path.join(options.cwd, p.source))),
    );

    // Direct dependencies: everything declared in a package.json (root + workspaces).
    const direct = new Set<string>();
    const local = new Set<string>(); // The project's own (workspace) packages.
    const index = new Map<string, Installed>();
    const topLevel = new Map<string, string>(); // name → version installed at the top of node_modules
    for (const dir of lockDirs) {
        for (const file of findFiles(dir, (n) => n === 'package.json')) {
            const m = readJSON<Manifest>(file);
            if (m?.name) {
                local.add(m.name);
            }
            for (const deps of [
                m?.dependencies,
                m?.optionalDependencies,
                options.dev ? m?.devDependencies : undefined,
            ]) {
                Object.keys(deps ?? {}).forEach((name) => direct.add(name));
            }
        }
        for (const name of direct) {
            const installed = readJSON<Manifest>(path.join(dir, 'node_modules', name, 'package.json'));
            if (installed?.version) {
                topLevel.set(name, installed.version);
            }
        }
        indexNodeModules(path.join(dir, 'node_modules'), index);
    }

    pkgs = pkgs.filter((p) => !local.has(p.name));
    const missing: Package[] = [];
    // Packages whose license files we've compared with what they declare.
    const checked = new Set<Package>();
    for (const pkg of pkgs) {
        // A direct dependency is the copy hoisted to the top of node_modules; other versions are transitive.
        const hoisted = topLevel.get(pkg.name);
        pkg.direct = direct.has(pkg.name) && (!hoisted || hoisted === pkg.version);
        // Only the exact version: another version's LICENSE says nothing about this one.
        const exact = index.get(`${pkg.name}@${pkg.version}`);
        const installed = exact ?? index.get(pkg.name);
        if (installed) {
            apply(pkg, installed.manifest);
        }
        if (exact) {
            const found = readLicenseFiles(exact.dir);
            crossCheck(pkg, found, 'LICENSE file');
            if (found.length > 0) {
                checked.add(pkg);
            }
        }
        // Transitive packages too: --check covers the whole tree.
        if (!installed || pkg.licenses.length === 0) {
            missing.push(pkg);
        }
    }

    // yarn v1 / berry / pnpm lockfiles don't carry licenses; without node_modules ask the registry.
    const published = new Map<Package, Manifest>();
    if (missing.length > 0 && !isOffline()) {
        log.info(`Looking up ${missing.length} npm packages on the registry…`);
        await mapLimit(missing, 8, async (pkg) => {
            const m = await fetchJSON<Manifest>(
                `https://registry.npmjs.org/${pkg.name}/${pkg.version}`,
            );
            if (m) {
                apply(pkg, m);
                published.set(pkg, m);
            }
        });
    }

    // Without a local copy, the repo at the commit the version was published from stands in for its LICENSE file.
    const fromRepo = [...published].filter(([pkg, m]) => !checked.has(pkg) && m.gitHead && githubRepo(repositoryUrl(m)));
    if (fromRepo.length > 0) {
        if (process.env.GITHUB_TOKEN) {
            log.info(`Checking ${fromRepo.length} npm packages' licenses against their GitHub repos…`);
            await mapLimit(fromRepo, 8, async ([pkg, m]) => {
                const directory = typeof m.repository === 'object' ? m.repository.directory : undefined;
                const found = await githubLicenseFiles(repositoryUrl(m), m.gitHead!, directory);
                crossCheck(pkg, found, `${githubRepo(repositoryUrl(m))} at ${m.gitHead!.slice(0, 7)}`);
            });
        } else {
            log.info(
                `Set GITHUB_TOKEN to also check ${fromRepo.length} npm packages' licenses against their GitHub repos (or install node_modules).`,
            );
        }
    }

    for (const pkg of pkgs) {
        pkg.url ??= `https://www.npmjs.com/package/${pkg.name}`;
    }
    return pkgs;
};
