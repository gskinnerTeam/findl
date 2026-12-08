# Test Suite for findl

Unit tests use Vitest. They run offline against small fixtures created in a temp folder, and never call syft, grant or Gradle.

## Test Structure

- `licenses.test.ts` - License name normalisation and license text detection
- `gradle.test.ts` - Gradle dependency tree parsing (`fixtures/gradle-dependencies.txt`), POM parsing, npm-bundled Maven repos
- `collectors.test.ts` - npm, pub, CocoaPods and Swift Package Manager collectors
- `report.test.ts` - Markdown output, grant helpers, tool download helpers, utilities

## Running Tests

```bash
# Run all tests
yarn test

# Run tests once (no watch mode)
yarn test:run

# Run tests with UI
yarn test:ui

# Run a specific test file
yarn test:run tests/gradle.test.ts
```

## End-to-end checks

To check against real projects, build and point findl at them:

```bash
yarn build
node bin/findl.js --cwd ../some-react-native-app --deep --out /tmp/report.md
```
