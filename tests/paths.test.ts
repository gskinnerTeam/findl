import { describe, expect, it } from 'vitest';
import { assignPaths, unreachable } from '../src/paths';
import { toPackages } from '../src/syft';
import { Package } from '../src/types';

const pkg = (name: string, overrides: Partial<Package> = {}): Package => ({
    ecosystem: 'npm',
    name,
    version: '1.0.0',
    licenses: ['MIT'],
    direct: false,
    source: 'yarn.lock',
    ...overrides,
});

describe('assignPaths', () => {
    it('finds the shortest path from a direct dependency', () => {
        const gpl = pkg('gpl-child');
        const helper = pkg('helper', { dependsOn: [gpl] });
        const deep = pkg('deep', { dependsOn: [helper] });
        const a = pkg('a', { direct: true, dependsOn: [deep] });
        const b = pkg('b', { direct: true, dependsOn: [helper] });
        const orphan = pkg('orphan');
        assignPaths([a, b, deep, helper, gpl, orphan]);

        expect(gpl.path).toEqual(['b', 'helper', 'gpl-child']);
        expect(deep.path).toEqual(['a', 'deep']);
        expect(a.path).toBeUndefined();
        expect(orphan.path).toBeUndefined();
    });

    it('follows links to a duplicate of a package by id', () => {
        const child = pkg('child');
        const copy = pkg('child');
        const parent = pkg('parent', { direct: true, dependsOn: [copy] });
        assignPaths([parent, child]);
        expect(child.path).toEqual(['parent', 'child']);
    });

    it('starts from the package a root came in through, and keeps collector paths', () => {
        const prov = pkg('bcprov', { ecosystem: 'maven' });
        const util = pkg('bcutil', { ecosystem: 'maven', direct: true, via: ['expo-updates'], dependsOn: [prov] });
        const preset = pkg('preset', { path: ['x', 'preset'] });
        assignPaths([util, prov, preset]);
        expect(prov.path).toEqual(['expo-updates', 'bcutil', 'bcprov']);
        expect(preset.path).toEqual(['x', 'preset']);
    });
});

describe('toPackages', () => {
    it("links packages with syft's dependency-of relationships", () => {
        const artifact = (id: string, name: string) => ({ id, name, version: '1.0.0', type: 'npm' });
        const [tough, universalify] = toPackages({
            artifacts: [artifact('1', 'tough-cookie'), artifact('2', 'universalify')],
            relationships: [
                // universalify is a dependency of tough-cookie.
                { parent: '2', child: '1', type: 'dependency-of' },
                { parent: '1', child: '1', type: 'dependency-of' },
                { parent: '1', child: 'file', type: 'evident-by' },
            ],
        });
        expect(tough.dependsOn?.map((p) => p.name)).toEqual(['universalify']);
        expect(universalify.dependsOn).toBeUndefined();
    });
});

describe('unreachable', () => {
    it('finds packages no direct dependency leads to, where the lockfile has a graph', () => {
        const child = pkg('child');
        const parent = pkg('parent', { direct: true, dependsOn: [child] });
        const devTool = pkg('turbo');
        const swift = pkg('swift-thing', { ecosystem: 'swift', source: 'Package.resolved' });
        const pkgs = [parent, child, devTool, swift];
        assignPaths(pkgs);
        expect(unreachable(pkgs).map((p) => p.name)).toEqual(['turbo']);
    });
});
