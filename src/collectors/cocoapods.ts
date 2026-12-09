import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';
import YAML from 'yaml';
import { classifyLicenseText, normalizeLicense, readLicenseFile } from '../licenses';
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

type ExternalSource = { ':path'?: string; ':podspec'?: string; ':git'?: string };

type Podspec = {
    license?: string | { type?: string; text?: string };
    summary?: string;
    description?: string;
    homepage?: string;
    source?: { git?: string; http?: string };
};

export const rootName = (pod: string) => pod.split('/')[0];

const NODE_MODULES = /(?:^|[\\/])node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/;

/** Name of the npm package a local pod lives in, if any (e.g. "../node_modules/react-native-screens" → react-native-screens). */
export const npmPackageForPath = (podPath: string | undefined) =>
    podPath?.match(NODE_MODULES)?.[1]?.replace(/\\/g, '/');

const podName = (entry: string) => rootName(entry.split(' ')[0]);

/**
 * Direct pods: the ones the Podfile declares, plus the ones local/autolinked pods
 * declare (e.g. a podspec in ./modules/my-module or node_modules/some-rn-lib that
 * depends on a third-party SDK). Matches how Gradle project modules are treated.
 */
export const parsePodfileLock = (text: string) => {
    const lock = (YAML.parse(text) ?? {}) as {
        PODS?: (string | Record<string, string[]>)[];
        DEPENDENCIES?: string[];
        'EXTERNAL SOURCES'?: Record<string, ExternalSource>;
    };
    const external = lock['EXTERNAL SOURCES'] ?? {};
    const direct = new Set((lock.DEPENDENCIES ?? []).map(podName));
    // Root pod → root pods it depends on (subspecs collapse into their root pod).
    const graph = new Map<string, Set<string>>();
    for (const entry of lock.PODS ?? []) {
        if (typeof entry === 'string') {
            continue;
        }
        for (const [pod, deps] of Object.entries(entry)) {
            const name = podName(pod);
            const edges = graph.get(name) ?? new Set<string>();
            graph.set(name, edges);
            for (const dep of (deps ?? []).map(podName)) {
                if (dep !== name) {
                    edges.add(dep);
                }
            }
            if (external[name]) {
                (deps ?? []).forEach((d) => direct.add(podName(d)));
            }
        }
    }
    return { direct, external, graph };
};

/** Path of a podspec in the CocoaPods "trunk" layout: Specs/a/b/c/Name/version/Name.podspec.json. */
export const trunkSpecPath = (name: string, version: string) => {
    const hash = crypto.createHash('md5').update(name).digest('hex');
    return `Specs/${hash[0]}/${hash[1]}/${hash[2]}/${name}/${version}/${name}.podspec.json`;
};

const specLicense = (spec: Podspec): string | undefined => {
    if (typeof spec.license === 'string') {
        return normalizeLicense(spec.license);
    }
    if (spec.license?.type) {
        return normalizeLicense(spec.license.type);
    }
    return spec.license?.text ? classifyLicenseText(spec.license.text) : undefined;
};

const applySpec = (pkg: Package, spec: Podspec | null) => {
    if (!spec) {
        return;
    }
    const license = specLicense(spec);
    if (license && pkg.licenses.length === 0) {
        pkg.licenses = [license];
    }
    pkg.description ??= (spec.summary ?? spec.description)?.trim();
    pkg.url ??= cleanRepoUrl(spec.homepage ?? spec.source?.git);
};

export const enrichPods = async (
    pkgs: Package[],
    options: Options,
): Promise<Package[]> => {
    const kept: Package[] = [];
    const remote: Package[] = [];
    const skipped = new Set<string>();

    for (const source of unique(pkgs.map((p) => p.source))) {
        const lockFile = path.join(options.cwd, source);
        const dir = path.dirname(lockFile);
        const podsDir = path.join(dir, 'Pods');
        const { direct, external, graph } = parsePodfileLock(readText(lockFile) ?? '');
        const seen = new Set<string>();
        const fromLock: Package[] = [];

        for (const pkg of pkgs.filter((p) => p.source === source)) {
            const name = rootName(pkg.name);
            if (seen.has(name)) {
                continue; // Subspecs (e.g. React-Core/Default) collapse into their root pod.
            }
            seen.add(name);

            const ext = external[name];
            const localPath = ext?.[':path'] ?? ext?.[':podspec'];
            if (ext?.[':path'] || npmPackageForPath(localPath)) {
                // Local pods are your own code, generated code, or the native half of an
                // npm/pub package (node_modules/…, .symlinks/plugins/…) that's listed already.
                skipped.add(npmPackageForPath(localPath) ?? name);
                continue;
            }

            pkg.name = name;
            pkg.purl = `pkg:cocoapods/${name}@${pkg.version}`;
            pkg.direct = direct.has(name);
            kept.push(pkg);
            fromLock.push(pkg);

            applySpec(
                pkg,
                readJSON<Podspec>(path.join(podsDir, 'Local Podspecs', `${name}.podspec.json`)) ??
                    readJSON<Podspec>(
                        path.join(os.homedir(), '.cocoapods', 'repos', 'trunk', trunkSpecPath(name, pkg.version)),
                    ),
            );
            if (pkg.licenses.length === 0) {
                const license = readLicenseFile(path.join(podsDir, name));
                if (license) {
                    pkg.licenses = [license];
                }
            }
            if (pkg.licenses.length === 0 && !ext) {
                remote.push(pkg);
            }
        }

        const byName = new Map(fromLock.map((p) => [p.name, p]));
        for (const pkg of fromLock) {
            pkg.dependsOn = [...(graph.get(pkg.name) ?? [])]
                .map((d) => byName.get(d))
                .filter((d): d is Package => d !== undefined);
        }
    }

    if (skipped.size > 0) {
        log.debug(`Skipped local pods (covered by their npm/pub package or first-party): ${[...skipped].sort().join(', ')}`);
    }

    if (remote.length > 0 && !isOffline()) {
        log.info(`Looking up ${remote.length} pods on the CocoaPods CDN…`);
        await mapLimit(remote, 8, async (pkg) =>
            applySpec(
                pkg,
                await fetchJSON<Podspec>(
                    `https://cdn.cocoapods.org/${trunkSpecPath(pkg.name, pkg.version)}`,
                ),
            ),
        );
    }

    for (const pkg of kept) {
        pkg.url ??= `https://cocoapods.org/pods/${pkg.name}`;
    }
    return kept;
};
