import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { findGradleApps, npmMavenRepos, npmNameForModule, parseDependencyTree, parsePom } from '../src/collectors/gradle';

const tree = fs.readFileSync(path.join(__dirname, 'fixtures', 'gradle-dependencies.txt'), 'utf8');

describe('parseDependencyTree', () => {
    const { coordinates, projects } = parseDependencyTree(tree);
    const find = (id: string) => coordinates.find((c) => `${c.group}:${c.artifact}` === id);

    it('uses the resolved version', () => {
        expect(find('org.jetbrains.kotlin:kotlin-stdlib')?.version).toBe('2.1.21');
        expect(find('org.jetbrains:annotations')?.version).toBe('23.0.0');
        expect(find('com.facebook.fresco:imagepipeline')?.version).toBe('3.6.0');
    });

    it('follows module substitutions', () => {
        expect(find('com.facebook.react:react-native')).toBeUndefined();
        expect(find('com.facebook.react:react-android')?.version).toBe('0.81.5');
    });

    it('skips constraints and failed resolutions', () => {
        expect(find('org.jetbrains.kotlin:kotlin-stdlib-common')).toBeUndefined();
        expect(find('org.jetbrains.kotlin:kotlin-stdlib-jdk8')).toBeUndefined();
        expect(find('com.example:broken')).toBeUndefined();
    });

    it('marks what the app and its modules declare as direct', () => {
        expect(find('org.jetbrains.kotlin:kotlin-stdlib')?.direct).toBe(true);
        expect(find('com.facebook.fresco:fresco')?.direct).toBe(true);
        expect(find('com.facebook.react:react-android')?.direct).toBe(true);
        expect(find('androidx.core:core-ktx')?.direct).toBe(true);
        expect(find('org.jetbrains:annotations')?.direct).toBe(false);
        expect(find('androidx.appcompat:appcompat')?.direct).toBe(false);
    });

    it('records which module declares each dependency', () => {
        expect(find('com.facebook.react:react-android')?.via).toEqual(['react-native-async-storage_async-storage']);
        expect(find('androidx.core:core-ktx')?.via).toEqual(['expo-modules-core']);
        // Declared by the app itself, or only pulled in transitively.
        expect(find('org.jetbrains.kotlin:kotlin-stdlib')?.via).toEqual([]);
        expect(find('com.facebook.fresco:fresco')?.via).toEqual([]);
        expect(find('androidx.appcompat:appcompat')?.via).toEqual([]);
    });

    it('records the shortest path from the declaring module', () => {
        expect(find('androidx.appcompat:appcompat')?.path).toEqual({
            module: 'react-native-async-storage_async-storage',
            artifacts: ['com.facebook.react:react-android', 'androidx.appcompat:appcompat'],
        });
        // Also under appcompat, but the app's kotlin-stdlib path is shorter.
        expect(find('org.jetbrains:annotations')?.path).toEqual({
            module: undefined,
            artifacts: ['org.jetbrains.kotlin:kotlin-stdlib', 'org.jetbrains:annotations'],
        });
        expect(find('com.facebook.fresco:imagepipeline')?.path.artifacts).toEqual([
            'com.facebook.fresco:fresco',
            'com.facebook.fresco:imagepipeline',
        ]);
    });

    it('lists project modules', () => {
        expect(projects).toEqual([
            ':react-native-async-storage_async-storage',
            ':expo',
            ':expo-modules-core',
        ]);
    });

    it('lists each coordinate once', () => {
        const ids = coordinates.map((c) => `${c.group}:${c.artifact}:${c.version}`);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe('parsePom', () => {
    it('reads licenses, description and url', () => {
        const pom = parsePom(`<project>
            <parent><groupId>p</groupId><artifactId>parent</artifactId><version>1</version><url>https://parent</url></parent>
            <name>Thing</name>
            <description>Does things.</description>
            <url>https://github.com/acme/thing</url>
            <licenses><license><name>The Apache Software License, Version 2.0</name><url>x</url></license></licenses>
            <developers><developer><url>https://dev</url></developer></developers>
        </project>`);
        expect(pom.licenses).toEqual(['Apache-2.0']);
        expect(pom.description).toBe('Does things.');
        expect(pom.url).toBe('https://github.com/acme/thing');
        expect(pom.parent).toEqual({ group: 'p', artifact: 'parent', version: '1' });
    });

    it('ignores templated urls and falls back to scm', () => {
        const pom = parsePom(`<project><url>\${project.url}</url><scm><url>https://github.com/a/b</url></scm></project>`);
        expect(pom.url).toBe('https://github.com/a/b');
        expect(pom.licenses).toEqual([]);
    });
});

describe('npmMavenRepos', () => {
    it('finds artifacts that ship inside npm packages', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'findl-test-'));
        fs.mkdirSync(path.join(root, 'node_modules', 'expo-asset', 'local-maven-repo', 'expo', 'modules', 'asset', 'expo.modules.asset', '12.0.12'), { recursive: true });
        fs.mkdirSync(path.join(root, 'node_modules', 'react-native-screens', 'android'), { recursive: true });
        fs.writeFileSync(path.join(root, 'node_modules', 'react-native-screens', 'android', 'build.gradle'), '');

        const lookup = npmMavenRepos([root]);
        expect(lookup({ group: 'expo.modules.asset', artifact: 'expo.modules.asset', version: '12.0.12' })).toBe('expo-asset');
        expect(lookup({ group: 'androidx.core', artifact: 'core', version: '1.0.0' })).toBeUndefined();
        fs.rmSync(root, { recursive: true });
    });
});

describe('findGradleApps', () => {
    it('finds Android apps in monorepo workspaces', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'findl-gradle-apps-'));
        const touch = (...parts: string[]) => {
            fs.mkdirSync(path.join(root, ...parts.slice(0, -1)), { recursive: true });
            fs.writeFileSync(path.join(root, ...parts), '');
        };
        touch('android', 'gradlew');
        touch('android', 'app', 'build.gradle');
        touch('apps', 'scorer', 'android', 'gradlew');
        touch('apps', 'scorer', 'android', 'app', 'build.gradle.kts');
        // A library module's wrapper has no app/ module.
        touch('modules', 'socket-server', 'android', 'gradlew');
        touch('modules', 'socket-server', 'android', 'build.gradle');

        expect(findGradleApps(root).sort()).toEqual(
            [path.join(root, 'android'), path.join(root, 'apps', 'scorer', 'android')].sort(),
        );
        fs.rmSync(root, { recursive: true });
    });
});

describe('npmNameForModule', () => {
    it('maps scoped Gradle module names back to npm names', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'findl-module-names-'));
        const pkgDir = path.join(root, 'node_modules', '@sentry', 'react-native');
        fs.mkdirSync(pkgDir, { recursive: true });
        fs.writeFileSync(path.join(pkgDir, 'package.json'), '{}');

        expect(npmNameForModule('sentry_react-native', [root])).toBe('@sentry/react-native');
        expect(npmNameForModule('expo-updates', [root])).toBe('expo-updates');
        // Not installed under a scope: keep the Gradle name.
        expect(npmNameForModule('some_module', [root])).toBe('some_module');
        fs.rmSync(root, { recursive: true });
    });
});
