export type Ecosystem = 'npm' | 'pub' | 'cocoapods' | 'swift' | 'maven' | string;

export enum Risk {
    low = 'low',
    medium = 'medium',
    high = 'high',
    // A license grant couldn't categorise, usually a non-SPDX or proprietary one.
    unknown = 'unknown',
}

/** Where a license came from, e.g. { source: 'package.json', licenses: ['MIT'] }. */
export type LicenseSource = { source: string; licenses: string[] };

export type Package = {
    ecosystem: Ecosystem;
    name: string;
    version: string;
    /** SPDX ids/expressions where possible, otherwise the declared name. Empty if none found. */
    licenses: string[];
    /**
     * Set when the declared license and the package's own license files disagree.
     * `licenses` then holds both until someone records the right one in .findllicenses.
     */
    licenseConflict?: LicenseSource[];
    description?: string;
    url?: string;
    purl?: string;
    /** The project depends on this directly (as opposed to transitively). */
    direct: boolean;
    /** Packages that bring this one in, e.g. the React Native library whose Android module declares it. */
    via?: string[];
    /** Packages this one depends on, where the lockfile or build records the graph. */
    dependsOn?: Package[];
    /**
     * For a transitive package: package names from a direct dependency down to this
     * one, e.g. ['my-mit-module', 'some-helper', 'gpl-child'].
     */
    path?: string[];
    /** File the package was found in, relative to cwd. */
    source: string;
    risk?: Risk;
    /** Not permissive, but the project's .grant.yaml allows its license: it's been reviewed. */
    approved?: boolean;
};

export type Options = {
    cwd: string;
    out: string;
    deep: boolean;
    dev: boolean;
    gradle: boolean;
    offline: boolean;
    check: boolean;
    verbose: boolean;
    /** Markdown summary of issues (PR description, job summary). */
    summary?: string;
    json?: string;
};
