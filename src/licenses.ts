import * as fs from 'fs';
import * as path from 'path';

// SPDX ids we expect to see in app dependencies. Used to canonicalise casing
// (e.g. pub.dev reports "bsd-3-clause").
const SPDX_IDS = [
    '0BSD',
    'AFL-3.0',
    'AGPL-3.0-only',
    'AGPL-3.0-or-later',
    'Apache-1.0',
    'Apache-1.1',
    'Apache-2.0',
    'Artistic-2.0',
    'Beerware',
    'BlueOak-1.0.0',
    'BSD-1-Clause',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'BSD-3-Clause-Clear',
    'BSD-4-Clause',
    'BSL-1.0',
    'CC-BY-3.0',
    'CC-BY-4.0',
    'CC-BY-NC-4.0',
    'CC-BY-NC-SA-4.0',
    'CC-BY-SA-3.0',
    'CC-BY-SA-4.0',
    'CC0-1.0',
    'CDDL-1.0',
    'CDDL-1.1',
    'ECL-2.0',
    'EPL-1.0',
    'EPL-2.0',
    'EUPL-1.1',
    'EUPL-1.2',
    'GPL-2.0-only',
    'GPL-2.0-or-later',
    'GPL-3.0-only',
    'GPL-3.0-or-later',
    'ISC',
    'JSON',
    'LGPL-2.0-only',
    'LGPL-2.0-or-later',
    'LGPL-2.1-only',
    'LGPL-2.1-or-later',
    'LGPL-3.0-only',
    'LGPL-3.0-or-later',
    'MIT',
    'MIT-0',
    'MPL-1.1',
    'MPL-2.0',
    'MS-PL',
    'NCSA',
    'OFL-1.1',
    'OSL-3.0',
    'PostgreSQL',
    'Python-2.0',
    'Unicode-3.0',
    'Unicode-DFS-2016',
    'Unlicense',
    'UPL-1.0',
    'WTFPL',
    'X11',
    'Zlib',
];

const SPDX_LOOKUP = new Map(SPDX_IDS.map((id) => [id.toLowerCase(), id]));

// Deprecated SPDX ids that still show up in package manifests.
const DEPRECATED_IDS: Record<string, string> = {
    'gpl-2.0': 'GPL-2.0-only',
    'gpl-2.0+': 'GPL-2.0-or-later',
    'gpl-3.0': 'GPL-3.0-only',
    'gpl-3.0+': 'GPL-3.0-or-later',
    'lgpl-2.0': 'LGPL-2.0-only',
    'lgpl-2.1': 'LGPL-2.1-only',
    'lgpl-2.1+': 'LGPL-2.1-or-later',
    'lgpl-3.0': 'LGPL-3.0-only',
    'lgpl-3.0+': 'LGPL-3.0-or-later',
    'agpl-3.0': 'AGPL-3.0-only',
};

// Free-form names found in Maven POMs and podspecs, compacted with `compact()`.
const NAME_ALIASES: Record<string, string> = {
    apache: 'Apache-2.0',
    apache2: 'Apache-2.0',
    'apache2.0': 'Apache-2.0',
    asl2: 'Apache-2.0',
    'asl2.0': 'Apache-2.0',
    mit: 'MIT',
    mitx11: 'MIT',
    expat: 'MIT',
    isc: 'ISC',
    zlib: 'Zlib',
    unlicense: 'Unlicense',
    wtfpl: 'WTFPL',
    cc0: 'CC0-1.0',
    'cc01.0': 'CC0-1.0',
    bsd2clause: 'BSD-2-Clause',
    '2clausebsd': 'BSD-2-Clause',
    simplifiedbsd: 'BSD-2-Clause',
    freebsd: 'BSD-2-Clause',
    bsd3clause: 'BSD-3-Clause',
    '3clausebsd': 'BSD-3-Clause',
    newbsd: 'BSD-3-Clause',
    bsdnew: 'BSD-3-Clause',
    modifiedbsd: 'BSD-3-Clause',
    revisedbsd: 'BSD-3-Clause',
    'mozilla2.0': 'MPL-2.0',
    'mpl2.0': 'MPL-2.0',
    mpl2: 'MPL-2.0',
    'mozilla1.1': 'MPL-1.1',
    'eclipse1.0': 'EPL-1.0',
    'epl1.0': 'EPL-1.0',
    'eclipse2.0': 'EPL-2.0',
    'epl2.0': 'EPL-2.0',
    'boost1.0': 'BSL-1.0',
    boost: 'BSL-1.0',
    'gnugeneral2': 'GPL-2.0-only',
    'gnugeneral2.0': 'GPL-2.0-only',
    gplv2: 'GPL-2.0-only',
    'gnugeneral3': 'GPL-3.0-only',
    'gnugeneral3.0': 'GPL-3.0-only',
    gplv3: 'GPL-3.0-only',
    'gnulessergeneral2.1': 'LGPL-2.1-only',
    'lgplv2.1': 'LGPL-2.1-only',
    'gnulessergeneral3': 'LGPL-3.0-only',
    'gnulessergeneral3.0': 'LGPL-3.0-only',
    lgplv3: 'LGPL-3.0-only',
    'gnuafferogeneral3': 'AGPL-3.0-only',
    'gnuafferogeneral3.0': 'AGPL-3.0-only',
    agplv3: 'AGPL-3.0-only',
    'cddl1.0': 'CDDL-1.0',
    'cddl1.1': 'CDDL-1.1',
};

const URL_ALIASES: [RegExp, string][] = [
    [/apache\.org\/licenses\/license-2\.0/i, 'Apache-2.0'],
    [/opensource\.org\/licenses\/mit/i, 'MIT'],
    [/opensource\.org\/licenses\/bsd-3-clause/i, 'BSD-3-Clause'],
    [/opensource\.org\/licenses\/bsd-2-clause/i, 'BSD-2-Clause'],
    [/opensource\.org\/licenses\/isc/i, 'ISC'],
    [/mozilla\.org\/mpl\/2\.0/i, 'MPL-2.0'],
];

const compact = (value: string) =>
    value
        .toLowerCase()
        .replace(/\([^)]*\)/g, ' ')
        .replace(
            /\b(the|license|licence|licensed|version|software|public|v)\b/g,
            ' ',
        )
        .replace(/[^a-z0-9.+]/g, '')
        .replace(/\.$/, '');

const normalizeSingle = (raw: string): string => {
    const value = raw.trim();
    if (value === '') {
        return value;
    }
    const lower = value.toLowerCase();
    const known = SPDX_LOOKUP.get(lower) ?? DEPRECATED_IDS[lower];
    if (known) {
        return known;
    }
    if (/^https?:\/\//i.test(value)) {
        return URL_ALIASES.find(([re]) => re.test(value))?.[1] ?? value;
    }
    return NAME_ALIASES[compact(value)] ?? value;
};

/**
 * Turns a declared license (SPDX id, SPDX expression, free-form name or URL)
 * into an SPDX id/expression where we can. Unrecognised values are returned
 * unchanged so they surface in the report as-is.
 */
export const normalizeLicense = (raw: string | undefined | null): string => {
    const value = (raw ?? '').trim();
    if (!/\s(OR|AND|WITH)\s/.test(value)) {
        return normalizeSingle(value.replace(/^\((.*)\)$/, '$1'));
    }
    return value
        .split(/(\s+(?:OR|AND|WITH)\s+|[()])/)
        .map((part) =>
            /^(\s+(OR|AND|WITH)\s+|[()])$/.test(part) || part.trim() === ''
                ? part
                : normalizeSingle(part),
        )
        .join('');
};

export const isSpdxId = (value: string) =>
    SPDX_LOOKUP.get(value.toLowerCase()) === value;

// Each rule's id function gets the text from where its pattern matched, so a
// license is told apart from the ones that follow it in a combined file.
const TEXT_WINDOW = 1200;

const TEXT_RULES: [pattern: RegExp, id: (text: string) => string | undefined][] = [
    [/apache license,? version 2\.0/, () => 'Apache-2.0'],
    [/mozilla public license,? (version |v\.? ?)?2\.0/, () => 'MPL-2.0'],
    [/gnu affero general public license/, () => 'AGPL-3.0-only'],
    [/gnu lesser general public license/, (t) => (t.slice(0, 400).includes('version 2.1') ? 'LGPL-2.1-only' : 'LGPL-3.0-only')],
    [/gnu general public license/, (t) => (/version 2(?!\.\d|\d)/.test(t.slice(0, 400)) ? 'GPL-2.0-only' : 'GPL-3.0-only')],
    [/eclipse public license/, (t) => (t.slice(0, 400).includes('2.0') ? 'EPL-2.0' : 'EPL-1.0')],
    [/boost software license/, () => 'BSL-1.0'],
    [/python software foundation license/, () => 'Python-2.0'],
    [/sil open font license/, () => 'OFL-1.1'],
    [/this is free and unencumbered software released into the public domain/, () => 'Unlicense'],
    [
        /permission is hereby granted, free of charge, to any person obtaining a copy/,
        // MIT-0 ends the grant at "furnished to do so." instead of "…subject to the following conditions".
        (t) => (/furnished to do so\.(?! ?subject)/.test(t.slice(0, 600)) ? 'MIT-0' : 'MIT'),
    ],
    [
        /permission to use, copy, modify, and\/?or distribute this software for any purpose with or without fee is hereby granted/,
        (t) => (t.slice(0, 300).includes('provided that the above copyright notice') ? 'ISC' : '0BSD'),
    ],
    [
        /redistribution and use in source and binary forms/,
        (t) =>
            t.includes('all advertising materials')
                ? 'BSD-4-Clause'
                : // The third clause: no use of the authors' names to endorse or promote.
                  /endorse or promote|neither the name|names of (its|the) contributors|name of the copyright holder/.test(t)
                  ? 'BSD-3-Clause'
                  : 'BSD-2-Clause',
    ],
    [
        /provided 'as-is', without any express or implied warranty/,
        (t) => (t.includes('altered source versions must be plainly marked') ? 'Zlib' : undefined),
    ],
    [/cc0 1\.0 universal/, () => 'CC0-1.0'],
];

/**
 * Best-effort identification of common license texts. A file can hold several
 * (a dual license, or notices for bundled code): the one that comes first wins.
 * Returns undefined when the text doesn't clearly match.
 */
export const classifyLicenseText = (text: string): string | undefined => {
    const t = text
        // Markdown quotes and comment markers at the start of a line would split phrases.
        .replace(/^[ \t]*(?:[>#*;]|\/\/)+/gm, '')
        .replace(/\s+/g, ' ')
        .toLowerCase();
    let best: { index: number; id: string } | undefined;
    for (const [pattern, toId] of TEXT_RULES) {
        const match = pattern.exec(t);
        if (!match || (best && match.index >= best.index)) {
            continue;
        }
        const id = toId(t.slice(match.index, match.index + TEXT_WINDOW));
        if (id) {
            best = { index: match.index, id };
        }
    }
    return best?.id;
};

const LICENSE_FILE = /^(licen[sc]e|copying)([-_.].*)?$/i;

export const isLicenseFile = (name: string) => LICENSE_FILE.test(name);

/** Classifies every LICENSE/COPYING file in `dir` (shortest name first), e.g. LICENSE-MIT and LICENSE-APACHE. */
export const readLicenseFiles = (dir: string): string[] => {
    let entries: string[];
    try {
        entries = fs.readdirSync(dir);
    } catch {
        return [];
    }
    const found: string[] = [];
    for (const file of entries.filter(isLicenseFile).sort((a, b) => a.length - b.length)) {
        try {
            const license = classifyLicenseText(fs.readFileSync(path.join(dir, file), 'utf8').slice(0, 50_000));
            if (license && !found.includes(license)) {
                found.push(license);
            }
        } catch {
            // Unreadable or a directory; try the next one.
        }
    }
    return found;
};

/** Finds and classifies a LICENSE/COPYING file in `dir`. */
export const readLicenseFile = (dir: string): string | undefined => readLicenseFiles(dir)[0];

/** The ids in a license expression: "(MIT OR Apache-2.0)" → ['MIT', 'Apache-2.0']. */
export const licenseIds = (expression: string) =>
    expression
        .split(/\s+(?:OR|AND|WITH)\s+|[()]/)
        .map((id) => id.trim())
        .filter((id) => id !== '');

const licenseFamily = (id: string) => id.toLowerCase().replace(/(-only|-or-later|\+)$/, '');

/** GPL-3.0-only and GPL-3.0-or-later count as the same; so do a bare "BSD" and any BSD-n-Clause. */
const sameLicense = (a: string, b: string) => {
    const [x, y] = [licenseFamily(a), licenseFamily(b)];
    return x === y || (x === 'bsd' && y.startsWith('bsd-')) || (y === 'bsd' && x.startsWith('bsd-'));
};

/** Whether a license found in the package's files is one it declares. */
export const licensesAgree = (declared: string[], found: string[]) => {
    const ids = declared.flatMap(licenseIds);
    return found.some((f) => ids.some((d) => sameLicense(d, f)));
};

/** npm's way of saying "the license is in this file": `SEE LICENSE IN LICENSE.md`. */
export const pointsToFile = (license: string) => /^see licen[cs]e in\b/i.test(license);
