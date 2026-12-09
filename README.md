# findl

Create a report of the third-party packages (and their licenses) your app ships.

## Why?

Legal audits often ask for every open source license in use. For a mobile app that means more than `package.json`: native iOS and Android libraries come in through CocoaPods, Swift packages and Gradle, often pulled in by React Native or Flutter plugins.

findl uses [syft](https://github.com/anchore/syft) to catalog dependencies and [grant](https://github.com/anchore/grant) to categorise license risk, then fills the gaps those tools leave for mobile projects.

## Install

`npm i -g findl` or `yarn global add findl`

Requires Node 18.17+. Installing findl also installs pinned, checksum-verified builds of syft and grant: a `postinstall` script downloads them from their GitHub releases into findl's own `vendor/` folder, so they're removed when findl is.

If install scripts are skipped (`--ignore-scripts`, pnpm 10+, or npm's `allow-scripts` policy), findl downloads them on first run instead, into your cache folder (`~/Library/Caches/findl`, `~/.cache/findl` or `%LOCALAPPDATA%\findl\Cache`). To allow the script with npm's policy: `npm install -g findl --allow-scripts=findl`. Set `FINDL_SKIP_DOWNLOAD=1` to skip the install-time download.

## Running

In your project folder, after installing dependencies (`npm install`, `flutter pub get`, `pod install`):

`findl`

The report is written to `installed-packages.md`, with one entry per package: name, version, license, description and a link. Packages are grouped into a section per ecosystem, such as `### JavaScript: npm (101)`.

### What's covered

| Ecosystem                  | Source                                                    | Where licenses come from                                             |
| -------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------- |
| npm, yarn, pnpm            | lockfiles                                                 | the lockfile, then `node_modules`, then the npm registry, checked against LICENSE files (see below) |
| Dart / Flutter             | `pubspec.lock`                                            | the local pub cache, then pub.dev                                    |
| iOS: CocoaPods             | `Podfile.lock`                                            | podspecs (local, then the CocoaPods CDN), then `Pods/<name>/LICENSE` |
| iOS: Swift Package Manager | `Package.resolved`                                        | package checkouts (`.build`, Xcode DerivedData), then GitHub         |
| Android                    | `./gradlew :app:dependencies` (release runtime classpath) | Maven POMs (Gradle cache, Google Maven, Maven Central)               |

syft also reports anything else it recognises (Gradle lockfiles, `pom.xml`, Go, Python, Ruby…).

Native code that belongs to an npm or pub package isn't listed twice. Pods from `node_modules` or Flutter's `.symlinks`, Gradle project modules and Expo's bundled Maven artifacts are covered by the package that ships them. Local `:path` pods are treated as your own code.

### When the declared license and the LICENSE file disagree

The `license` field in `package.json` is typed in by hand, and sometimes it's wrong: a package declares ISC but ships the Apache-2.0 text. The LICENSE file that ships in the package is what you actually receive, so findl compares the two:

- With `node_modules` installed, findl reads the LICENSE/COPYING files of the exact version you have.
- Without it, findl reads the LICENSE files in the package's GitHub repo at the commit the version was published from (the registry's `gitHead`), only when `GITHUB_TOKEN` is set. Packages published without a `gitHead`, or whose repo doesn't have that commit, aren't checked this way.

A package with no `license` field (or `SEE LICENSE IN …`) gets the license from its file. When both exist and name different licenses, findl doesn't pick one: the package is listed under "⚠️ Licenses that disagree", e.g. `ISC in package.json ≠ Apache-2.0 in LICENSE file`, and both licenses count for risk and `--check` until you record the right one in [`.findllicenses`](#setting-licenses-yourself).

Differences that mean the same thing don't count: `GPL-3.0-only` and `GPL-3.0-or-later`, a bare `BSD` and `BSD-3-Clause`, or a dual-license file where the declared license is one of the options.

### Run with a GITHUB_TOKEN

Swift packages and git-hosted Dart packages fall back to the GitHub API, which allows 60 requests an hour without a token. npm packages are only checked against GitHub with a token:

`GITHUB_TOKEN=your_token_from_here_https://github.com/settings/tokens findl`

## Options

`--deep`
By default the report only lists the packages you declare yourself. If your audit requires everything in use, including transitive dependencies, use `--deep`. Either way, findl checks the licenses of the whole dependency tree: see [Transitive dependencies](#transitive-dependencies).

`--dev`
Include development dependencies (excluded by default).

`--no-gradle`
Skip running Gradle. Resolving Android dependencies needs a working Android build setup (JDK + Android SDK) and can take a few minutes on a cold cache.

`--offline`
Only use local files: no registry, CDN or GitHub lookups.

`--check`
Exit with code 1 if any package, transitive dependencies included, breaks your license policy (findl errors exit with 2). Uses `.grant.yaml` in the project if there is one (see [grant's config](https://github.com/anchore/grant#configuration)); otherwise uses a default policy that allows common permissive licenses and requires every package to have one.

`--out`
Report path, relative to `--cwd`. Default is `installed-packages.md`.

`--summary <file>`
Also write a short markdown summary of what needs attention (copyleft, licenses to review, missing licenses, policy failures). It's sized to work as a pull request description.

`--json <file>`
Also write every listed package with its license and risk, plus the summary counts, as JSON. Transitive packages with an issue are included too, with `direct: false` and their dependency `path`.

`--cwd`
Default is `process.cwd()`.

`--verbose`
Log every lookup.

## Ignoring packages

List packages to leave out in a `.findlignore` file (gitignore syntax). Patterns match the package name, or `<ecosystem>/<name>`:

```gitignore
# a package
lodash
# a scope
@my-company/*
# everything from one ecosystem
gem/
maven/com.my-company.*
```

Ecosystems are `npm`, `pub`, `cocoapods`, `swift`, `maven`, and syft's type names for anything else.

## Setting licenses yourself

Some packages have no license findl can detect: a git dependency without a LICENSE file, or a commercial package. If you know the license, record it in a `.findllicenses` file, one `<package> = <license>` per line. Packages use the same patterns as `.findlignore`:

```properties
# Commercial: covered by our Community License
somePurchasedPackage_* = Paid-Community-License
# Correct a vague declaration
npm/readline = BSD-3-Clause
```

- A matching line always wins, so you can also correct a license findl got wrong. The first matching line is used.
- Licenses are normalised like any other (`mit` → `MIT`, `Apache 2.0` → `Apache-2.0`). Anything that isn't an SPDX id is listed under licenses to review by hand. With `--check` it also fails unless your `.grant.yaml` allows it (e.g. `allow: [LicenseRef-Syncfusion-*]`).
- findl warns about malformed lines and about lines that no longer match any package.

## Approving licenses

Some licenses that aren't standard open-source ones are fine to ship, such as Google's "Android Software Development Kit License". Once you've reviewed one, add it to the `allow` list in a `.grant.yaml` at the project root, with a comment recording who approved it and why:

```yaml
allow:
  - 0BSD
  - Apache-2.0
  - BSD-2-Clause
  - BSD-3-Clause
  - ISC
  - MIT
  # Google's Android SDK terms. Reviewed by legal, Dec 2026: fine for our apps.
  - Android Software Development Kit License
require-license: true
```

- Packages whose licenses the file allows stop being flagged, and the summary counts them as "✅ Approved in .grant.yaml". They stay in the report. This works with or without `--check`, and also covers copyleft licenses you've signed off.
- A `.grant.yaml` replaces findl's default policy, so list the permissive licenses you accept too. With `--check`, anything not allowed fails.
- License names must match the report exactly (globs work: `LicenseRef-Syncfusion-*`). To give a package a different license name first, use `.findllicenses`.

## Console summary

After writing the report, findl groups packages by grant's risk category:

- ✅ permissive
- ⚠️ weak copyleft (MPL, LGPL, EPL…)
- ‼️ strong copyleft (GPL, AGPL…)
- ❓ licenses to review by hand (non-standard, proprietary or commercial, e.g. Google's Android SDK / ML Kit terms)
- ⚠️ licenses that disagree (the declared license and the LICENSE file name different ones)
- packages with no license found

## Transitive dependencies

An MIT package can still pull in copyleft code, and that code ships in your app all the same. So findl reads the licenses of every package in the dependency tree, and the risk summary and `--check` cover all of them. The report itself (`installed-packages.md`) stays a list of what you declare unless you pass `--deep`.

A transitive package only shows up in the console summary, `--summary` and `--json` when it has an issue, with the path that pulls it in:

```
‼️  No license found: 4 packages.
	valid-url 1.0.9 (yarn.lock)
		https://github.com/ogt/valid-url
		↳ expo → @expo/cli → json-schema-deref-sync → valid-url
```

Paths come from the lockfiles and builds that record the graph: npm/Yarn/pnpm lockfiles (through syft), `Podfile.lock`, Dart's package graph and Gradle's dependency tree. `Package.resolved` has no graph, so a transitive Swift package's path shows as unknown.

When a lockfile has a graph, packages that no direct dependency leads to are only used by dev dependencies. findl leaves them out (syft can't always tell dev entries apart, e.g. in Yarn Berry lockfiles); `--dev` brings them back.

## CI / GitHub Actions

findl writes the report, summary and JSON before it exits, so a failed `--check` still leaves everything in place. Exit codes:

| Code | Meaning |
| --- | --- |
| 0 | Done (and with `--check`, every package passes the policy) |
| 1 | `--check`: some packages break the license policy |
| 2 | findl failed (couldn't scan, bad arguments…) |

Inside GitHub Actions findl also:

- adds the summary to the job summary (`$GITHUB_STEP_SUMMARY`)
- sets step outputs: `packages`, `issues` (packages that aren't permissive), `policy` (`pass`, `fail` or `skipped`), and `report`, `summary`, `json` paths

A workflow that always opens a PR, with the license issues in its description:

```yaml
      - run: npm i -g findl
      - name: Run findl
        id: findl
        # Carry on when the policy fails (1); stop if findl itself broke (2).
        run: findl --check --summary "$RUNNER_TEMP/findl-summary.md" || [ $? -eq 1 ]
      - name: Commit changes
        run: |
          git add ./installed-packages.md
          git commit -m "Update installed-packages.md."
          git push -u origin ${{ steps.setup.outputs.branch }}
      - name: Create PR
        run: |
          gh pr create -B main \
            --title "${{ steps.findl.outputs.policy == 'fail' && 'License review needed: ' || '' }}Latest installed-packages.md" \
            --body-file "$RUNNER_TEMP/findl-summary.md"
```

Notes for runners:

- Android: GitHub's Ubuntu runners include a JDK and the Android SDK, and Gradle needs `node_modules` installed first. Resolution can take a few minutes; [`gradle/actions/setup-gradle`](https://github.com/gradle/actions) caches it. Use `--no-gradle` to skip Android.
- iOS: findl reads `Podfile.lock` and `Package.resolved`, so it doesn't need a macOS runner.
- Set `GITHUB_TOKEN` for Swift and git-hosted Dart package lookups.

## Environment variables

| Variable                              | Purpose                                                                    |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `GITHUB_TOKEN`                        | Higher GitHub API rate limit                                               |
| `FINDL_SYFT_PATH`, `FINDL_GRANT_PATH` | Use a specific syft/grant binary instead of the pinned download            |
| `FINDL_CACHE_DIR`                     | Where binaries downloaded on first run are kept                            |
| `FINDL_SKIP_DOWNLOAD`                 | Don't download syft/grant during `npm install`                             |
| `ANDROID_HOME`                        | Android SDK for Gradle (findl looks in the default SDK locations if unset) |

If a download fails (e.g. no network), findl falls back to `syft`/`grant` on your `PATH`.

## Known gaps

- Prebuilt native dependencies bundled inside another package aren't broken out. For example, React Native's `ReactNativeDependencies` pod (folly, boost, glog…) is covered by `react-native`'s MIT license.
- Android resolution assumes an `app` module and the `releaseRuntimeClasspath` configuration.
- Swift packages are matched to checkouts by repository name; without a checkout, only GitHub-hosted packages are looked up.

## Building

`yarn build`

## Dev'ing

`yarn dev`

`yarn test`

### Upgrading syft or grant

Update the version and checksums in `src/tools.ts` from the release's `<tool>_<version>_checksums.txt`, then run the tests and a few real projects.
