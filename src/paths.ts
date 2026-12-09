import { Package } from './types';

export const packageId = (pkg: Package) => `${pkg.ecosystem}:${pkg.name}@${pkg.version}`;

/**
 * Gives each transitive package the shortest chain of package names from a direct
 * dependency down to it, following `dependsOn`. A path a collector already set
 * (Gradle reads its own from the dependency tree) is kept.
 */
export const assignPaths = (pkgs: Package[]) => {
    const byId = new Map(pkgs.map((p) => [packageId(p), p]));
    const previous = new Map<string, string | null>();
    const queue: string[] = [];
    for (const pkg of pkgs) {
        const id = packageId(pkg);
        if (pkg.direct && !previous.has(id)) {
            previous.set(id, null);
            queue.push(id);
        }
    }
    for (let i = 0; i < queue.length; i++) {
        for (const dependency of byId.get(queue[i])?.dependsOn ?? []) {
            const id = packageId(dependency);
            if (byId.has(id) && !previous.has(id)) {
                previous.set(id, queue[i]);
                queue.push(id);
            }
        }
    }
    for (const pkg of pkgs) {
        if (pkg.direct || pkg.path || !previous.has(packageId(pkg))) {
            continue;
        }
        const chain: Package[] = [];
        for (let id: string | null | undefined = packageId(pkg); id; id = previous.get(id)) {
            chain.unshift(byId.get(id) as Package);
        }
        // Start from the package that brought the root in, e.g. the npm package of a Gradle module.
        pkg.path = [...(chain[0].via?.slice(0, 1) ?? []), ...chain.map((p) => p.name)];
    }
};

/**
 * Packages no direct dependency leads to, in lockfiles that record the dependency
 * graph. They're dev-only tooling: syft can't tell dev from production entries in
 * every lockfile (Yarn Berry's, for one), so the graph decides. Lockfiles without
 * a graph (Package.resolved) keep everything.
 */
export const unreachable = (pkgs: Package[]) => {
    const withGraph = new Set(pkgs.filter((p) => p.dependsOn?.length || p.path).map((p) => p.source));
    return pkgs.filter((p) => !p.direct && !p.path && withGraph.has(p.source));
};
