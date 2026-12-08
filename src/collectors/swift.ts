import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { githubLicense, githubRepo } from '../github';
import { readLicenseFile } from '../licenses';
import { Options, Package } from '../types';
import {
    cleanRepoUrl,
    isOffline,
    log,
    mapLimit,
    readJSON,
    readText,
    unique,
} from '../util';

type Pin = { identity?: string; package?: string; location?: string; repositoryURL?: string };

type Resolved = { pins?: Pin[]; object?: { pins?: Pin[] } };

const key = (url: string | undefined) =>
    (cleanRepoUrl(url) ?? '').toLowerCase().replace(/^https?:\/\//, '');

/** identity → repository URL, for Package.resolved v1, v2 and v3. */
export const parseResolved = (resolved: Resolved) => {
    const pins = resolved.pins ?? resolved.object?.pins ?? [];
    return new Map(
        pins.map((p) => [
            (p.identity ?? p.package ?? '').toLowerCase(),
            cleanRepoUrl(p.location ?? p.repositoryURL),
        ]),
    );
};

/** The folder that owns a Package.resolved: the SwiftPM package, or the folder holding the .xcodeproj/.xcworkspace. */
const projectRoot = (resolvedPath: string) => {
    const match = resolvedPath.match(/^(.*?)[\\/][^\\/]+\.(xcodeproj|xcworkspace)[\\/]/);
    return match ? match[1] : path.dirname(resolvedPath);
};

/** Repository URLs the project declares itself (Package.swift / project.pbxproj). */
const directUrls = (root: string) => {
    const urls = new Set<string>();
    const add = (text: string | null, re: RegExp) => {
        for (const m of (text ?? '').matchAll(re)) {
            urls.add(key(m[1]));
        }
    };
    add(readText(path.join(root, 'Package.swift')), /\.package\s*\([^)]*?url:\s*"([^"]+)"/g);
    for (const entry of safeReaddir(root).filter((e) => e.endsWith('.xcodeproj'))) {
        add(readText(path.join(root, entry, 'project.pbxproj')), /repositoryURL = "([^"]+)"/g);
    }
    return urls;
};

const safeReaddir = (dir: string) => {
    try {
        return fs.readdirSync(dir);
    } catch {
        return [];
    }
};

/** Where SwiftPM / Xcode keep package checkouts. */
const checkoutDirs = (root: string, repoName: string) => {
    const derivedData = path.join(os.homedir(), 'Library', 'Developer', 'Xcode', 'DerivedData');
    return [
        path.join(root, '.build', 'checkouts', repoName),
        ...safeReaddir(derivedData).map((d) =>
            path.join(derivedData, d, 'SourcePackages', 'checkouts', repoName),
        ),
    ];
};

export const enrichSwift = async (
    pkgs: Package[],
    options: Options,
): Promise<Package[]> => {
    const remote: Package[] = [];

    for (const source of unique(pkgs.map((p) => p.source))) {
        const resolvedPath = path.join(options.cwd, source);
        const root = projectRoot(resolvedPath);
        const locations = parseResolved(readJSON<Resolved>(resolvedPath) ?? {});
        const declared = directUrls(root);

        for (const pkg of pkgs.filter((p) => p.source === source)) {
            pkg.url = locations.get(pkg.name.toLowerCase()) ?? pkg.url;
            // syft reports the lower-cased identity; show the repository's own casing.
            const repoName = pkg.url?.split('/').pop();
            if (repoName?.toLowerCase() === pkg.name.toLowerCase()) {
                pkg.name = repoName;
            }
            pkg.direct = declared.size === 0 || declared.has(key(pkg.url));
            for (const dir of checkoutDirs(root, repoName ?? pkg.name)) {
                const license = readLicenseFile(dir);
                if (license) {
                    pkg.licenses = [license];
                    break;
                }
            }
            if (pkg.licenses.length === 0 && githubRepo(pkg.url) && (options.deep || pkg.direct)) {
                remote.push(pkg);
            }
        }
    }

    if (remote.length > 0 && !isOffline()) {
        log.info(`Looking up ${remote.length} Swift packages on GitHub…`);
        await mapLimit(remote, 4, async (pkg) => {
            const license = await githubLicense(pkg.url);
            if (license) {
                pkg.licenses = [license];
            }
        });
    }
    return pkgs;
};
