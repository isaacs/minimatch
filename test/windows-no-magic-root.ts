import { Minimatch, minimatch } from '../src/index.js'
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
