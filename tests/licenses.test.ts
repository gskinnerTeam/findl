import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import {
    classifyLicenseText,
    isSpdxId,
    normalizeLicense,
    readLicenseFile,
} from '../src/licenses';

describe('normalizeLicense', () => {
    it.each([
        ['MIT', 'MIT'],
        ['mit', 'MIT'],
        ['bsd-3-clause', 'BSD-3-Clause'],
        ['GPL-3.0', 'GPL-3.0-only'],
        ['The Apache Software License, Version 2.0', 'Apache-2.0'],
        ['Apache License, Version 2.0', 'Apache-2.0'],
        ['Apache 2.0', 'Apache-2.0'],
        ['The MIT License (MIT)', 'MIT'],
        ['New BSD License', 'BSD-3-Clause'],
        ['BSD 2-Clause License', 'BSD-2-Clause'],
        ['GNU Lesser General Public License, version 2.1', 'LGPL-2.1-only'],
        ['Eclipse Public License - v 2.0', 'EPL-2.0'],
        ['http://www.apache.org/licenses/LICENSE-2.0.txt', 'Apache-2.0'],
        ['(MIT)', 'MIT'],
    ])('%s → %s', (input, expected) => {
        expect(normalizeLicense(input)).toBe(expected);
    });

    it('normalises each operand of an SPDX expression', () => {
        expect(normalizeLicense('(mit OR Apache 2.0)')).toBe('(MIT OR Apache-2.0)');
        expect(normalizeLicense('MIT AND zlib')).toBe('MIT AND Zlib');
    });

    it('keeps names it does not recognise', () => {
        expect(normalizeLicense('Android Software Development Kit License')).toBe(
            'Android Software Development Kit License',
        );
        expect(normalizeLicense('BSD')).toBe('BSD');
    });

    it('handles empty values', () => {
        expect(normalizeLicense(undefined)).toBe('');
        expect(normalizeLicense('  ')).toBe('');
    });
});

describe('isSpdxId', () => {
    it('only accepts canonical ids', () => {
        expect(isSpdxId('MIT')).toBe(true);
        expect(isSpdxId('mit')).toBe(false);
        expect(isSpdxId('Apache License')).toBe(false);
    });
});

const MIT = `MIT License

Copyright (c) 2024 Someone

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal`;

const BSD3 = `Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
3. Neither the name of the copyright holder nor the names of its contributors`;

const BSD2 = `Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:
1. Redistributions of source code must retain the above copyright notice.`;

const ISC = `Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.`;

describe('classifyLicenseText', () => {
    it.each([
        ['MIT', MIT],
        ['BSD-3-Clause', BSD3],
        ['BSD-2-Clause', BSD2],
        ['ISC', ISC],
        ['Apache-2.0', 'Apache License\n  Version 2.0, January 2004'.replace('\n  ', ', ')],
        ['Apache-2.0', 'Licensed under the Apache License, Version 2.0 (the "License")'],
        ['MPL-2.0', 'Mozilla Public License Version 2.0'],
        ['GPL-3.0-only', 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007'],
        ['LGPL-2.1-only', 'GNU LESSER GENERAL PUBLIC LICENSE\nVersion 2.1, February 1999'],
        ['Unlicense', 'This is free and unencumbered software released into the public domain.'],
    ])('detects %s', (expected, text) => {
        expect(classifyLicenseText(text)).toBe(expected);
    });

    it('returns undefined for unknown text', () => {
        expect(classifyLicenseText('All rights reserved.')).toBeUndefined();
    });
});

describe('readLicenseFile', () => {
    it('finds and classifies LICENSE files', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'findl-test-'));
        fs.writeFileSync(path.join(dir, 'README.md'), 'hello');
        fs.writeFileSync(path.join(dir, 'LICENSE.md'), MIT);
        expect(readLicenseFile(dir)).toBe('MIT');
        fs.rmSync(dir, { recursive: true });
    });

    it('returns undefined for missing folders', () => {
        expect(readLicenseFile('/definitely/not/here')).toBeUndefined();
    });
});
