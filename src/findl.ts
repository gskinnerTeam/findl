import * as fs from 'fs';
import * as path from 'path';
import yargs from 'yargs';
import { version } from '../package.json';
import { enrichPods } from './collectors/cocoapods';
import { collectGradle } from './collectors/gradle';
import { enrichNpm } from './collectors/npm';
import { enrichPub } from './collectors/pub';
import { enrichSwift } from './collectors/swift';
import { applyLicenseRules, LICENSES_FILE, loadLicenseRules, packageMatcher } from './overrides';
import { assessRisk, checkPolicy, findProjectPolicy, writeSbom } from './grant';
import { assignPaths, packageId, unreachable } from './paths';
import { hasIssue, issueCount, printSummary, renderMarkdown, renderSummaryMarkdown, summarize, toJSON } from './report';
import { scanDirectory, toPackages } from './syft';
import { resolveTool } from './tools';
import { Options, Package, Risk } from './types';
import { findFiles, log, readJSON, readText, setOffline, setVerbose } from './util';

export const IGNORE_FILE = '.findlignore';

export const parseOptions = (argv: string[]): Options => {
    const args = yargs(argv)
        .scriptName('findl')
        .usage('$0 [options]\n\nLists the third-party packages (and their licenses) your project ships.')
        .options({
            cwd: { type: 'string', default: process.cwd(), describe: 'Project folder to scan' },
            out: {
                type: 'string',
                default: 'installed-packages.md',
                describe: 'Report path (relative to --cwd)',
            },
            deep: {
                type: 'boolean',
                default: false,
                describe: 'Include transitive dependencies, not just the ones you declare',
            },
            dev: { type: 'boolean', default: false, describe: 'Include development dependencies' },
            gradle: {
                type: 'boolean',
                default: true,
                describe: 'Run Gradle to resolve Android dependencies (--no-gradle to skip)',
            },
            offline: {
                type: 'boolean',
                default: false,
                describe: 'Only use local files; skip registry and GitHub lookups',
            },
            check: {
                type: 'boolean',
                default: false,
                describe: 'Exit 1 if a license breaks the policy in .grant.yaml (errors exit 2)',
            },
            summary: {
                type: 'string',
                describe: 'Also write a markdown summary of license issues (e.g. for a PR description)',
            },
            json: { type: 'string', describe: 'Also write the results as JSON' },
            verbose: { type: 'boolean', default: false },
        })
        .strict()
        .help()
        .parseSync();

    const cwd = path.resolve(args.cwd);
    return {
        cwd,
        out: path.resolve(cwd, args.out),
        deep: args.deep,
        dev: args.dev,
        gradle: args.gradle,
        offline: args.offline,
        check: args.check,
        verbose: args.verbose,
        // Relative to where findl was run, like any other CLI path.
        summary: args.summary ? path.resolve(args.summary) : undefined,
        json: args.json ? path.resolve(args.json) : undefined,
    };
};

const dedupe = (pkgs: Package[]) => {
    const seen = new Map<string, Package>();
    for (const pkg of pkgs) {
        const id = packageId(pkg);
        const existing = seen.get(id);
        if (existing) {
            existing.direct ||= pkg.direct;
            if (pkg.via) {
                existing.via = [...new Set([...(existing.via ?? []), ...pkg.via])];
            }
            if (pkg.dependsOn) {
                existing.dependsOn = [...(existing.dependsOn ?? []), ...pkg.dependsOn];
            }
            if (pkg.path && pkg.path.length < (existing.path?.length ?? Infinity)) {
                existing.path = pkg.path;
            }
        } else {
            seen.set(id, pkg);
        }
    }
    return [...seen.values()];
};

/** Patterns match a package name (`lodash`, `@babel/*`) or ecosystem/name (`maven/com.google.*`, `cocoapods/`). */
export const loadIgnore = (cwd: string) => packageMatcher(readText(path.join(cwd, IGNORE_FILE)) ?? '');

const LOCKFILES: [manifest: string, lockfiles: string[], command: string][] = [
    ['package.json', ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock'], 'npm install / yarn / pnpm install'],
    ['pubspec.yaml', ['pubspec.lock'], 'flutter pub get'],
    ['Podfile', ['Podfile.lock'], 'pod install'],
    ['Package.swift', ['Package.resolved'], 'swift package resolve'],
];

/** Why nothing was found: dependency manifests without the lockfile findl reads. */
export const explainEmpty = (cwd: string): string[] => {
    const hints: string[] = [];
    for (const [manifest, lockfiles, command] of LOCKFILES) {
        for (const file of findFiles(cwd, (n) => n === manifest)) {
            const dir = path.dirname(file);
            const hasLock = lockfiles.some((l) => fs.existsSync(path.join(dir, l)));
            const declaresDeps =
                manifest !== 'package.json' ||
                Object.keys({ ...readJSON<{ dependencies?: object }>(file)?.dependencies }).length > 0;
            if (!hasLock && declaresDeps) {
                hints.push(`${path.relative(cwd, file)} has no lockfile next to it. Run \`${command}\`.`);
            }
        }
    }
    // Xcode keeps Swift package pins in <project>.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved.
    for (const pbxproj of findFiles(cwd, (n) => n === 'project.pbxproj', 2)) {
        const project = path.dirname(pbxproj);
        const resolved = path.join(project, 'project.xcworkspace', 'xcshareddata', 'swiftpm', 'Package.resolved');
        if (readText(pbxproj)?.includes('XCRemoteSwiftPackageReference') && !fs.existsSync(resolved)) {
            hints.push(
                `${path.relative(cwd, project)} uses Swift packages but has no Package.resolved. Open it in Xcode or run \`xcodebuild -resolvePackageDependencies\`.`,
            );
        }
    }
    return hints;
};

export const findl = async (options: Options): Promise<number> => {
    setVerbose(options.verbose);
    setOffline(options.offline);

    const syft = await resolveTool('syft');
    const grant = await resolveTool('grant');

    log.info('Scanning dependency files with syft…');
    const scanned = toPackages(await scanDirectory(syft, options.cwd, { dev: options.dev }));
    const byEcosystem = (eco: string) => scanned.filter((p) => p.ecosystem === eco);
    const known = ['npm', 'pub', 'cocoapods', 'swift'];

    const gradle = options.gradle ? await collectGradle(options) : [];
    let pkgs = dedupe([
        ...(await enrichNpm(byEcosystem('npm'), options)),
        ...(await enrichPub(byEcosystem('pub'), options)),
        ...(await enrichPods(byEcosystem('cocoapods'), options)),
        ...(await enrichSwift(byEcosystem('swift'), options)),
        ...gradle,
        ...scanned.filter((p) => !known.includes(p.ecosystem)),
    ]);

    if (pkgs.length === 0) {
        const hints = explainEmpty(options.cwd);
        if (hints.length > 0) {
            log.error(`No dependencies found in ${options.cwd}:\n\t${hints.join('\n\t')}`);
        } else {
            log.warn(
                `No third-party dependencies found in ${options.cwd}.\n` +
                    'findl reads npm/yarn/pnpm lockfiles, pubspec.lock, Podfile.lock, Package.resolved and Android Gradle builds ' +
                    '(plus other lockfiles syft knows). A project that only uses platform frameworks has nothing to list.',
            );
        }
        if (options.summary) {
            fs.writeFileSync(options.summary, `## License report\n\nNo third-party dependencies found.\n${hints.map((h) => `\n- ${h}`).join('')}\n`);
        }
        writeGitHubOutputs({ packages: 0, issues: 0, policy: options.check ? 'pass' : 'skipped' }, options);
        return 0;
    }

    // How each transitive package is pulled in, before ignored packages leave gaps in the graph.
    assignPaths(pkgs);
    const devOnly = new Set(unreachable(pkgs));
    if (devOnly.size > 0) {
        log.info(
            `Skipping ${devOnly.size} packages only dev dependencies use${options.dev ? '' : ' (--dev includes them)'}.`,
        );
        log.debug([...devOnly].map((p) => p.name).sort().join(', '));
        pkgs = pkgs.filter((p) => !devOnly.has(p));
    }

    const isIgnored = loadIgnore(options.cwd);
    const ignored = pkgs.filter(isIgnored);
    if (ignored.length > 0) {
        log.warn(`Ignoring ${ignored.length} packages (${IGNORE_FILE}):\n\t${ignored.map((p) => p.name).sort().join('\n\t')}`);
    }
    pkgs = pkgs.filter((p) => !isIgnored(p));

    // Licenses you've confirmed yourself. Applied before the direct-only filter so
    // rules for transitive packages don't look unused.
    const { rules, errors } = loadLicenseRules(options.cwd);
    errors.forEach((e) => log.warn(`${LICENSES_FILE} ${e}`));
    const { changed, unused } = applyLicenseRules(pkgs, rules);
    unused.forEach((r) => log.warn(`${LICENSES_FILE} line ${r.line}: "${r.pattern}" doesn't match any package.`));

    // The report lists what you declare (everything with --deep); the checks below cover the whole tree.
    const listed = pkgs.filter((p) => options.deep || p.direct);
    const listedChanged = changed.filter((p) => listed.includes(p));
    if (listedChanged.length > 0) {
        log.info(`Using ${LICENSES_FILE} for ${listedChanged.length} package${listedChanged.length === 1 ? '' : 's'}.`);
        log.debug(listedChanged.map((p) => `${p.name}: ${p.licenses[0]}`).join(', '));
    }

    const sbom = writeSbom(pkgs);
    try {
        await assessRisk(grant, pkgs, sbom);

        let policy: { name: string; denied: Package[] } | undefined;
        const projectPolicy = findProjectPolicy(options.cwd);
        const policyName = projectPolicy ? path.relative(options.cwd, projectPolicy) : undefined;
        // A project policy is read even without --check: licenses it allows have been reviewed.
        if (options.check || projectPolicy) {
            const result = await checkPolicy(grant, pkgs, sbom, options.cwd);
            if (projectPolicy) {
                for (const pkg of result.allowed) {
                    pkg.approved = pkg.licenses.length > 0 && pkg.risk !== Risk.low;
                }
            }
            if (options.check) {
                policy = { name: policyName ?? result.policy, denied: result.denied };
            }
        }
        const findings = summarize(listed, policy, pkgs, policyName);

        fs.writeFileSync(options.out, renderMarkdown(listed));
        printSummary(findings, options.out);

        const summary = renderSummaryMarkdown(findings, path.relative(options.cwd, options.out));
        if (options.summary) {
            fs.writeFileSync(options.summary, summary);
        }
        if (options.json) {
            // Listed packages, plus any unlisted transitive package with an issue.
            const isListed = new Set(listed);
            const denied = new Set(policy?.denied);
            const flagged = pkgs.filter((p) => !isListed.has(p) && (hasIssue(p) || denied.has(p)));
            fs.writeFileSync(options.json, `${JSON.stringify(toJSON([...listed, ...flagged], findings, version), null, 2)}\n`);
        }
        if (process.env.GITHUB_STEP_SUMMARY) {
            fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
        }
        const failed = (policy?.denied.length ?? 0) > 0;
        writeGitHubOutputs(
            { packages: findings.total, issues: issueCount(findings), policy: policy ? (failed ? 'fail' : 'pass') : 'skipped' },
            options,
        );
        return failed ? 1 : 0;
    } finally {
        fs.rmSync(path.dirname(sbom), { recursive: true, force: true });
    }
};

/** Step outputs for GitHub Actions (steps.<id>.outputs.*). */
const writeGitHubOutputs = (outputs: { packages: number; issues: number; policy: string }, options: Options) => {
    if (!process.env.GITHUB_OUTPUT) {
        return;
    }
    const lines = [
        `packages=${outputs.packages}`,
        `issues=${outputs.issues}`,
        `policy=${outputs.policy}`,
        `report=${options.out}`,
        ...(options.summary ? [`summary=${options.summary}`] : []),
        ...(options.json ? [`json=${options.json}`] : []),
    ];
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
};

export const run = async (argv: string[] = process.argv.slice(2)) => {
    try {
        return await findl(parseOptions(argv));
    } catch (e) {
        log.error((e as Error).message);
        return 2; // 1 means "policy failed"; anything else is an error.
    }
};
