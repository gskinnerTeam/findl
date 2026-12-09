import ignore from 'ignore';
import * as path from 'path';
import { normalizeLicense } from './licenses';
import { Package } from './types';
import { readText } from './util';

export const LICENSES_FILE = '.findllicenses';

export type LicenseRule = {
    line: number;
    pattern: string;
    license: string;
    matches: (pkg: Package) => boolean;
};

/** Patterns use .findlignore's syntax: a package name/glob, or `<ecosystem>/<name>`. */
export const packageMatcher = (patterns: string | string[]) => {
    const ig = ignore().add(patterns);
    return (pkg: Package) => ig.ignores(pkg.name) || ig.ignores(`${pkg.ecosystem}/${pkg.name}`);
};

/**
 * Parses `.findllicenses`: one `<package pattern> = <license>` per line, `#` for comments.
 */
export const parseLicenseRules = (text: string) => {
    const rules: LicenseRule[] = [];
    const errors: string[] = [];
    text.split(/\r?\n/).forEach((raw, i) => {
        const line = raw.trim();
        if (line === '' || line.startsWith('#')) {
            return;
        }
        const separator = line.indexOf('=');
        const pattern = line.slice(0, Math.max(separator, 0)).trim();
        const license = line.slice(separator + 1).trim();
        if (separator === -1 || pattern === '' || license === '') {
            errors.push(`line ${i + 1}: expected "<package> = <license>", got "${line}"`);
            return;
        }
        rules.push({ line: i + 1, pattern, license: normalizeLicense(license), matches: packageMatcher(pattern) });
    });
    return { rules, errors };
};

export const loadLicenseRules = (cwd: string) =>
    parseLicenseRules(readText(path.join(cwd, LICENSES_FILE)) ?? '');

/** Sets the license of every package a rule matches (first matching line wins). */
export const applyLicenseRules = (pkgs: Package[], rules: LicenseRule[]) => {
    const used = new Set<LicenseRule>();
    const changed: Package[] = [];
    for (const pkg of pkgs) {
        const rule = rules.find((r) => r.matches(pkg));
        if (rule) {
            used.add(rule);
            pkg.licenses = [rule.license];
            // You've said which license applies.
            delete pkg.licenseConflict;
            changed.push(pkg);
        }
    }
    return { changed, unused: rules.filter((r) => !used.has(r)) };
};
