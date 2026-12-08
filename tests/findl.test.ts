import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { explainEmpty } from '../src/findl';

let root: string;
const write = (file: string, contents: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), contents);
};

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'findl-test-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('explainEmpty', () => {
    it('says nothing for a project without third-party dependencies', () => {
        write('App.xcodeproj/project.pbxproj', '{ objects = { }; }');
        write('package.json', '{"name":"tools","devDependencies":{"x":"1"}}');
        expect(explainEmpty(root)).toEqual([]);
    });

    it('points at manifests that are missing their lockfile', () => {
        write('package.json', '{"dependencies":{"react":"19"}}');
        write('ios/Podfile', "pod 'Alamofire'");
        write('ios/Podfile.lock', '');
        write('app/pubspec.yaml', 'name: app');
        write('App.xcodeproj/project.pbxproj', 'isa = XCRemoteSwiftPackageReference;');
        const hints = explainEmpty(root);
        expect(hints).toHaveLength(3);
        expect(hints[0]).toContain('package.json has no lockfile');
        expect(hints[1]).toContain('flutter pub get');
        expect(hints[2]).toContain('App.xcodeproj uses Swift packages but has no Package.resolved');
    });
});
