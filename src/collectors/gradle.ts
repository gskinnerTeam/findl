import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { normalizeLicense } from '../licenses';
import { Options, Package } from '../types';
import {
    cleanRepoUrl,
    exec,
    fetchText,
    findFiles,
    log,
    mapLimit,
    unique,
} from '../util';

export type Coordinate = {
    group: string;
    artifact: string;
    version: string;
    direct: boolean;
    /** Gradle modules (e.g. a React Native library) that declare it. Empty when the app declares it itself. */
    via: string[];
    /**
     * Shortest chain down to it: the declaring module (none when the app declares
     * the first artifact) and the group:artifact names from there.
     */
    path: { module?: string; artifacts: string[] };
};

const TREE_LINE = /^([| ]*)[+\\]--- (.+)$/;

/**
 * Parses `gradle :app:dependencies --configuration …` output. A dependency is
 * "direct" when the app, or one of its project modules (e.g. a React Native
 * library's android/ folder), declares it.
 */
export const parseDependencyTree = (output: string) => {
    const coordinates = new Map<string, Coordinate>();
    const declarers = new Map<string, { app: boolean; modules: Set<string> }>();
    const projects = new Set<string>();
    const kinds: ('project' | 'module')[] = [];
    const names: string[] = [];
    const chains: { module?: string; artifacts: string[] }[] = [];

    for (const line of output.split(/\r?\n/)) {
        const match = line.match(TREE_LINE);
        if (!match) {
            continue;
        }
        const depth = Math.round(match[1].length / 5);
        const content = match[2].replace(/\s+\((\*|c|n)\)$/, '');
        const isConstraint = /\((c|n)\)$/.test(match[2]);
        const parentKind = depth === 0 ? 'project' : kinds[depth - 1];
        const parentChain = depth === 0 ? { artifacts: [] } : chains[depth - 1];

        if (content.startsWith('project ')) {
            kinds[depth] = 'project';
            names[depth] = content.slice('project '.length).split(' ')[0];
            projects.add(names[depth]);
            chains[depth] = { module: names[depth].replace(/^:/, ''), artifacts: [] };
            continue;
        }
        kinds[depth] = 'module';
        chains[depth] = parentChain;
        if (isConstraint || content.includes(' FAILED')) {
            continue;
        }

        const [requested, resolvedRaw] = content.split(' -> ');
        const resolved = resolvedRaw?.trim().split(' ')[0];
        // "a:b:1.0 -> 2.0" is a version change; "a:b -> c:d:2.0" substitutes another module.
        const [group, artifact, version] = (resolved?.includes(':') ? resolved : requested).split(':');
        const finalVersion = (resolved && !resolved.includes(':') ? resolved : version ?? '').trim();
        if (!group || !artifact || !finalVersion || finalVersion.startsWith('{')) {
            continue;
        }
        const id = `${group}:${artifact}:${finalVersion}`;
        const existing = coordinates.get(id);
        const direct = parentKind === 'project';
        const chain = { module: parentChain.module, artifacts: [...parentChain.artifacts, `${group}:${artifact}`] };
        chains[depth] = chain;
        if (existing) {
            existing.direct ||= direct;
            if (chain.artifacts.length < existing.path.artifacts.length) {
                existing.path = chain;
            }
        } else {
            coordinates.set(id, { group, artifact, version: finalVersion, direct, via: [], path: chain });
            declarers.set(id, { app: false, modules: new Set() });
        }
        if (direct) {
            const declarer = declarers.get(id) as { app: boolean; modules: Set<string> };
            if (depth === 0) {
                declarer.app = true;
            } else {
                declarer.modules.add(names[depth - 1].replace(/^:/, ''));
            }
        }
    }
    for (const [id, c] of coordinates) {
        const { app, modules } = declarers.get(id) as { app: boolean; modules: Set<string> };
        c.via = app ? [] : [...modules];
    }
    return { coordinates: [...coordinates.values()], projects: [...projects] };
};

// ---- POM lookup ----

const REPOSITORIES = [
    'https://dl.google.com/dl/android/maven2',
    'https://repo1.maven.org/maven2',
    'https://jitpack.io',
];

const gradleCache = () =>
    path.join(
        process.env.GRADLE_USER_HOME ?? path.join(os.homedir(), '.gradle'),
        'caches',
        'modules-2',
        'files-2.1',
    );

const localPom = (group: string, artifact: string, version: string) => {
    const dir = path.join(gradleCache(), group, artifact, version);
    const file = `${artifact}-${version}.pom`;
    try {
        for (const hash of fs.readdirSync(dir)) {
            const candidate = path.join(dir, hash, file);
            if (fs.existsSync(candidate)) {
                return fs.readFileSync(candidate, 'utf8');
            }
        }
    } catch {
        // Not cached.
    }
    return null;
};

const pomCache = new Map<string, Promise<string | null>>();

const loadPom = (group: string, artifact: string, version: string) => {
    const id = `${group}:${artifact}:${version}`;
    if (!pomCache.has(id)) {
        pomCache.set(
            id,
            (async () => {
                const local = localPom(group, artifact, version);
                if (local) {
                    return local;
                }
                const pomPath = `${group.replace(/\./g, '/')}/${artifact}/${version}/${artifact}-${version}.pom`;
                for (const repo of REPOSITORIES) {
                    const pom = await fetchText(`${repo}/${pomPath}`);
                    if (pom?.includes('<project')) {
                        return pom;
                    }
                }
                return null;
            })(),
        );
    }
    return pomCache.get(id) as Promise<string | null>;
};

const tag = (xml: string, name: string) =>
    xml.match(new RegExp(`<${name}>\\s*([\\s\\S]*?)\\s*</${name}>`))?.[1];

const NESTED_BLOCKS =
    /<(parent|licenses|developers|contributors|scm|organization|dependencies|dependencyManagement|build|distributionManagement|issueManagement|ciManagement|mailingLists|repositories|pluginRepositories|profiles|reporting|properties)>[\s\S]*?<\/\1>/g;

export const parsePom = (xml: string) => {
    const licensesBlock = tag(xml, 'licenses') ?? '';
    const licenses = [...licensesBlock.matchAll(/<license>([\s\S]*?)<\/license>/g)]
        .map((m) => tag(m[1], 'name') ?? tag(m[1], 'url') ?? '')
        .filter((l) => l !== '');
    const parentBlock = tag(xml, 'parent');
    const top = xml.replace(NESTED_BLOCKS, '');
    const url = [tag(top, 'url'), tag(tag(xml, 'scm') ?? '', 'url')].find(
        (u) => u && !u.includes('${'),
    );
    return {
        licenses: unique(licenses.map(normalizeLicense)),
        description: tag(top, 'description')?.replace(/\s+/g, ' '),
        url: cleanRepoUrl(url),
        parent: parentBlock
            ? {
                  group: tag(parentBlock, 'groupId') ?? '',
                  artifact: tag(parentBlock, 'artifactId') ?? '',
                  version: tag(parentBlock, 'version') ?? '',
              }
            : undefined,
    };
};

/** License/description/url for a coordinate, following <parent> POMs for missing licenses. */
const describe = async (group: string, artifact: string, version: string, depth = 0) => {
    const xml = await loadPom(group, artifact, version);
    if (!xml) {
        return null;
    }
    const pom = parsePom(xml);
    if (pom.licenses.length === 0 && pom.parent && depth < 4) {
        const parent = await describe(pom.parent.group, pom.parent.artifact, pom.parent.version, depth + 1);
        pom.licenses = parent?.licenses ?? [];
        pom.url ??= parent?.url;
    }
    return pom;
};

// ---- Gradle ----

const defaultAndroidHome = () => {
    const candidates = [
        path.join(os.homedir(), 'Library', 'Android', 'sdk'),
        path.join(os.homedir(), 'Android', 'Sdk'),
        path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk'),
    ];
    return candidates.find((c) => fs.existsSync(c));
};

const runGradle = (root: string, args: string[]) => {
    const env = { ...process.env };
    if (!env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) {
        env.ANDROID_HOME = defaultAndroidHome();
    }
    const options = { cwd: root, env, timeoutMs: 20 * 60_000 };
    return process.platform === 'win32'
        ? exec('cmd.exe', ['/d', '/s', '/c', 'gradlew.bat', ...args], options)
        : exec(path.join(root, 'gradlew'), args, options);
};

/**
 * Android app modules: folders with a gradlew wrapper and an app/ module.
 * Deep enough for monorepos (apps/<app>/android/gradlew).
 */
export const findGradleApps = (cwd: string) =>
    findFiles(cwd, (n) => n === 'gradlew', 4)
        .map((f) => path.dirname(f))
        .filter((dir) =>
            ['build.gradle', 'build.gradle.kts'].some((f) =>
                fs.existsSync(path.join(dir, 'app', f)),
            ),
        );

const CONFIGURATION = 'releaseRuntimeClasspath';

/**
 * Maven repos shipped inside npm packages (Expo's local-maven-repo, older React
 * Native's android/ folder). Artifacts found there are the native half of an npm
 * package, so the npm entry already covers them.
 */
export const npmMavenRepos = (dirs: string[]) => {
    const repos: { repo: string; npmName: string }[] = [];
    for (const nodeModules of unique(dirs.map((d) => path.join(d, 'node_modules')))) {
        const names = safeReaddir(nodeModules).flatMap((n) =>
            n.startsWith('@') ? safeReaddir(path.join(nodeModules, n)).map((s) => `${n}/${s}`) : [n],
        );
        for (const npmName of names) {
            for (const sub of ['local-maven-repo', 'android']) {
                const repo = path.join(nodeModules, npmName, sub);
                // An android/ folder with a build script is a Gradle module, not a Maven repo.
                const isModule = ['build.gradle', 'build.gradle.kts'].some((f) =>
                    fs.existsSync(path.join(repo, f)),
                );
                if (fs.existsSync(repo) && !isModule) {
                    repos.push({ repo, npmName });
                }
            }
        }
    }
    return (c: { group: string; artifact: string; version: string }) =>
        repos.find(({ repo }) =>
            fs.existsSync(path.join(repo, ...c.group.split('.'), c.artifact, c.version)),
        )?.npmName;
};

/**
 * React Native and Expo name a scoped package's Gradle module without the @ and
 * with _ for / (`@sentry/react-native` → `sentry_react-native`). Maps it back to
 * the npm name when that package is installed.
 */
export const npmNameForModule = (module: string, dirs: string[]) => {
    const scoped = module.includes('_') ? `@${module.replace('_', '/')}` : undefined;
    const installed =
        scoped &&
        unique(dirs).some((d) => fs.existsSync(path.join(d, 'node_modules', ...scoped.split('/'), 'package.json')));
    return installed ? scoped : module;
};

const safeReaddir = (dir: string) => {
    try {
        return fs.readdirSync(dir);
    } catch {
        return [];
    }
};

/**
 * Resolves the Android app's release runtime classpath with Gradle and looks up
 * each artifact's license in its Maven POM.
 */
export const collectGradle = async (options: Options): Promise<Package[]> => {
    const packages = new Map<string, Package>();

    for (const root of findGradleApps(options.cwd)) {
        const relRoot = path.relative(options.cwd, root) || '.';
        log.info(`Resolving Android dependencies with Gradle in ${relRoot} (can take a few minutes)…`);
        let result;
        try {
            result = await runGradle(root, [
                '-q',
                '--console=plain',
                ':app:dependencies',
                '--configuration',
                CONFIGURATION,
            ]);
        } catch (e) {
            result = { code: 1, stdout: '', stderr: (e as Error).message };
        }
        if (result.code !== 0) {
            const reason = result.stderr.trim().split('\n').slice(-5).join('\n\t');
            log.warn(
                `Gradle failed in ${relRoot}, so Android dependencies are missing from the report. Pass --no-gradle to skip.\n\t${reason}`,
            );
            continue;
        }

        const { coordinates, projects } = parseDependencyTree(result.stdout);
        log.debug(`Gradle modules (covered by their npm/pub packages): ${projects.join(', ')}`);
        const npmDirs = [options.cwd, path.dirname(root)];
        const npmBacked = npmMavenRepos(npmDirs);
        for (const c of coordinates) {
            const npmName = npmBacked(c);
            if (npmName) {
                log.debug(`${c.group}:${c.artifact} ships inside npm package ${npmName}; skipping.`);
                continue;
            }
            const name = `${c.group}:${c.artifact}`;
            const id = `${name}@${c.version}`;
            const via = c.via.map((m) => npmNameForModule(m, npmDirs));
            const pathTo = [
                ...(c.path.module ? [npmNameForModule(c.path.module, npmDirs)] : []),
                ...c.path.artifacts,
            ];
            const existing = packages.get(id);
            if (existing) {
                existing.direct ||= c.direct;
                existing.via = unique([...(existing.via ?? []), ...via]);
                if (pathTo.length < (existing.path?.length ?? Infinity)) {
                    existing.path = pathTo;
                }
                continue;
            }
            packages.set(id, {
                ecosystem: 'maven',
                name,
                version: c.version,
                licenses: [],
                purl: `pkg:maven/${c.group}/${c.artifact}@${c.version}`,
                direct: c.direct,
                via,
                path: pathTo,
                source: `${relRoot}/app (${CONFIGURATION})`,
            });
        }
    }

    // Every artifact, transitive ones included: --check covers the whole tree.
    const list = [...packages.values()];
    for (const pkg of list) {
        if (pkg.direct) {
            delete pkg.path;
        }
    }
    if (list.length > 0) {
        log.info(`Reading licenses for ${list.length} Android artifacts…`);
        await mapLimit(list, 8, async (pkg) => {
            const [group, artifact] = pkg.name.split(':');
            const pom = await describe(group, artifact, pkg.version);
            pkg.licenses = pom?.licenses ?? [];
            pkg.description = pom?.description;
            pkg.url = pom?.url ?? `https://central.sonatype.com/artifact/${group}/${artifact}/${pkg.version}`;
        });
    }
    return list;
};
