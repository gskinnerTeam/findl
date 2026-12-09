import { describe, expect, it } from 'vitest';
import { combineRisks, toCycloneDX, toRisk } from '../src/grant';
import { hasIssue, issueCount, pathLabel, renderMarkdown, renderSummaryMarkdown, summarize, toEntries, toJSON } from '../src/report';
import { assetName, platformKey, TOOLS } from '../src/tools';
import { Package, Risk } from '../src/types';
import { cleanRepoUrl, mapLimit } from '../src/util';

const pkg = (overrides: Partial<Package>): Package => ({
    ecosystem: 'npm',
    name: 'a',
    version: '1.0.0',
    licenses: ['MIT'],
    direct: true,
    source: 'package-lock.json',
    ...overrides,
});

describe('renderMarkdown', () => {
    it('adds a heading even for a single ecosystem', () => {
        const md = renderMarkdown([
            pkg({ name: 'zeta', description: 'Last', url: 'https://github.com/z/zeta' }),
            pkg({ name: 'Alpha', licenses: ['(MIT OR Apache-2.0)'] }),
            pkg({ name: 'none', licenses: [] }),
        ]);
        expect(md).toBe(
            '### JavaScript: npm (3)\n\n' +
                '##### **Alpha 1.0.0 (MIT OR Apache-2.0)**  \n\n  \n\n' +
                '##### **none 1.0.0 (no license found)**  \n\n  \n\n' +
                '##### **zeta 1.0.0 (MIT)**  \n\nLast  \n[https://github.com/z/zeta](https://github.com/z/zeta)\n',
        );
    });

    it('adds a heading per ecosystem when there are several', () => {
        const md = renderMarkdown([
            pkg({ ecosystem: 'maven', name: 'androidx.core:core', licenses: ['Apache-2.0'] }),
            pkg({ name: 'react' }),
            pkg({ ecosystem: 'cocoapods', name: 'Alamofire' }),
        ]);
        const headings = md.split('\n').filter((l) => l.startsWith('###'));
        expect(headings).toEqual([
            '### JavaScript: npm (1)',
            '##### **react 1.0.0 (MIT)**  ',
            '### iOS: CocoaPods (1)',
            '##### **Alamofire 1.0.0 (MIT)**  ',
            '### Android: Maven / Gradle (1)',
            '##### **androidx.core:core 1.0.0 (Apache-2.0)**  ',
        ]);
    });

    it('says which packages bring an entry in', () => {
        const md = renderMarkdown([
            pkg({
                ecosystem: 'maven',
                name: 'org.bouncycastle:bcutil-jdk15to18',
                version: '1.81',
                via: ['expo-updates'],
                description: 'Bouncy Castle ASN.1 utility APIs.',
                url: 'https://www.bouncycastle.org',
            }),
        ]);
        expect(md).toBe(
            '### Android: Maven / Gradle (1)\n\n' +
                '##### **org.bouncycastle:bcutil-jdk15to18 1.81 (MIT)**  \n\n' +
                'Bouncy Castle ASN.1 utility APIs.  \n' +
                '  * *Included via expo-updates*\n\n' +
                '[https://www.bouncycastle.org](https://www.bouncycastle.org)\n',
        );
    });

    it('merges and shortens long via lists', () => {
        const entries = toEntries([
            pkg({ ecosystem: 'maven', name: 'kotlin', via: ['f', 'b', 'a'] }),
            pkg({ ecosystem: 'maven', name: 'kotlin', version: '2.0.0', via: ['c', 'd', 'e', 'a'] }),
        ]);
        expect(entries[0].via.sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
        expect(renderMarkdown([pkg({ via: ['f', 'b', 'a', 'c', 'd', 'e'] })])).toContain(
            'Included via a, b, c, d, e and 1 more',
        );
    });

    it('merges versions of the same package', () => {
        const [entry] = toEntries([pkg({ version: '1.0.0' }), pkg({ version: '2.0.0', licenses: ['ISC'] })]);
        expect(entry.versions).toEqual(['1.0.0', '2.0.0']);
        expect(entry.licenses).toEqual(['MIT', 'ISC']);
    });
});

describe('summary', () => {
    const pkgs = [
        pkg({ name: 'react', risk: Risk.low }),
        pkg({ name: 'mpl-thing', licenses: ['MPL-2.0'], risk: Risk.medium }),
        pkg({ ecosystem: 'maven', name: 'com.google.mlkit:barcode-scanning', licenses: ['ML Kit Terms of Service'], risk: Risk.unknown, source: 'android/app (releaseRuntimeClasspath)' }),
        pkg({ ecosystem: 'pub', name: 'gtween', licenses: [], source: 'pubspec.lock', url: 'https://github.com/a/gtween' }),
    ];

    it('groups packages by what needs attention', () => {
        const f = summarize(pkgs, { name: '.grant.yaml', denied: [pkgs[2]] });
        expect(f.total).toBe(4);
        expect(Object.entries(f.byEcosystem)).toEqual([['npm', 2], ['pub', 1], ['maven', 1]]);
        expect([f.permissive, f.weakCopyleft, f.review, f.missing].map((l) => l.map((e) => e.name))).toEqual([
            ['react'],
            ['mpl-thing'],
            ['com.google.mlkit:barcode-scanning'],
            ['gtween'],
        ]);
        expect(issueCount(f)).toBe(3);
        expect(f.policy?.denied.map((e) => e.name)).toEqual(['com.google.mlkit:barcode-scanning']);
    });

    it('renders a markdown summary for a PR', () => {
        const md = renderSummaryMarkdown(summarize(pkgs, { name: '.grant.yaml', denied: [pkgs[2]] }), 'installed-packages.md');
        expect(md).toContain('findl listed **4 packages** (JavaScript: npm: 2, Dart / Flutter (pub): 1, Android: Maven / Gradle: 1) in `installed-packages.md`.');
        expect(md).toContain('### ✖ License policy failed (.grant.yaml)');
        expect(md).toContain('| [gtween](https://github.com/a/gtween) | 1.0.0 | none | Dart / Flutter (pub) | direct | `pubspec.lock` |');
        expect(md).not.toContain('No license issues found.');
    });

    it('says when everything is fine', () => {
        const md = renderSummaryMarkdown(summarize([pkgs[0]], { name: 'findl default policy', denied: [] }), 'installed-packages.md');
        expect(md).toContain('✔ All packages pass the license policy (findl default policy).');
        expect(md).toContain('No license issues found.');
    });

    it('escapes table cells', () => {
        const md = renderSummaryMarkdown(summarize([pkg({ name: 'odd', licenses: ['A | B'], risk: Risk.unknown })]), 'x.md');
        expect(md).toContain('| A \\| B |');
    });

    it('exports JSON with a risk for every package', () => {
        const json = toJSON(pkgs, summarize(pkgs), '1.0.0');
        expect(json.summary).toMatchObject({ total: 4, missing: 1, review: 1, policy: null });
        expect(json.packages.map((p) => p.risk)).toEqual(['low', 'medium', 'unknown', 'missing']);
        expect(json.packages.every((p) => Array.isArray(p.via))).toBe(true);
        expect(json.packages.every((p) => p.path === null)).toBe(true);
    });

    describe('licenses that disagree', () => {
        const conflict = [
            { source: 'package.json', licenses: ['ISC'] },
            { source: 'LICENSE file', licenses: ['Apache-2.0'] },
        ];
        const wrong = pkg({ name: 'browser-sync-client', licenses: ['ISC', 'Apache-2.0'], licenseConflict: conflict, risk: Risk.low });
        const deep = pkg({ ...wrong, name: 'deep-wrong', direct: false, path: ['react', 'deep-wrong'] });
        const fine = pkg({ name: 'react', risk: Risk.low });
        const f = summarize([fine, wrong], undefined, [fine, wrong, deep]);

        it('lists them in their own section, not as permissive', () => {
            expect(hasIssue(wrong)).toBe(true);
            expect(hasIssue({ ...wrong, approved: true })).toBe(true);
            expect(f.permissive.map((e) => e.name)).toEqual(['react']);
            expect(f.conflicts.map((e) => e.name)).toEqual(['browser-sync-client', 'deep-wrong']);
            expect(issueCount(f)).toBe(2);
        });

        it('shows where each license came from', () => {
            expect(renderMarkdown([wrong])).toContain('(ISC in package.json ≠ Apache-2.0 in LICENSE file)');
            const md = renderSummaryMarkdown(f, 'installed-packages.md');
            expect(md).toContain('### ⚠️ Licenses that disagree');
            expect(md).toContain('| ISC in package.json ≠ Apache-2.0 in LICENSE file |');
            const json = toJSON([wrong], f, '1.0.0');
            expect(json.summary.conflicts).toBe(2);
            expect(json.packages[0].licenseConflict).toEqual(conflict);
        });
    });

    describe('licenses the project policy approves', () => {
        const sdk = pkg({
            ecosystem: 'maven',
            name: 'com.android.installreferrer:installreferrer',
            licenses: ['Android Software Development Kit License'],
            risk: Risk.unknown,
            approved: true,
        });
        const transitiveSdk = pkg({ ...sdk, name: 'com.android.other', direct: false, path: ['x', 'com.android.other'] });
        const mlkit = pkg({ ecosystem: 'maven', name: 'com.google.mlkit:common', licenses: ['ML Kit Terms of Service'], risk: Risk.unknown });
        const f = summarize([sdk, mlkit], undefined, [sdk, mlkit, transitiveSdk], '.grant.yaml');

        it('counts them as approved instead of flagging them', () => {
            expect(hasIssue(sdk)).toBe(false);
            expect(f.approved.map((e) => e.name)).toEqual(['com.android.installreferrer:installreferrer']);
            expect(f.review.map((e) => e.name)).toEqual(['com.google.mlkit:common']);
            expect(issueCount(f)).toBe(1);
        });

        it('says where they were approved', () => {
            const md = renderSummaryMarkdown(f, 'installed-packages.md');
            expect(md).toContain('| ✅ Approved in `.grant.yaml` | 1 |');
            expect(md).not.toContain('installreferrer');
            expect(toJSON([sdk], f, '1.0.0').summary.approved).toBe(1);
        });

        it('still lists them in the report', () => {
            expect(renderMarkdown([sdk])).toContain('com.android.installreferrer:installreferrer');
        });
    });

    describe('transitive dependencies', () => {
        const listed = [pkg({ name: 'my-mit-module', risk: Risk.low })];
        const helper = pkg({ name: 'helper', risk: Risk.low, direct: false, path: ['my-mit-module', 'helper'] });
        const gpl = pkg({
            name: 'gpl-child',
            version: '2.0.0',
            licenses: ['GPL-3.0-only'],
            risk: Risk.high,
            direct: false,
            path: ['my-mit-module', 'helper', 'gpl-child'],
        });
        const all = [...listed, helper, gpl];
        const f = summarize(listed, { name: 'findl default policy', denied: [gpl] }, all);

        it('checks every package but only surfaces transitive ones with issues', () => {
            expect(f.total).toBe(1);
            expect(f.checked).toBe(3);
            expect(f.permissive.map((e) => e.name)).toEqual(['my-mit-module']);
            expect(f.strongCopyleft.map((e) => e.name)).toEqual(['gpl-child']);
            expect(f.policy?.denied.map((e) => e.name)).toEqual(['gpl-child']);
            expect(issueCount(f)).toBe(1);
        });

        it('shows the path to each one in the summary', () => {
            const md = renderSummaryMarkdown(f, 'installed-packages.md');
            expect(md).toContain('and checked **3 packages**, including transitive dependencies.');
            expect(md).toContain("1 package with issues isn't listed in `installed-packages.md`");
            expect(md).toContain('| GPL-3.0-only | JavaScript: npm | my-mit-module → helper → gpl-child |');
        });

        it('labels direct packages and their via package', () => {
            const [entry] = toEntries([pkg({ ecosystem: 'maven', name: 'bcutil', via: ['expo-updates'] })]);
            expect(pathLabel(entry)).toBe('expo-updates → bcutil');
            const [unknown] = toEntries([pkg({ name: 'orphan', direct: false })]);
            expect(pathLabel(unknown)).toBe('transitive (path unknown)');
        });

        it('leaves them out of the report', () => {
            expect(renderMarkdown(listed)).not.toContain('gpl-child');
        });
    });
});

describe('grant helpers', () => {
    it('maps grant risk categories', () => {
        expect(toRisk('Permissive (Low Risk)')).toBe(Risk.low);
        expect(toRisk('Weak Copyleft (Medium Risk)')).toBe(Risk.medium);
        expect(toRisk('Strong Copyleft (High Risk)')).toBe(Risk.high);
        expect(toRisk(null)).toBe(Risk.unknown);
    });

    it('uses the least restrictive license for OR, the most restrictive otherwise', () => {
        expect(combineRisks([Risk.high, Risk.low], true)).toBe(Risk.low);
        expect(combineRisks([Risk.high, Risk.low], false)).toBe(Risk.high);
        expect(combineRisks([], false)).toBeUndefined();
    });

    it('writes CycloneDX components grant can read', () => {
        const bom = toCycloneDX([
            pkg({ licenses: ['(MIT OR Apache-2.0)'] }),
            pkg({ ecosystem: 'maven', name: 'g:a', licenses: ['Apache-2.0', 'Android Software Development Kit License'] }),
            pkg({ ecosystem: 'pub', name: 'http', licenses: [] }),
        ]);
        expect(bom.components[0]).toMatchObject({ purl: 'pkg:npm/a@1.0.0', licenses: [{ expression: '(MIT OR Apache-2.0)' }] });
        expect(bom.components[1].licenses).toEqual([
            { license: { id: 'Apache-2.0' } },
            { license: { name: 'Android Software Development Kit License' } },
        ]);
        expect(bom.components[2]).toMatchObject({ purl: 'pkg:pub/http@1.0.0', licenses: undefined });
    });
});

describe('tools', () => {
    it('maps node platforms to release assets', () => {
        expect(platformKey('darwin', 'arm64')).toBe('darwin_arm64');
        expect(platformKey('win32', 'x64')).toBe('windows_amd64');
        expect(platformKey('linux', 'ia32')).toBeNull();
        expect(assetName('syft', '1.0.0', 'linux_amd64')).toBe('syft_1.0.0_linux_amd64.tar.gz');
        expect(assetName('grant', '1.0.0', 'windows_arm64')).toBe('grant_1.0.0_windows_arm64.zip');
    });

    it('pins a checksum for every supported platform', () => {
        for (const tool of Object.values(TOOLS)) {
            for (const key of ['darwin_amd64', 'darwin_arm64', 'linux_amd64', 'linux_arm64', 'windows_amd64', 'windows_arm64']) {
                expect(tool.checksums[key]).toMatch(/^[a-f0-9]{64}$/);
            }
        }
    });
});

describe('util', () => {
    it.each([
        ['git+https://github.com/a/b.git', 'https://github.com/a/b'],
        ['git@github.com:a/b.git', 'https://github.com/a/b'],
        ['git://github.com/a/b', 'https://github.com/a/b'],
        ['github:a/b', 'https://github.com/a/b'],
        ['a/b', 'https://github.com/a/b'],
        ['https://example.com/x/#readme', 'https://example.com/x'],
        ['not a url', undefined],
    ])('cleanRepoUrl(%s)', (input, expected) => {
        expect(cleanRepoUrl(input)).toBe(expected);
    });

    it('mapLimit keeps order and limits concurrency', async () => {
        let active = 0;
        let peak = 0;
        const result = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
            active++;
            peak = Math.max(peak, active);
            await new Promise((r) => setTimeout(r, 5));
            active--;
            return n * 2;
        });
        expect(result).toEqual([2, 4, 6, 8, 10]);
        expect(peak).toBe(2);
    });
});
