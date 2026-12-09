/// <reference types="vitest" />
import { builtinModules } from 'module';
import { resolve } from 'path';
import { defineConfig } from 'vite';
import pkg from './package.json';

export default defineConfig({
    test: {
        globals: true,
        environment: 'node',
        include: ['tests/**/*.test.ts'],
    },
    build: {
        lib: {
            entry: {
                index: resolve(__dirname, 'index.ts'),
                // npm postinstall: downloads syft and grant into vendor/.
                install: resolve(__dirname, 'src/install.ts'),
            },
            name: 'findl',
            fileName: (_format, name) => `${name}.js`,
            formats: ['cjs'],
        },
        rollupOptions: {
            // Stable names: lib/ is committed.
            output: { chunkFileNames: '[name].js' },
            // Node built-ins and runtime dependencies stay as require() calls.
            external: (id) =>
                id.startsWith('node:') ||
                builtinModules.includes(id) ||
                Object.keys(pkg.dependencies).some(
                    (dep) => id === dep || id.startsWith(`${dep}/`),
                ),
        },
        outDir: 'lib',
        target: 'node18',
        minify: true,
    },
});
