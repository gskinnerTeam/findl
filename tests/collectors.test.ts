import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    enrichPods,
    npmPackageForPath,
    parsePodfileLock,
    trunkSpecPath,
} from '../src/collectors/cocoapods';
import { crossCheck, enrichNpm, manifestLicenses, manifestUrl } from '../src/collectors/npm';
import { enrichPub, licenseFromTags, reachable } from '../src/collectors/pub';
import { enrichSwift, parseResolved } from '../src/collectors/swift';
import { Options, Package } from '../src/types';
import { setOffline } from '../src/util';

const MIT_TEXT = 'Permission is hereby granted, free of charge, to any person obtaining a copy';

let root: string;
const write = (file: string, contents: string | object) => {
    const full = path.join(root, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof contents === 'string' ? contents : JSON.stringify(contents));
};
const options = (overrides: Partial<Options> = {}): Options => ({
    cwd: root,
    out: path.join(root, 'out.md'),
    deep: true,
    dev: false,
    gradle: false,
    offline: true,
    check: false,
    verbose: false,
    ...overrides,
});
const pkg = (ecosystem: string, name: string, version: string, source: string, licenses: string[] = []): Package => ({
    ecosystem,
    name,
    version,
    source,
    licenses,
    direct: true,
});

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'findl-test-'));
    setOffline(true);
});

afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    setOffline(false);
});

describe('npm', () => {
    it('reads license variants from package.json', () => {
        expect(manifestLicenses({ license: 'mit' })).toEqual(['MIT']);
        expect(manifestLicenses({ license: { type: 'ISC' } as never })).toEqual(['ISC']);
        expect(manifestLicenses({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] })).toEqual(['MIT', 'Apache-2.0']);
        expect(manifestLicenses({ licenses: { type: 'BSD' } })).toEqual(['BSD']);
        expect(manifestLicenses({})).toEqual([]);
    });

    it('builds a browsable repository url', () => {
        expect(manifestUrl({ repository: 'git+https://github.com/a/b.git' })).toBe('https://github.com/a/b');
        expect(manifestUrl({ repository: { url: 'git@github.com:a/b.git', directory: 'packages/c' } })).toBe(
            'https://github.com/a/b/tree/HEAD/packages/c',
        );
        expect(manifestUrl({ homepage: 'https://example.com' })).toBe('https://example.com');
    });

    it('fills metadata from node_modules and works out direct dependencies', async () => {
        write('package.json', { name: 'my-app', dependencies: { left: '^1.0.0' }, devDependencies: { jest: '*' } });
        write('node_modules/left/package.json', { name: 'left', version: '1.1.0', license: 'MIT', description: 'Left pad', repository: 'github:a/left' });
        write('node_modules/right/package.json', { name: 'right', version: '2.0.0', license: 'ISC' });
        write('node_modules/right/node_modules/left/package.json', { name: 'left', version: '0.9.0', license: 'BSD-2-Clause' });

        const result = await enrichNpm(
            [
                pkg('npm', 'my-app', '1.0.0', 'package-lock.json'),
                pkg('npm', 'left', '1.1.0', 'package-lock.json'),
                pkg('npm', 'left', '0.9.0', 'package-lock.json'),
                pkg('npm', 'right', '2.0.0', 'package-lock.json'),
            ],
            options(),
        );

        expect(result.map((p) => `${p.name}@${p.version}`)).toEqual(['left@1.1.0', 'left@0.9.0', 'right@2.0.0']);
        const [left, oldLeft, right] = result;
        expect(left).toMatchObject({ licenses: ['MIT'], description: 'Left pad', url: 'https://github.com/a/left', direct: true });
        expect(oldLeft).toMatchObject({ licenses: ['BSD-2-Clause'], direct: false });
        expect(right).toMatchObject({ licenses: ['ISC'], direct: false, url: 'https://www.npmjs.com/package/right' });
    });
    it("checks the declared license against the package's LICENSE file", async () => {
        const APACHE = 'Apache License\nVersion 2.0, January 2004'.replace('\n', ', ');
        write('package.json', { name: 'my-app', dependencies: { agrees: '*', wrong: '*', silent: '*', pointer: '*' } });
        write('node_modules/agrees/package.json', { name: 'agrees', version: '1.0.0', license: '(MIT OR Apache-2.0)' });
        write('node_modules/agrees/LICENSE', MIT_TEXT);
        write('node_modules/wrong/package.json', { name: 'wrong', version: '1.0.0', license: 'ISC' });
        write('node_modules/wrong/LICENSE', APACHE);
        write('node_modules/silent/package.json', { name: 'silent', version: '1.0.0' });
        write('node_modules/silent/LICENSE', MIT_TEXT);
        write('node_modules/pointer/package.json', { name: 'pointer', version: '1.0.0', license: 'SEE LICENSE IN LICENSE.md' });
        write('node_modules/pointer/LICENSE.md', APACHE);

        const result = await enrichNpm(
            ['agrees', 'wrong', 'silent', 'pointer'].map((name) => pkg('npm', name, '1.0.0', 'package-lock.json')),
            options(),
        );
        const [agrees, wrong, silent, pointer] = result;
        expect(agrees.licenses).toEqual(['(MIT OR Apache-2.0)']);
        expect(agrees.licenseConflict).toBeUndefined();
        expect(wrong.licenses).toEqual(['ISC', 'Apache-2.0']);
        expect(wrong.licenseConflict).toEqual([
            { source: 'package.json', licenses: ['ISC'] },
            { source: 'LICENSE file', licenses: ['Apache-2.0'] },
        ]);
        expect(silent).toMatchObject({ licenses: ['MIT'] });
        expect(silent.licenseConflict).toBeUndefined();
        expect(pointer).toMatchObject({ licenses: ['Apache-2.0'] });
    });

    it("doesn't compare against another version's LICENSE file", async () => {
        write('package.json', { name: 'my-app', dependencies: { relicensed: '*' } });
        write('node_modules/relicensed/package.json', { name: 'relicensed', version: '2.0.0', license: 'BUSL-1.1' });
        write('node_modules/relicensed/LICENSE', 'Business Source License 1.1');

        const [old] = await enrichNpm([pkg('npm', 'relicensed', '1.0.0', 'package-lock.json', ['MPL-2.0'])], options());
        expect(old.licenses).toEqual(['MPL-2.0']);
        expect(old.licenseConflict).toBeUndefined();
    });

    it('leaves a package alone when no license file was recognised', () => {
        const p = pkg('npm', 'x', '1.0.0', 'package-lock.json', ['MIT']);
        crossCheck(p, [], 'LICENSE file');
        expect(p).toMatchObject({ licenses: ['MIT'] });
        expect(p.licenseConflict).toBeUndefined();
    });

    it('includes the dependencies of local modules (./modules/*) but not the modules themselves', async () => {
        write('package.json', { name: 'my-app', dependencies: { 'rn-some-native-module': 'file:./modules/rn-some-native-module' } });
        write('modules/rn-some-native-module/package.json', {
            name: 'rn-some-native-module',
            dependencies: { 'react-native-nitro-modules': '^0.30.0' },
        });
        write('modules/rn-some-native-module/expo-module.config.json', '{}');
        write('node_modules/react-native-nitro-modules/package.json', { name: 'react-native-nitro-modules', version: '0.30.0', license: 'MIT' });

        const result = await enrichNpm(
            [
                pkg('npm', 'rn-some-native-module', '1.0.0', 'package-lock.json'),
                pkg('npm', 'react-native-nitro-modules', '0.30.0', 'package-lock.json'),
            ],
            options({ deep: false }),
        );
        expect(result.map((p) => [p.name, p.direct, p.licenses])).toEqual([['react-native-nitro-modules', true, ['MIT']]]);
    });
});

describe('pub', () => {
    const graph = {
        roots: ['app'],
        packages: [
            { name: 'app', dependencies: ['http', 'flutter'], devDependencies: ['build_runner'] },
            { name: 'http', dependencies: ['meta'] },
            { name: 'build_runner', dependencies: ['analyzer'] },
            { name: 'meta' },
            { name: 'analyzer' },
            { name: 'flutter' },
        ],
    };

    it('follows dependencies but not dev dependencies', () => {
        expect([...reachable(graph, false)].sort()).toEqual(['flutter', 'http', 'meta']);
        expect([...reachable(graph, true)].sort()).toEqual(['analyzer', 'build_runner', 'flutter', 'http', 'meta']);
    });

    it('reads pub.dev license tags', () => {
        expect(licenseFromTags(['license:bsd-3-clause', 'license:fsf-libre', 'license:osi-approved', 'sdk:dart'])).toEqual([
            'BSD-3-Clause',
        ]);
        expect(licenseFromTags(['license:unknown'])).toEqual([]);
    });

    it('drops dev-only packages and reads licenses from the pub cache', async () => {
        write('pubspec.lock', `packages:
  http:
    dependency: "direct main"
    description: { name: http, url: "https://pub.dev" }
    source: hosted
    version: "1.2.0"
  meta:
    dependency: transitive
    description: { name: meta, url: "https://pub.dev" }
    source: hosted
    version: "1.9.0"
  build_runner:
    dependency: "direct dev"
    description: { name: build_runner, url: "https://pub.dev" }
    source: hosted
    version: "2.4.0"
  analyzer:
    dependency: transitive
    description: { name: analyzer, url: "https://pub.dev" }
    source: hosted
    version: "6.0.0"
  flutter:
    dependency: "direct main"
    description: flutter
    source: sdk
    version: "0.0.0"
`);
        write('.dart_tool/package_graph.json', graph);
        write('.dart_tool/package_config.json', {
            packages: [{ name: 'http', rootUri: '../cache/http-1.2.0' }],
        });
        write('cache/http-1.2.0/LICENSE', MIT_TEXT);
        write('cache/http-1.2.0/pubspec.yaml', 'name: http\ndescription: HTTP client\nrepository: https://github.com/dart-lang/http\n');

        const result = await enrichPub(
            ['http', 'meta', 'build_runner', 'analyzer', 'flutter'].map((n) => pkg('pub', n, '1.0.0', 'pubspec.lock')),
            options(),
        );
        const byName = Object.fromEntries(result.map((p) => [p.name, p]));
        expect(Object.keys(byName).sort()).toEqual(['flutter', 'http', 'meta']);
        expect(byName.http).toMatchObject({ licenses: ['MIT'], description: 'HTTP client', direct: true, url: 'https://github.com/dart-lang/http' });
        expect(byName.meta).toMatchObject({ licenses: [], direct: false, url: 'https://pub.dev/packages/meta' });
        expect(byName.flutter).toMatchObject({ licenses: ['BSD-3-Clause'], direct: true });
    });
});

describe('cocoapods', () => {
    const lock = `PODS:
  - Alamofire (5.8.1)
  - GoogleUtilities/Environment (7.12.0)
  - GoogleUtilities/Logger (7.12.0)
  - RNScreens (3.29.0)
  - Mine (1.0.0)

DEPENDENCIES:
  - Alamofire
  - RNScreens (from \`../node_modules/react-native-screens\`)
  - Mine (from \`./LocalPods/Mine\`)

EXTERNAL SOURCES:
  RNScreens:
    :path: "../node_modules/react-native-screens"
  Mine:
    :path: "./LocalPods/Mine"
`;

    it('parses direct dependencies and external sources', () => {
        const { direct, external } = parsePodfileLock(lock);
        expect([...direct]).toEqual(['Alamofire', 'RNScreens', 'Mine']);
        expect(external.RNScreens[':path']).toBe('../node_modules/react-native-screens');
    });

    it('reads the dependency graph between root pods', () => {
        const { graph } = parsePodfileLock(`PODS:
  - Firebase/Core (10.0.0):
    - Firebase/CoreOnly
    - FirebaseAnalytics (~> 10.0)
  - Firebase/CoreOnly (10.0.0):
    - FirebaseCore (= 10.0.0)
  - FirebaseAnalytics (10.0.0):
    - GoogleUtilities/Logger (~> 7.8)
  - FirebaseCore (10.0.0)
  - GoogleUtilities/Logger (7.12.0)

DEPENDENCIES:
  - Firebase/Core
`);
        expect([...(graph.get('Firebase') ?? [])]).toEqual(['FirebaseAnalytics', 'FirebaseCore']);
        expect([...(graph.get('FirebaseAnalytics') ?? [])]).toEqual(['GoogleUtilities']);
        expect([...(graph.get('FirebaseCore') ?? [])]).toEqual([]);
    });

    it('maps local pods to their npm package', () => {
        expect(npmPackageForPath('../node_modules/react-native-screens')).toBe('react-native-screens');
        expect(npmPackageForPath('../node_modules/@react-native-async-storage/async-storage')).toBe(
            '@react-native-async-storage/async-storage',
        );
        expect(npmPackageForPath('../node_modules/react-native/ReactCommon/yoga')).toBe('react-native');
        expect(npmPackageForPath('./LocalPods/Mine')).toBeUndefined();
    });

    it('treats pods that local or autolinked pods depend on as direct', () => {
        const { direct } = parsePodfileLock(`PODS:
  - RNSomeNativeModule (1.0.0):
    - React-Core
    - SDWebImage (~> 5.19)
  - RNFirebase (21.0.0):
    - FirebaseCore (= 11.0.0)
  - FirebaseCore (11.0.0):
    - GoogleUtilities/Environment (~> 8.0)
  - GoogleUtilities/Environment (8.0.0)
  - SDWebImage (5.19.0):
    - SDWebImage/Core (= 5.19.0)
  - SDWebImage/Core (5.19.0)

DEPENDENCIES:
  - RNSomeNativeModule (from \`../modules/rn-some-native-module/ios\`)
  - RNFirebase (from \`../node_modules/@react-native-firebase/app\`)

EXTERNAL SOURCES:
  RNSomeNativeModule:
    :path: "../modules/rn-some-native-module/ios"
  RNFirebase:
    :path: "../node_modules/@react-native-firebase/app"
`);
        expect(direct.has('SDWebImage')).toBe(true);
        expect(direct.has('FirebaseCore')).toBe(true);
        expect(direct.has('GoogleUtilities')).toBe(false);
    });

    it('uses the CocoaPods trunk shard layout', () => {
        expect(trunkSpecPath('Alamofire', '5.8.1')).toBe('Specs/d/a/2/Alamofire/5.8.1/Alamofire.podspec.json');
    });

    it('keeps third-party pods, collapses subspecs and skips local pods', async () => {
        write('ios/Podfile.lock', lock);
        write('ios/Pods/Alamofire/LICENSE', MIT_TEXT);
        const result = await enrichPods(
            [
                pkg('cocoapods', 'Alamofire', '5.8.1', 'ios/Podfile.lock'),
                pkg('cocoapods', 'GoogleUtilities/Environment', '7.12.0', 'ios/Podfile.lock'),
                pkg('cocoapods', 'GoogleUtilities/Logger', '7.12.0', 'ios/Podfile.lock'),
                pkg('cocoapods', 'RNScreens', '3.29.0', 'ios/Podfile.lock'),
                pkg('cocoapods', 'Mine', '1.0.0', 'ios/Podfile.lock'),
            ],
            options(),
        );
        expect(result.map((p) => p.name)).toEqual(['Alamofire', 'GoogleUtilities']);
        expect(result[0]).toMatchObject({ licenses: ['MIT'], direct: true });
        expect(result[1]).toMatchObject({ direct: false, url: 'https://cocoapods.org/pods/GoogleUtilities' });
    });
});

describe('swift', () => {
    it('reads v1 and v2+ Package.resolved files', () => {
        expect(parseResolved({ pins: [{ identity: 'alamofire', location: 'https://github.com/Alamofire/Alamofire.git' }] }).get('alamofire')).toBe(
            'https://github.com/Alamofire/Alamofire',
        );
        expect(parseResolved({ object: { pins: [{ package: 'Nuke', repositoryURL: 'https://github.com/kean/Nuke' }] } }).get('nuke')).toBe(
            'https://github.com/kean/Nuke',
        );
    });

    it('uses checkouts for licenses and the Xcode project for direct dependencies', async () => {
        const resolved = 'App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved';
        write(resolved, {
            pins: [
                { identity: 'alamofire', location: 'https://github.com/Alamofire/Alamofire.git' },
                { identity: 'swift-collections', location: 'https://github.com/apple/swift-collections' },
            ],
            version: 2,
        });
        write('App.xcodeproj/project.pbxproj', 'repositoryURL = "https://github.com/Alamofire/Alamofire.git";');
        write('.build/checkouts/Alamofire/LICENSE', MIT_TEXT);

        const [alamofire, collections] = await enrichSwift(
            [pkg('swift', 'alamofire', '5.9.1', resolved), pkg('swift', 'swift-collections', '1.1.0', resolved)],
            options(),
        );
        expect(alamofire).toMatchObject({ name: 'Alamofire', licenses: ['MIT'], direct: true, url: 'https://github.com/Alamofire/Alamofire' });
        expect(collections).toMatchObject({ name: 'swift-collections', direct: false });
    });
});
