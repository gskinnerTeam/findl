import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isSpdxId } from './licenses';
import { Package, Risk } from './types';
import { exec } from './util';

const PURL_TYPES: Record<string, string> = {
    npm: 'npm',
    pub: 'pub',
    cocoapods: 'cocoapods',
    swift: 'swift',
    maven: 'maven',
};

// What grant reports as the package "type" for each purl type.
const GRANT_TYPES: Record<string, string> = {
    npm: 'npm',
    pub: 'dart-pub',
    cocoapods: 'pod',
    swift: 'swift',
    maven: 'java-archive',
};

const isExpression = (license: string) => /\s(OR|AND|WITH)\s/.test(license);

const purlFor = (pkg: Package) =>
    pkg.purl ??
    `pkg:${PURL_TYPES[pkg.ecosystem] ?? 'generic'}/${encodeURIComponent(pkg.name)}@${encodeURIComponent(pkg.version)}`;

/** A CycloneDX 1.5 SBOM of the final package list (what grant evaluates). */
export const toCycloneDX = (pkgs: Package[]) => ({
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    version: 1,
    metadata: {
        timestamp: new Date().toISOString(),
        tools: { components: [{ type: 'application', name: 'findl' }] },
    },
    components: pkgs.map((pkg, i) => ({
        type: 'library',
        'bom-ref': `pkg-${i}`,
        name: pkg.name,
        version: pkg.version,
        description: pkg.description,
        purl: purlFor(pkg),
        licenses:
            pkg.licenses.length === 0
                ? undefined
                : pkg.licenses.length === 1 && isExpression(pkg.licenses[0])
                  ? [{ expression: pkg.licenses[0] }]
                  : pkg.licenses.map((l) =>
                        isSpdxId(l) ? { license: { id: l } } : { license: { name: l } },
                    ),
        externalReferences: pkg.url ? [{ type: 'website', url: pkg.url }] : undefined,
    })),
});

// SPDX licenses grant (0.8) leaves uncategorised that are permissive. CC-BY only
// asks for attribution, which this report provides.
const PERMISSIVE_FALLBACK = new Set([
    'BlueOak-1.0.0',
    'CC0-1.0',
    'CC-BY-3.0',
    'CC-BY-4.0',
    'Unicode-3.0',
    'Unicode-DFS-2016',
]);

const RISK_ORDER = [Risk.low, Risk.medium, Risk.high, Risk.unknown];

export const toRisk = (category: string | null | undefined): Risk => {
    if (!category) {
        return Risk.unknown;
    }
    if (/low/i.test(category)) {
        return Risk.low;
    }
    if (/medium/i.test(category)) {
        return Risk.medium;
    }
    return /high/i.test(category) ? Risk.high : Risk.unknown;
};

/** For "A OR B" the least restrictive choice applies; otherwise the most restrictive does. */
export const combineRisks = (risks: Risk[], anyOf: boolean): Risk | undefined => {
    if (risks.length === 0) {
        return undefined;
    }
    const sorted = [...risks].sort((a, b) => RISK_ORDER.indexOf(a) - RISK_ORDER.indexOf(b));
    return anyOf ? sorted[0] : sorted[sorted.length - 1];
};

type GrantPackage = {
    id: string;
    decision?: string;
    name: string;
    version: string;
    licenses?: { id?: string; riskCategory?: string | null }[];
};

const grantEnv = { ...process.env, GRANT_CHECK_FOR_APP_UPDATE: 'false' };

const runGrant = async (grant: string, args: string[], sbomPath: string): Promise<GrantPackage[]> => {
    const outFile = path.join(path.dirname(sbomPath), `grant-${args[0]}.json`);
    await exec(grant, [...args, '--output', 'json', '--output-file', outFile, '--no-output', '--quiet'], {
        env: grantEnv,
    });
    // grant check exits 1 for policy violations, so judge success by the report it wrote.
    if (!fs.existsSync(outFile)) {
        throw new Error(`grant ${args[0]} failed to produce a report.`);
    }
    const report = JSON.parse(fs.readFileSync(outFile, 'utf8'));
    return report.run?.targets?.[0]?.evaluation?.findings?.packages ?? [];
};

const findMatch = (found: GrantPackage[], pkg: Package) => {
    const id = `${GRANT_TYPES[pkg.ecosystem] ?? pkg.ecosystem}:${pkg.name}@${pkg.version}`;
    return found.find((p) => p.id === id) ?? found.find((p) => p.name === pkg.name && p.version === pkg.version);
};

/** Sets `risk` on each package from grant's license risk categories. */
export const assessRisk = async (grant: string, pkgs: Package[], sbomPath: string) => {
    const found = await runGrant(grant, ['list', sbomPath], sbomPath);
    for (const pkg of pkgs) {
        const risks = (findMatch(found, pkg)?.licenses ?? []).map((l) =>
            !l.riskCategory && l.id && PERMISSIVE_FALLBACK.has(l.id) ? Risk.low : toRisk(l.riskCategory),
        );
        pkg.risk = combineRisks(risks, pkg.licenses.some((l) => /\sOR\s/.test(l)));
    }
};

// Used by --check when the project has no .grant.yaml of its own.
export const DEFAULT_POLICY = `# findl default policy: permissive licenses only.
allow:
  - 0BSD
  - Apache-2.0
  - BlueOak-1.0.0
  - BSD-2-Clause
  - BSD-3-Clause
  - BSL-1.0
  - CC0-1.0
  - CC-BY-4.0
  - ISC
  - MIT
  - MIT-0
  - Python-2.0
  - Unicode-3.0
  - Unicode-DFS-2016
  - Unlicense
  - Zlib
require-license: true
`;

/**
 * Runs `grant check` on the SBOM with the project's .grant.yaml (or findl's
 * default policy) and returns the packages it denies.
 */
export const findProjectPolicy = (cwd: string) =>
    ['.grant.yaml', '.grant.yml'].map((f) => path.join(cwd, f)).find((f) => fs.existsSync(f));

export const checkPolicy = async (grant: string, pkgs: Package[], sbomPath: string, cwd: string) => {
    const projectPolicy = findProjectPolicy(cwd);
    const policy = projectPolicy ?? path.join(path.dirname(sbomPath), 'policy.yaml');
    if (!projectPolicy) {
        fs.writeFileSync(policy, DEFAULT_POLICY);
    }
    const found = await runGrant(grant, ['check', sbomPath, '--config', policy], sbomPath);
    const denied = pkgs.filter((pkg) => findMatch(found, pkg)?.decision === 'deny');
    const allowed = pkgs.filter((pkg) => findMatch(found, pkg)?.decision === 'allow');
    return { denied, allowed, policy: projectPolicy ?? 'findl default policy' };
};

/** Writes the SBOM to a new temp folder (the caller removes it). */
export const writeSbom = (pkgs: Package[]) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'findl-'));
    const file = path.join(dir, 'sbom.cdx.json');
    fs.writeFileSync(file, JSON.stringify(toCycloneDX(pkgs), null, 2));
    return file;
};
