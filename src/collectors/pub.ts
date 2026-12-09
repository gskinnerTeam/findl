import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import YAML from 'yaml';
import { githubLicense } from '../github';
import { normalizeLicense, readLicenseFile } from '../licenses';
import { Options, Package } from '../types';
import {
    cleanRepoUrl,
    fetchJSON,
    isOffline,
    log,
    mapLimit,
    readJSON,
    readText,
    unique,
} from '../util';

type LockEntry = {
    dependency?: string;
    source?: 'hosted' | 'git' | 'path' | 'sdk';
    description?: string | { url?: string; name?: string; path?: string };
};

type Pubspec = {
    description?: string;
    repository?: string;
    homepage?: string;
    dependencies?: Record<string, unknown>;
    dev_dependencies?: Record<string, unknown>;
};

type Graph = {
    roots: string[];
    packages: { name: string; dependencies?: string[]; devDependencies?: string[] }[];
};

/** Packages reachable from the roots' dependencies (plus dev_dependencies when `dev`). */
export const reachable = (graph: Graph, dev: boolean): Set<string> => {
    const byName = new Map(graph.packages.map((p) => [p.name, p]));
    const seen = new Set<string>();
    const queue: string[] = [];
    for (const root of graph.roots) {
        const node = byName.get(root);
        queue.push(...(node?.dependencies ?? []));
        if (dev) {
            queue.push(...(node?.devDependencies ?? []));
        }
    }
    while (queue.length > 0) {
        const name = queue.pop() as string;
        if (!seen.has(name)) {
            seen.add(name);
            queue.push(...(byName.get(name)?.dependencies ?? []));
        }
    }
    return seen;
};

/** Package roots on disk, from .dart_tool/package_config.json (written by `pub get`). */
const packageDirs = (dir: string): Map<string, string> => {
    const configPath = path.join(dir, '.dart_tool', 'package_config.json');
    const config = readJSON<{ packages: { name: string; rootUri: string }[] }>(
        configPath,
    );
    const base = pathToFileURL(configPath);
    return new Map(
        (config?.packages ?? []).map((p) => [
            p.name,
            fileURLToPath(new URL(p.rootUri, base)),
        ]),
    );
};

/** Dependency graph from .dart_tool/package_graph.json, or rebuilt from each package's pubspec.yaml. */
const loadGraph = (dir: string, dirs: Map<string, string>): Graph | null => {
    const graph = readJSON<Graph>(path.join(dir, '.dart_tool', 'package_graph.json'));
    if (graph) {
        return graph;
    }
    if (dirs.size === 0) {
        return null;
    }
    const root = YAML.parse(readText(path.join(dir, 'pubspec.yaml')) ?? '') as
        | (Pubspec & { name?: string })
        | null;
    if (!root?.name) {
        return null;
    }
    const packages = [...dirs.entries()].map(([name, pkgDir]) => {
        const spec = YAML.parse(readText(path.join(pkgDir, 'pubspec.yaml')) ?? '') as
            | Pubspec
            | null;
        return {
            name,
            dependencies: Object.keys(spec?.dependencies ?? {}),
            devDependencies: Object.keys(spec?.dev_dependencies ?? {}),
        };
    });
    return { roots: [root.name], packages };
};

type PubScore = { tags?: string[] };
type PubInfo = { latest?: { pubspec?: Pubspec } };

export const licenseFromTags = (tags: string[]) =>
    tags
        .filter((t) => t.startsWith('license:'))
        .map((t) => t.slice('license:'.length))
        .filter((t) => !['unknown', 'fsf-libre', 'osi-approved'].includes(t))
        .map(normalizeLicense);

export const enrichPub = async (
    pkgs: Package[],
    options: Options,
): Promise<Package[]> => {
    const kept: Package[] = [];
    const remote: Package[] = [];
    const gitHosted: Package[] = [];

    for (const source of unique(pkgs.map((p) => p.source))) {
        const dir = path.dirname(path.join(options.cwd, source));
        const lock = YAML.parse(readText(path.join(dir, 'pubspec.lock')) ?? '') as {
            packages?: Record<string, LockEntry>;
        } | null;
        const entries = lock?.packages ?? {};
        const dirs = packageDirs(dir);
        const graph = loadGraph(dir, dirs);
        const included = graph ? reachable(graph, options.dev) : null;
        if (!included && !options.dev) {
            log.warn(
                `${source}: run \`flutter pub get\` for accurate results; transitive dev dependencies may be listed.`,
            );
        }

        for (const pkg of pkgs.filter((p) => p.source === source)) {
            const entry = entries[pkg.name] ?? {};
            const isDev = entry.dependency === 'direct dev';
            if (included ? !included.has(pkg.name) : isDev && !options.dev) {
                continue;
            }
            pkg.direct = (entry.dependency ?? '').startsWith('direct');
            kept.push(pkg);

            if (entry.source === 'sdk') {
                pkg.licenses = ['BSD-3-Clause'];
                pkg.description = 'Part of the Flutter SDK.';
                pkg.url = 'https://github.com/flutter/flutter';
                continue;
            }
            if (entry.source === 'git' && typeof entry.description === 'object') {
                pkg.url = cleanRepoUrl(entry.description.url);
            }

            const pkgDir = dirs.get(pkg.name);
            if (pkgDir) {
                const license = readLicenseFile(pkgDir);
                if (license) {
                    pkg.licenses = [license];
                }
                const spec = YAML.parse(
                    readText(path.join(pkgDir, 'pubspec.yaml')) ?? '',
                ) as Pubspec | null;
                pkg.description ??= spec?.description?.trim();
                pkg.url ??= cleanRepoUrl(spec?.repository ?? spec?.homepage);
            }
            if (entry.source === 'hosted' && (pkg.licenses.length === 0 || !pkgDir)) {
                remote.push(pkg);
            } else if (entry.source === 'git' && pkg.licenses.length === 0) {
                gitHosted.push(pkg);
            }
        }

        const byName = new Map(kept.filter((k) => k.source === source).map((k) => [k.name, k]));
        for (const node of graph?.packages ?? []) {
            const pkg = byName.get(node.name);
            if (pkg) {
                pkg.dependsOn = (node.dependencies ?? [])
                    .map((d) => byName.get(d))
                    .filter((d): d is Package => d !== undefined);
            }
        }
    }

    if (remote.length > 0 && !isOffline()) {
        log.info(`Looking up ${remote.length} Dart packages on pub.dev…`);
        await mapLimit(remote, 8, async (pkg) => {
            const [score, info] = await Promise.all([
                pkg.licenses.length === 0
                    ? fetchJSON<PubScore>(`https://pub.dev/api/packages/${pkg.name}/score`)
                    : null,
                pkg.description
                    ? null
                    : fetchJSON<PubInfo>(`https://pub.dev/api/packages/${pkg.name}`),
            ]);
            if (score?.tags) {
                pkg.licenses = licenseFromTags(score.tags);
            }
            const spec = info?.latest?.pubspec;
            pkg.description ??= spec?.description?.trim();
            pkg.url ??= cleanRepoUrl(spec?.repository ?? spec?.homepage);
        });
    }

    if (gitHosted.length > 0 && !isOffline()) {
        await mapLimit(gitHosted, 4, async (pkg) => {
            const license = await githubLicense(pkg.url);
            if (license) {
                pkg.licenses = [license];
            }
        });
    }

    for (const pkg of kept) {
        pkg.url ??= `https://pub.dev/packages/${pkg.name}`;
    }
    return kept;
};
