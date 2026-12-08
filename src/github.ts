import { classifyLicenseText, normalizeLicense } from './licenses';
import { fetchJSON } from './util';

type GitHubLicense = { license?: { spdx_id?: string }; content?: string };

export const githubRepo = (url: string | undefined) =>
    url?.match(/github\.com\/([^/]+\/[^/#?]+)/)?.[1]?.replace(/\.git$/, '');

/** A GitHub repository's license via the REST API (uses GITHUB_TOKEN when set). */
export const githubLicense = async (url: string | undefined) => {
    const repo = githubRepo(url);
    if (!repo) {
        return undefined;
    }
    const token = process.env.GITHUB_TOKEN;
    const result = await fetchJSON<GitHubLicense>(`https://api.github.com/repos/${repo}/license`, {
        accept: 'application/vnd.github+json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
    });
    const spdx = result?.license?.spdx_id;
    if (spdx && spdx !== 'NOASSERTION') {
        return normalizeLicense(spdx);
    }
    return result?.content
        ? classifyLicenseText(Buffer.from(result.content, 'base64').toString())
        : undefined;
};
