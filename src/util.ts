import { spawn } from 'child_process';
import colors from 'colors/safe';
import * as fs from 'fs';
import * as path from 'path';

// ---- Logging ----

let verbose = false;

export const setVerbose = (value: boolean) => {
    verbose = value;
};

export const log = {
    debug: (message: string) => {
        if (verbose) {
            console.log(colors.gray(` ${message}`));
        }
    },
    info: (message: string) => console.log(colors.blue(message)),
    warn: (message: string) => console.log(colors.yellow(message)),
    error: (message: string) => console.log(colors.bold(colors.red(message))),
};

// ---- Processes ----

export type ExecResult = { code: number; stdout: string; stderr: string };

export const exec = (
    command: string,
    args: string[],
    options: {
        cwd?: string;
        env?: NodeJS.ProcessEnv;
        timeoutMs?: number;
        inherit?: boolean;
    } = {},
) =>
    new Promise<ExecResult>((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: options.cwd,
            env: options.env ?? process.env,
            stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
            windowsHide: true,
        });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        child.stdout?.on('data', (d: Buffer) => stdout.push(d));
        child.stderr?.on('data', (d: Buffer) => stderr.push(d));
        const timer = options.timeoutMs
            ? setTimeout(() => child.kill(), options.timeoutMs)
            : undefined;
        child.on('error', (e) => {
            clearTimeout(timer);
            reject(e);
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            resolve({
                code: code ?? 1,
                stdout: Buffer.concat(stdout).toString(),
                stderr: Buffer.concat(stderr).toString(),
            });
        });
    });

// ---- Network ----

let offline = false;

export const setOffline = (value: boolean) => {
    offline = value;
};

export const isOffline = () => offline;

const request = async (url: string, headers: Record<string, string> = {}) => {
    if (offline) {
        return null;
    }
    try {
        const res = await fetch(url, {
            headers: { 'user-agent': 'findl', ...headers },
            signal: AbortSignal.timeout(20_000),
        });
        log.debug(`GET ${url} -> ${res.status}`);
        return res.ok ? res : null;
    } catch (e) {
        log.debug(`GET ${url} failed: ${(e as Error).message}`);
        return null;
    }
};

export const fetchJSON = async <T>(
    url: string,
    headers?: Record<string, string>,
): Promise<T | null> => {
    const res = await request(url, headers);
    return res ? ((await res.json().catch(() => null)) as T | null) : null;
};

export const fetchText = async (url: string): Promise<string | null> => {
    const res = await request(url);
    return res ? res.text().catch(() => null) : null;
};

/** Runs `fn` over `items` with at most `limit` in flight. */
export const mapLimit = async <T, R>(
    items: T[],
    limit: number,
    fn: (item: T) => Promise<R>,
): Promise<R[]> => {
    const results: R[] = new Array(items.length);
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await fn(items[i]);
        }
    };
    await Promise.all(
        Array.from({ length: Math.min(limit, items.length) }, worker),
    );
    return results;
};

// ---- Files ----

export const readJSON = <T>(file: string): T | null => {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
    } catch {
        return null;
    }
};

export const readText = (file: string): string | null => {
    try {
        return fs.readFileSync(file, 'utf8');
    } catch {
        return null;
    }
};

const SKIP_DIRS = new Set([
    'node_modules',
    'Pods',
    'build',
    '.build',
    '.git',
    '.gradle',
    '.dart_tool',
    'DerivedData',
]);

/** Walks `root` (skipping dependency/build folders) and returns matching file paths. */
export const findFiles = (
    root: string,
    match: (name: string) => boolean,
    maxDepth = 4,
): string[] => {
    const found: string[] = [];
    const walk = (dir: string, depth: number) => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (depth < maxDepth && !SKIP_DIRS.has(entry.name)) {
                    walk(full, depth + 1);
                }
            } else if (match(entry.name)) {
                found.push(full);
            }
        }
    };
    walk(root, 0);
    return found;
};

/** Normalises git/ssh repository references to a browsable https URL. */
export const cleanRepoUrl = (value: string | undefined | null) => {
    if (!value) {
        return undefined;
    }
    let url = value
        .trim()
        .replace(/^git\+/, '')
        .replace(/^git:\/\//, 'https://')
        .replace(/^ssh:\/\/git@/, 'https://')
        .replace(/^git@([^:]+):/, 'https://$1/')
        .replace(/^(github|gitlab|bitbucket):/, (_, host: string) =>
            host === 'bitbucket' ? 'https://bitbucket.org/' : `https://${host}.com/`,
        )
        .replace(/[#?].*$/, '')
        .replace(/\.git$/, '')
        .replace(/\/$/, '');
    // npm shorthand: "owner/repo"
    if (/^[\w.-]+\/[\w.-]+$/.test(url)) {
        url = `https://github.com/${url}`;
    }
    return /^https?:\/\//.test(url) ? url : undefined;
};

export const unique = <T>(items: T[]) => [...new Set(items)];
