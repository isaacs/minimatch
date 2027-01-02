import { Minimatch, escape, minimatch } from '../src/index.js'
import { assert, describe, test } from 'ubqtest'

describe('no magic the root', () => {
  const patterns = [
    '//host/share/x/y/z',
    '//host/share/',
    '//host/share',
    '//?/d:/x/y/z',
    '//?/d:/',
    '//?/d:',
    'd:/x/y/z',
    'd:/',
    'd:',
  ]
  for (const p of patterns) {
    test(p, () => {
      assert.snapshot(
        new Minimatch(p, {
          platform: 'win32',
          nocase: true,
        }).set,
        'default to true',
      )
      assert.snapshot(
        new Minimatch(p, {
          windowsNoMagicRoot: false,
          platform: 'win32',
          nocase: true,
        }).set,
        'set explicitly false',
      )
    })
  }
})

describe('drive-relative patterns keep magic and nocase', () => {
  test('wildcards and nocase work on drive-relative globs', () => {
    assert.equal(
      minimatch('c:foo.js', 'c:*.js', { platform: 'win32', nocase: true }),
      true,
    )
    assert.equal(
      minimatch('C:FOO.JS', 'c:*.js', { platform: 'win32', nocase: true }),
      true,
    )
    assert.equal(
      minimatch('C:FOO/bar.js', 'c:foo/bar.js', {
        platform: 'win32',
        nocase: true,
      }),
      true,
    )
    assert.equal(
      minimatch('c:foo.txt', 'c:*.js', {
        platform: 'win32',
        nocase: true,
      }),
      false,
    )
  })
})

describe('a drive root stays a string with no magic', () => {
  const opt = { platform: 'win32', nocase: true } as const
  for (const p of ['c:', 'c:/foo']) {
    test(p, () => {
      const [row] = new Minimatch(p, opt).set
      assert.equal(typeof row?.[0], 'string')
      assert.equal(minimatch(p, p, opt), true)
      assert.equal(minimatch(p.toUpperCase(), p, opt), true)
      assert.equal(minimatch(p.replace('c:', 'd:'), p, opt), false)
    })
  }
})

describe('a UNC root with an escape or a large range', () => {
  const o = { platform: 'win32', nocase: true } as const
  const cases: [pattern: string, path: string, want: boolean][] = [
    [escape('//host/share (1)') + '/**', '//host/share (1)/x', true],
    [escape('//host/share (1)') + '/**', '//HOST/Share (1)/x', true],
    [escape('//host/share (1)') + '/**', '//host/share 1/x', false],
    [escape('//ho(st)/share') + '/**', '//HO(ST)/share/x', true],
    ['//host/a\\.b/**', '//host/A.B/x', true],
    ['//?/UNC/host/a\\(b\\)/**', '//host/A(B)/x', true],
    ['//host/sh[a]re/**', '//host/SHARE/x', true],
    ['//srv/vol{0..120}/**', '//srv/vol5/x', true],
    ['//srv/vol{0..120}/**', '//SRV/VOL120/x', true],
    ['//srv/vol{0..120}/**', '//srv/vol121/x', false],
    ['//srv{0..120}/vol/**', '//SRV7/vol/x', true],
  ]
  for (const [pattern, path, want] of cases) {
    test(`${pattern} ${path}`, () => {
      assert.equal(minimatch(path, pattern, o), want)
      assert.equal(
        minimatch(path, pattern, { ...o, windowsNoMagicRoot: false }),
        want,
      )
    })
  }

  test('the root portions without magic are still strings', () => {
    const m = new Minimatch('//host/share \\(1\\)/x', o)
    assert.deepEqual(m.set[0]!.slice(0, 4), ['', '', 'host', 'share (1)'])
  })
})

describe('incomplete // roots keep nocase and wildcard behavior', () => {
  const o = { platform: 'win32', nocase: true } as const
  const cases: [
    pattern: string,
    path: string,
    want: boolean,
    extra?: { preserveMultipleSlashes?: boolean; nocase?: boolean },
  ][] = [
    // incomplete UNC paths without a share are not UNC roots
    ['//host', '//HOST', true],
    ['//host/', '//HOST/', true],
    ['//?/UNC/host', '//?/UNC/HOST', true],
    ['//?/UNC/host/', '//?/UNC/HOST/', true],
    ['//?/UNC/host', '//?/unc/HOST', true],
    ['//?/UNC/host/**', '//?/unc/host/share/x', true],
    ['//?/UNC/**', '//?/unc/host/share/x', true],
    // lowercase //?/unc without host and share still matches itself
    ['//?/unc', '//?/unc', true, { nocase: false }],
    ['//?/unc', '//?/UNC', false, { nocase: false }],
    ['//?/unc/host', '//?/unc/host', true, { nocase: false }],
    ['//?/unc/**', '//?/unc/host/share/x', true, { nocase: false }],
    ['//?/unc/host/**', '//?/unc/host/share/x', true, { nocase: false }],
    // empty host with preserveMultipleSlashes is not a UNC root
    ['///a/b', '///A/b', true, { preserveMultipleSlashes: true }],
    ['///a', '///A', true, { preserveMultipleSlashes: true }],
  ]
  for (const [pattern, path, want, extra] of cases) {
    test(`${pattern} ${path}${extra ? ' ' + JSON.stringify(extra) : ''}`, () => {
      const opts = { ...o, ...extra }
      assert.equal(minimatch(path, pattern, opts), want)
      assert.equal(
        minimatch(path, pattern, { ...opts, windowsNoMagicRoot: false }),
        want,
      )
    })
  }
})

describe('a //?/ device root that is not a drive or UNC', () => {
  const o = { platform: 'win32', nocase: true } as const
  for (const dev of [
    'Volume{b75e2c83-0000-0000-0000-602f00000000}',
    'x',
  ]) {
    test(dev, () => {
      const m = new Minimatch(`//?/${dev}/Foo/*.txt`, o)
      assert.deepEqual(m.set[0]!.slice(0, 4), ['', '', '?', dev])
      assert.equal(m.match(`//?/${dev}/foo/a.TXT`), true)
      assert.equal(m.match(`//a/${dev}/foo/a.txt`), false)
    })
  }
})
