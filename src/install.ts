// npm postinstall: installs the pinned syft and grant binaries inside the package
// (vendor/), so they're added and removed along with findl. Never fails the
// install; if a download doesn't work, findl retries on first run.
import * as fs from 'fs';
import { installTool, isDevCheckout, ToolName, vendorPath } from './tools';

const main = async () => {
    if (process.env.FINDL_SKIP_DOWNLOAD) {
        console.log('findl: FINDL_SKIP_DOWNLOAD is set; syft and grant will be downloaded on first run.');
        return;
    }
    if (isDevCheckout()) {
        return; // `yarn install` in the findl repo itself.
    }
    for (const tool of ['syft', 'grant'] as ToolName[]) {
        if (process.env[`FINDL_${tool.toUpperCase()}_PATH`] || fs.existsSync(vendorPath(tool))) {
            continue;
        }
        try {
            await installTool(tool, vendorPath(tool));
        } catch (e) {
            console.warn(`findl: couldn't install ${tool} (${(e as Error).message}). findl will try again when it runs.`);
        }
    }
};

main().finally(() => {
    process.exitCode = 0;
});
