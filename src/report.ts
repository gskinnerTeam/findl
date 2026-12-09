import colors from 'colors/safe';
import { LicenseSource, Package, Risk } from './types';
import { unique } from './util';

const TITLES: Record<string, string> = {
    npm: 'JavaScript: npm',
    pub: 'Dart / Flutter (pub)',
    cocoapods: 'iOS: CocoaPods',
    swift: 'iOS: Swift Package Manager',
    maven: 'Android: Maven / Gradle',
};

const ORDER = ['npm', 'pub', 'cocoapods', 'swift', 'maven'];

const sortEcosystems = (ecosystems: string[]) =>
    [...ecosystems].sort(
        (a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b),
    );

const ecosystemTitle = (ecosystem: string) => TITLES[ecosystem] ?? ecosystem;

const byName = (a: { name: string }, b: { name: string }) =>
    a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0;

export type Entry = {
    ecosystem: string;
    source: string;
    name: string;
    versions: string[];
    licenses: string[];
    /** Where the licenses came from, when the sources disagree. */
    licenseConflict?: LicenseSource[];
    description?: string;
    url?: string;
    via: string[];
    direct: boolean;
    /** Shortest dependency path, for transitive packages. */
    path?: string[];
};

/** One entry per ecosystem + name, merging versions (lists can hold several copies of a package). */
export const toEntries = (pkgs: Package[]): Entry[] => {
    const entries = new Map<string, Entry>();
    for (const pkg of pkgs) {
        const id = `${pkg.ecosystem}:${pkg.name}`;
        const entry = entries.get(id);
        if (entry) {
            entry.versions = unique([...entry.versions, pkg.version]);
            entry.licenses = unique([...entry.licenses, ...pkg.licenses]);
            entry.licenseConflict ??= pkg.licenseConflict;
            entry.description ??= pkg.description;
            entry.url ??= pkg.url;
            entry.via = unique([...entry.via, ...(pkg.via ?? [])]);
            entry.direct ||= pkg.direct;
            if (pkg.path && pkg.path.length < (entry.path?.length ?? Infinity)) {
                entry.path = pkg.path;
            }
        } else {
            entries.set(id, {
                ecosystem: pkg.ecosystem,
                source: pkg.source,
                name: pkg.name,
                versions: [pkg.version],
                licenses: [...pkg.licenses],
                licenseConflict: pkg.licenseConflict,
                description: pkg.description,
                url: pkg.url,
                via: [...(pkg.via ?? [])],
                direct: pkg.direct,
                path: pkg.path,
            });
        }
    }
    return [...entries.values()].sort(byName);
};

/** "MIT in package.json ≠ Apache-2.0 in LICENSE file" */
const conflictText = (sources: LicenseSource[]) =>
    sources.map((s) => `${s.licenses.join(', ')} in ${s.source}`).join(' ≠ ');

const licenseText = (e: Pick<Entry, 'licenses' | 'licenseConflict'>) =>
    e.licenseConflict ? conflictText(e.licenseConflict) : e.licenses.join(', ');

const licenseLabel = (e: Pick<Entry, 'licenses' | 'licenseConflict'>) => {
    if (e.licenses.length === 0) {
        return '(no license found)';
    }
    const label = licenseText(e);
    return label.startsWith('(') && label.endsWith(')') ? label : `(${label})`;
};

const link = (url: string | undefined) => (url && /^https?:\/\//.test(url) ? `[${url}](${url})` : url);

// Two trailing spaces keep the line breaks in GitHub's markdown preview.
// Details: https://stackoverflow.com/a/51125093
const MAX_VIA = 5;

const viaLabel = (via: string[]) => {
    if (via.length === 0) {
        return undefined;
    }
    const sorted = [...via].sort((a, b) => a.localeCompare(b));
    const shown = sorted.slice(0, MAX_VIA).join(', ');
    return `Included via ${shown}${sorted.length > MAX_VIA ? ` and ${sorted.length - MAX_VIA} more` : ''}`;
};

const renderEntry = (e: Entry) => {
    const via = viaLabel(e.via);
    const details = [e.description?.trim(), via && `  * *${via}*`].filter((l) => l).join('  \n');
    // A blank line ends the via bullet, or the link would render inside it.
    const body = [details, link(e.url)].filter((l) => l).join(via ? '\n\n' : '  \n');
    return `##### **${e.name} ${e.versions.filter((v) => v).join(', ')} ${licenseLabel(e)}**  \n\n${body}`;
};

export const renderMarkdown = (pkgs: Package[]): string => {
    const entries = toEntries(pkgs);
    const ecosystems = sortEcosystems(unique(entries.map((e) => e.ecosystem)));
    return `${ecosystems
        .map((ecosystem) => {
            const list = entries.filter((e) => e.ecosystem === ecosystem);
            return `### ${ecosystemTitle(ecosystem)} (${list.length})\n\n${list.map(renderEntry).join('  \n\n')}`;
        })
        .join('  \n\n')}\n`;
};

const plural = (n: number, word = 'package') => `${n} ${word}${n === 1 ? '' : 's'}`;

export type Findings = {
    /** Packages listed in the report. */
    total: number;
    /** Packages checked, transitive dependencies included. */
    checked: number;
    byEcosystem: Record<string, number>;
    permissive: Entry[];
    /** Listed packages whose non-permissive license the project policy allows. */
    approved: Entry[];
    /** The project policy file that approved them. */
    approvedIn?: string;
    weakCopyleft: Entry[];
    strongCopyleft: Entry[];
    review: Entry[];
    /** The declared license and the package's license files disagree. */
    conflicts: Entry[];
    missing: Entry[];
    /** Set when --check ran. */
    policy?: { name: string; denied: Entry[] };
};

/**
 * Anything but a permissive license (copyleft, unrecognised or missing) that the project policy doesn't approve,
 * and any package whose license sources disagree: approving a license doesn't say which one applies.
 */
export const hasIssue = (pkg: Package) =>
    !!pkg.licenseConflict || (!pkg.approved && (pkg.licenses.length === 0 || pkg.risk !== Risk.low));

/**
 * `listed` is what the report shows; `all` adds the transitive packages that were
 * checked but not listed, which only appear here when they have an issue.
 */
export const summarize = (
    listed: Package[],
    policy?: { name: string; denied: Package[] },
    all: Package[] = listed,
    approvedIn?: string,
): Findings => {
    const isListed = new Set(listed);
    const unlisted = all.filter((p) => !isListed.has(p) && hasIssue(p));
    // A package whose sources disagree is listed once, under conflicts, until it's resolved.
    const conflicted = [...listed, ...unlisted].filter((p) => p.licenseConflict);
    const settled = (p: Package) => !p.licenseConflict;
    const pkgs = [...listed.filter((p) => !p.approved), ...unlisted].filter(settled);
    const licensed = pkgs.filter((p) => p.licenses.length > 0);
    const at = (risk: Risk) => toEntries(licensed.filter((p) => p.risk === risk));
    const entries = toEntries(listed);
    return {
        total: entries.length,
        checked: toEntries(all).length,
        byEcosystem: Object.fromEntries(
            sortEcosystems(unique(entries.map((e) => e.ecosystem))).map((eco) => [
                eco,
                entries.filter((e) => e.ecosystem === eco).length,
            ]),
        ),
        permissive: toEntries(listed.filter((p) => settled(p) && p.licenses.length > 0 && p.risk === Risk.low)),
        approved: toEntries(listed.filter((p) => settled(p) && p.approved)),
        approvedIn,
        weakCopyleft: at(Risk.medium),
        strongCopyleft: at(Risk.high),
        // Licensed, but grant couldn't categorise the license (or it wasn't assessed).
        review: toEntries(licensed.filter((p) => p.risk === Risk.unknown || p.risk === undefined)),
        conflicts: toEntries(conflicted),
        missing: toEntries(pkgs.filter((p) => p.licenses.length === 0)),
        policy: policy && { name: policy.name, denied: toEntries(policy.denied) },
    };
};

/** Packages someone should look at: everything but permissive licenses. */
export const issueCount = (f: Findings) =>
    f.weakCopyleft.length + f.strongCopyleft.length + f.review.length + f.conflicts.length + f.missing.length;

/** Packages with an issue that aren't listed in the report. */
const transitiveIssues = (f: Findings) =>
    unique(
        [...f.weakCopyleft, ...f.strongCopyleft, ...f.review, ...f.conflicts, ...f.missing, ...(f.policy?.denied ?? [])]
            .filter((e) => !e.direct)
            .map((e) => `${e.ecosystem}:${e.name}`),
    ).length;

/** How a package gets into the app: "direct", "expo-updates → bcutil", or the transitive chain. */
export const pathLabel = (e: Entry) => {
    if (e.direct) {
        return e.via.length > 0 ? `${[...e.via].sort((a, b) => a.localeCompare(b))[0]} → ${e.name}` : 'direct';
    }
    return e.path?.join(' → ') ?? 'transitive (path unknown)';
};

const consolePath = (e: Entry) => (e.direct ? '' : `\n\t\t↳ ${pathLabel(e)}`);

const ecosystemCounts = (f: Findings) =>
    Object.entries(f.byEcosystem)
        .map(([eco, n]) => `${ecosystemTitle(eco)}: ${n}`)
        .join(', ');

const SECTIONS = [
    {
        key: 'strongCopyleft',
        icon: '‼️',
        title: 'Strong copyleft licenses',
        advice: 'Get legal approval before shipping them.',
    },
    {
        key: 'weakCopyleft',
        icon: '⚠️',
        title: 'Weak copyleft licenses',
        advice: "Check how they're linked and whether you must share changes.",
    },
    {
        key: 'review',
        icon: '❓',
        title: 'Licenses to review by hand',
        advice: 'Non-standard, proprietary or commercial licenses.',
    },
    {
        key: 'conflicts',
        icon: '⚠️',
        title: 'Licenses that disagree',
        advice:
            "The package declares one license but its LICENSE file (or repo) says another. Check which applies and record it in `.findllicenses`; until then findl counts both.",
    },
    {
        key: 'missing',
        icon: '‼️',
        title: 'No license found',
        advice: 'If you know a license, add it to `.findllicenses` (e.g. `some-package = MIT`).',
    },
] as const;

// ---- Console ----

export const printSummary = (f: Findings, outPath: string) => {
    console.log(colors.bold(colors.green(`\nSaved to: ${outPath}`)));
    console.log(colors.green(`Listed ${plural(f.total)} (${ecosystemCounts(f)}).`));
    if (f.checked > f.total) {
        console.log(colors.green(`Checked ${plural(f.checked)}, including transitive dependencies not listed.`));
    }

    const lines: string[] = [];
    if (f.permissive.length > 0) {
        lines.push(colors.green(`✅  Permissive licenses: ${plural(f.permissive.length)}.`));
    }
    if (f.approved.length > 0) {
        lines.push(colors.green(`✅  Approved in ${f.approvedIn ?? 'your policy'}: ${plural(f.approved.length)}.`));
    }
    for (const section of SECTIONS) {
        const entries = f[section.key];
        if (entries.length === 0) {
            continue;
        }
        const color = section.icon === '‼️' ? (t: string) => colors.bold(colors.red(t)) : colors.yellow;
        const list = entries
            .map((e) =>
                section.key === 'missing'
                    ? `\t${e.name} ${e.versions.join(', ')} (${e.source})${e.url ? `\n\t\t${e.url}` : ''}${consolePath(e)}`
                    : `\t${e.name} ${licenseLabel(e)}${consolePath(e)}`,
            )
            .join('\n');
        lines.push(color(`${section.icon}  ${section.title}: ${plural(entries.length)}. ${section.advice.replace(/`/g, '')}\n${list}`));
    }
    if (f.policy) {
        lines.push(
            f.policy.denied.length > 0
                ? colors.bold(
                      colors.red(
                          `✖  License policy (${f.policy.name}) failed for ${plural(f.policy.denied.length)}:\n${f.policy.denied
                              .map((e) => `\t${e.name} ${e.versions.join(', ')} ${licenseLabel(e)}${consolePath(e)}`)
                              .join('\n')}`,
                      ),
                  )
                : colors.green(`✔  All packages pass the license policy (${f.policy.name}).`),
        );
    }
    if (lines.length > 0) {
        console.log(`\n${lines.join('\n\n')}`);
    }
};

// ---- Markdown summary (PR body, job summary) ----

const MAX_ROWS = 100;

const cell = (value: string) => value.replace(/\|/g, '\\|').replace(/\n/g, ' ');

const table = (entries: Entry[]) => {
    const rows = entries
        .slice(0, MAX_ROWS)
        .map(
            (e) =>
                `| ${e.url ? `[${cell(e.name)}](${e.url})` : cell(e.name)} | ${cell(e.versions.join(', '))} | ${cell(
                    licenseText(e) || 'none',
                )} | ${cell(ecosystemTitle(e.ecosystem))} | ${cell(pathLabel(e))} | \`${cell(e.source)}\` |`,
        );
    const more = entries.length > MAX_ROWS ? `\n\n…and ${entries.length - MAX_ROWS} more.` : '';
    return `| Package | Version | License | Ecosystem | Dependency path | Found in |\n| --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}${more}`;
};

/** A short markdown summary of what needs attention, sized for a PR description. */
export const renderSummaryMarkdown = (f: Findings, reportPath: string) => {
    const parts = [
        '## License report',
        `findl listed **${plural(f.total)}** (${ecosystemCounts(f)}) in \`${reportPath}\`${
            f.checked > f.total ? ` and checked **${plural(f.checked)}**, including transitive dependencies` : ''
        }.`,
        [
            '| | Packages |',
            '| --- | --- |',
            `| ✅ Permissive | ${f.permissive.length} |`,
            ...(f.approved.length > 0 ? [`| ✅ Approved in \`${f.approvedIn ?? 'your policy'}\` | ${f.approved.length} |`] : []),
            ...SECTIONS.map((s) => `| ${s.icon} ${s.title} | ${f[s.key].length} |`),
        ].join('\n'),
    ];
    const transitive = transitiveIssues(f);
    if (transitive > 0) {
        parts.push(
            `${plural(transitive)} with issues ${transitive === 1 ? "isn't" : "aren't"} listed in \`${reportPath}\` because ${
                transitive === 1 ? "it's a transitive dependency" : "they're transitive dependencies"
            }. The dependency path shows what pulls each one in.`,
        );
    }
    if (f.policy) {
        parts.push(
            f.policy.denied.length > 0
                ? `### ✖ License policy failed (${f.policy.name})\n\n${table(f.policy.denied)}`
                : `✔ All packages pass the license policy (${f.policy.name}).`,
        );
    }
    for (const section of SECTIONS) {
        if (f[section.key].length > 0) {
            parts.push(`### ${section.icon} ${section.title}\n\n${section.advice}\n\n${table(f[section.key])}`);
        }
    }
    if (issueCount(f) === 0 && !f.policy?.denied.length) {
        parts.push('No license issues found.');
    }
    return `${parts.join('\n\n')}\n`;
};

// ---- JSON ----

export const toJSON = (pkgs: Package[], f: Findings, version: string) => ({
    tool: 'findl',
    version,
    generatedAt: new Date().toISOString(),
    summary: {
        total: f.total,
        checked: f.checked,
        byEcosystem: f.byEcosystem,
        permissive: f.permissive.length,
        approved: f.approved.length,
        weakCopyleft: f.weakCopyleft.length,
        strongCopyleft: f.strongCopyleft.length,
        review: f.review.length,
        conflicts: f.conflicts.length,
        missing: f.missing.length,
        policy: f.policy
            ? { name: f.policy.name, passed: f.policy.denied.length === 0, denied: f.policy.denied.map((e) => e.name) }
            : null,
    },
    packages: pkgs.map((p) => ({
        ecosystem: p.ecosystem,
        name: p.name,
        version: p.version,
        licenses: p.licenses,
        licenseConflict: p.licenseConflict ?? null,
        risk: p.licenses.length === 0 ? 'missing' : (p.risk ?? Risk.unknown),
        direct: p.direct,
        approved: p.approved ?? false,
        via: p.via ?? [],
        path: p.path ?? null,
        description: p.description ?? null,
        url: p.url ?? null,
        source: p.source,
    })),
});
