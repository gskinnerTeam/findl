import { describe, expect, it } from 'vitest';
import { applyLicenseRules, parseLicenseRules } from '../src/overrides';
import { Package } from '../src/types';

const pkg = (name: string, ecosystem = 'pub', licenses: string[] = []): Package => ({
    ecosystem,
    name,
    version: '1.0.0',
    licenses,
    direct: true,
    source: 'pubspec.lock',
});

describe('parseLicenseRules', () => {
    it('reads "<pattern> = <license>" lines, skipping comments and blanks', () => {
        const { rules, errors } = parseLicenseRules(`
# Confirmed with the gtween authors
gtween = mit
syncfusion_flutter_* = Syncfusion Community License
maven/com.example:thing = The Apache Software License, Version 2.0
`);
        expect(errors).toEqual([]);
        expect(rules.map((r) => [r.line, r.pattern, r.license])).toEqual([
            [3, 'gtween', 'MIT'],
            [4, 'syncfusion_flutter_*', 'Syncfusion Community License'],
            [5, 'maven/com.example:thing', 'Apache-2.0'],
        ]);
    });

    it('reports malformed lines', () => {
        const { rules, errors } = parseLicenseRules('gtween MIT\n= MIT\ngtween =\n');
        expect(rules).toEqual([]);
        expect(errors).toHaveLength(3);
        expect(errors[0]).toContain('line 1');
    });
});

describe('applyLicenseRules', () => {
    it('sets licenses by name, glob or ecosystem/name; first match wins', () => {
        const { rules } = parseLicenseRules(`
gtween = MIT
syncfusion_flutter_calendar = LicenseRef-Syncfusion
syncfusion_* = Syncfusion Community License
npm/readline = BSD-3-Clause
`);
        const pkgs = [
            pkg('gtween'),
            pkg('syncfusion_flutter_calendar'),
            pkg('syncfusion_flutter_core'),
            pkg('readline', 'npm', ['BSD']),
            pkg('readline', 'pub', ['MIT']),
            pkg('http', 'pub', ['BSD-3-Clause']),
        ];
        const { changed, unused } = applyLicenseRules(pkgs, rules);

        expect(pkgs.map((p) => `${p.ecosystem}/${p.name}: ${p.licenses.join(', ')}`)).toEqual([
            'pub/gtween: MIT',
            'pub/syncfusion_flutter_calendar: LicenseRef-Syncfusion',
            'pub/syncfusion_flutter_core: Syncfusion Community License',
            'npm/readline: BSD-3-Clause',
            'pub/readline: MIT',
            'pub/http: BSD-3-Clause',
        ]);
        expect(changed).toHaveLength(4);
        expect(unused).toEqual([]);
    });

    it('returns rules that match nothing', () => {
        const { rules } = parseLicenseRules('gtween = MIT\nold_package = MIT\n');
        const { unused } = applyLicenseRules([pkg('gtween')], rules);
        expect(unused.map((r) => r.pattern)).toEqual(['old_package']);
    });

    it('resolves a license conflict', () => {
        const forge = {
            ...pkg('node-forge', 'npm', ['ISC', 'Apache-2.0']),
            licenseConflict: [
                { source: 'package.json', licenses: ['ISC'] },
                { source: 'LICENSE file', licenses: ['Apache-2.0'] },
            ],
        };
        applyLicenseRules([forge], parseLicenseRules('node-forge = Apache-2.0').rules);
        expect(forge.licenses).toEqual(['Apache-2.0']);
        expect(forge.licenseConflict).toBeUndefined();
    });
});
