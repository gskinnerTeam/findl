import { run } from './src/findl';

run().then((code) => {
    process.exitCode = code;
});
