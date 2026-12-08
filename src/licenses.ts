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

/**
 * Best-effort identification of common license texts. Returns undefined when
 * the text doesn't clearly match.
 */
export const classifyLicenseText = (text: string): string | undefined => {
    const t = text.replace(/\s+/g, ' ').toLowerCase();

    if (/apache license,? version 2\.0/.test(t)) {
        return 'Apache-2.0';
    }
    if (/mozilla public license,? (version |v\.? ?)?2\.0/.test(t)) {
        return 'MPL-2.0';
    }
    if (t.includes('gnu affero general public license')) {
        return 'AGPL-3.0-only';
    }
    if (t.includes('gnu lesser general public license')) {
        return t.includes('version 2.1') ? 'LGPL-2.1-only' : 'LGPL-3.0-only';
    }
    if (t.includes('gnu general public license')) {
        return t.includes('version 2,') || t.includes('version 2 ')
            ? 'GPL-2.0-only'
            : 'GPL-3.0-only';
    }
    if (t.includes('eclipse public license')) {
        return t.includes('2.0') ? 'EPL-2.0' : 'EPL-1.0';
    }
    if (t.includes('boost software license')) {
        return 'BSL-1.0';
    }
    if (
        t.includes(
            'this is free and unencumbered software released into the public domain',
        )
    ) {
        return 'Unlicense';
    }
    if (
        t.includes(
            'permission is hereby granted, free of charge, to any person obtaining a copy',
        )
    ) {
        return 'MIT';
    }
    if (
        /permission to use, copy, modify, and\/?or distribute this software for any purpose with or without fee is hereby granted/.test(
            t,
        )
    ) {
        return t.includes('provided that the above copyright notice')
            ? 'ISC'
            : '0BSD';
    }
    if (t.includes('redistribution and use in source and binary forms')) {
        if (t.includes('all advertising materials')) {
            return 'BSD-4-Clause';
        }
        return /neither the name|names of (its|the) contributors|name of the copyright holder/.test(
            t,
        )
            ? 'BSD-3-Clause'
            : 'BSD-2-Clause';
    }
    if (
        t.includes("provided 'as-is', without any express or implied warranty") &&
        t.includes('altered source versions must be plainly marked')
    ) {
        return 'Zlib';
    }
    if (t.includes('cc0 1.0 universal')) {
        return 'CC0-1.0';
    }
    return undefined;
};

const LICENSE_FILE = /^(licen[sc]e|copying)([-_.].*)?$/i;

/** Finds and classifies a LICENSE/COPYING file in `dir`. */
export const readLicenseFile = (dir: string): string | undefined => {
    let entries: string[];
    try {
        entries = fs.readdirSync(dir);
    } catch {
        return undefined;
    }
    const files = entries
        .filter((f) => LICENSE_FILE.test(f))
        .sort((a, b) => a.length - b.length);
    for (const file of files) {
        try {
            const text = fs
                .readFileSync(path.join(dir, file), 'utf8')
                .slice(0, 50_000);
            const license = classifyLicenseText(text);
            if (license) {
                return license;
            }
        } catch {
            // Unreadable or a directory; try the next one.
        }
    }
    return undefined;
};
