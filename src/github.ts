import { classifyLicenseText, isLicenseFile, normalizeLicense } from './licenses';
import { fetchJSON, fetchText, unique } from './util';

type GitHubLicense = { license?: { spdx_id?: string }; content?: string };

export const githubRepo = (url: string | undefined) =>
    url?.match(/github\.com\/([^/]+\/[^/#?]+)/)?.[1]?.replace(/\.git$/, '');

const apiHeaders = () => {
    const token = process.env.GITHUB_TOKEN;
    return { accept: 'application/vnd.github+json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
};

/** A GitHub repository's license via the REST API (uses GITHUB_TOKEN when set). */
export const githubLicense = async (url: string | undefined) => {
    const repo = githubRepo(url);
    if (!repo) {
        return undefined;
    }
    const result = await fetchJSON<GitHubLicense>(`https://api.github.com/repos/${repo}/license`, apiHeaders());
    const spdx = result?.license?.spdx_id;
    if (spdx && spdx !== 'NOASSERTION') {
        return normalizeLicense(spdx);
    }
    return result?.content
        ? classifyLicenseText(Buffer.from(result.content, 'base64').toString())
        : undefined;
};

type GitHubEntry = { name: string; type: string; download_url: string | null };

/** Classifies the LICENSE/COPYING files in one folder of a repo at `ref`. */
const folderLicenses = async (repo: string, folder: string, ref: string) => {
    const entries = await fetchJSON<GitHubEntry[]>(
        `https://api.github.com/repos/${repo}/contents/${encodeURI(folder)}?ref=${encodeURIComponent(ref)}`,
        apiHeaders(),
    );
    const files = (Array.isArray(entries) ? entries : [])
        .filter((e) => e.type === 'file' && e.download_url && isLicenseFile(e.name))
        .sort((a, b) => a.name.length - b.name.length);
    const found: (string | undefined)[] = [];
    for (const file of files) {
        // Raw downloads don't count against the API rate limit.
        const text = await fetchText(file.download_url!);
        found.push(text ? classifyLicenseText(text.slice(0, 50_000)) : undefined);
    }
    return unique(found.filter((l): l is string => !!l));
};

/**
 * The licenses in a repo's LICENSE files at a commit or tag: the package's own
 * folder for a monorepo package, falling back to the repo root.
 */
export const githubLicenseFiles = async (url: string | undefined, ref: string, directory?: string) => {
    const repo = githubRepo(url);
    if (!repo) {
        return [];
    }
    const folder = (directory ?? '').replace(/^\.?\/+|\/+$/g, '');
    const found = folder ? await folderLicenses(repo, folder, ref) : [];
    return found.length > 0 ? found : folderLicenses(repo, '', ref);
};
