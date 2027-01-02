import { expand } from 'brace-expansion'
import { Matcher, type Form } from '@isaacs/nonrecursive-glob-match'
import {
  assertValidPattern,
  MAX_PATTERN_LENGTH,
} from './assert-valid-pattern.js'
import { escape } from './escape.js'
import { unescape } from './unescape.js'

const DEFAULT_BRACE_EXPAND_MAX = 100_000
const DEFAULT_GLOB_STAR_RECURSION_MAX = 200
// A limit option must be a finite number. Any other value, such as
// null, NaN or Infinity, is the same as undefined.
const limit = (v: unknown) =>
  Number.isFinite(v) ? (v as number) : undefined
// avoid the annoying deprecation flag lol
const AWE_KEY = ('allowWindow' + 'sEscape') as keyof MinimatchOptions

export type Platform =
  | 'aix'
  | 'android'
  | 'darwin'
  | 'freebsd'
  | 'haiku'
  | 'linux'
  | 'openbsd'
  | 'sunos'
  | 'win32'
  | 'cygwin'
  | 'netbsd'

export interface MinimatchOptions {
  /** do not expand `{x,y}` style braces */
  nobrace?: boolean
  /** do not treat patterns starting with `#` as a comment */
  nocomment?: boolean
  /** do not treat patterns starting with `!` as a negation */
  nonegate?: boolean
  /** treat `**` the same as `*` */
  noglobstar?: boolean
  /** do not expand extglobs like `+(a|b)` */
  noext?: boolean
  /** return the pattern if nothing matches */
  nonull?: boolean
  /** treat `\\` as a path separator, not an escape character */
  windowsPathsNoEscape?: boolean
  /**
   * inverse of {@link MinimatchOptions.windowsPathsNoEscape}
   * @deprecated
   */
  allowWindowsEscape?: boolean
  /**
   * Compare a partial path to a pattern. As long as the parts
   * of the path that are present are not contradicted by the
   * pattern, it will be treated as a match. This is useful in
   * applications where you're walking through a folder structure,
   * and don't yet have the full path, but want to ensure that you
   * do not walk down paths that can never be a match.
   */
  partial?: boolean
  /** allow matches that start with `.` even if the pattern does not */
  dot?: boolean
  /** ignore case */
  nocase?: boolean
  /** ignore case only in wildcard patterns */
  nocaseMagicOnly?: boolean
  /**
   * Normalize unicode in the pattern and in each portion of the
   * tested paths, with this form. `true` means `'NFC'`.
   */
  normalize?: boolean | Form
  /** consider braces to be "magic" for the purpose of `hasMagic` */
  magicalBraces?: boolean
  /**
   * If set, then patterns without slashes will be matched
   * against the basename of the path if it contains slashes.
   * For example, `a?b` would match the path `/xyz/123/acb`, but
   * not `/xyz/acb/123`.
   */
  matchBase?: boolean
  /** invert the results of negated matches */
  flipNegate?: boolean
  /** do not collapse multiple `/` into a single `/` */
  preserveMultipleSlashes?: boolean
  /**
   * A number indicating the level of optimization that should be done
   * to the pattern prior to parsing and using it for matches.
   * At level 2 or higher, throws RangeError if splitting `**` and `..`
   * would make more than `braceExpandMax` patterns, or add more than
   * 1,000,000 path portions.
   */
  optimizationLevel?: number
  /** operating system platform */
  platform?: Platform
  /**
   * When a pattern starts with a UNC path or drive letter, and in
   * `nocase:true` mode, do not convert the root portions of the
   * pattern into a case-insensitive regular expression, and instead
   * leave them as strings.
   *
   * This is the default when the platform is `win32` and
   * `nocase:true` is set.
   */
  windowsNoMagicRoot?: boolean
  /**
   * max number of `{...}` patterns to expand. Default 100_000.
   *
   * Expansions over this limit are dropped, with no error. Only the
   * first `braceExpandMax` expansions are matched, so a path that
   * only matches a dropped expansion does not match.
   *
   * A numeric range matched in one row, such as `file{0..99}`,
   * counts once toward this limit. Calling `braceExpand()` directly
   * counts each expanded string separately.
   *
   * At `optimizationLevel` 2 or higher, this also limits the
   * patterns made when `**` is followed by `..`. Over the limit at
   * that step, construction throws a RangeError.
   *
   * A value much higher than the default can use a lot of memory,
   * or exceed the limits of the JavaScript engine and throw.
   *
   * Must be a finite number. Any other value, such as `null`, `NaN`
   * or `Infinity`, is the same as `undefined`, and gives the default.
   */
  braceExpandMax?: number
  /**
   * Max number of non-adjacent `**` patterns to recursively walk down.
   *
   * The default of 200 is almost certainly high enough for most purposes,
   * and can handle absurdly excessive patterns.
   *
   * Must be a finite number. Any other value, such as `null`, `NaN`
   * or `Infinity`, is the same as `undefined`, and gives the default.
   */
  maxGlobstarRecursion?: number
}

export const minimatch = (
  p: string,
  pattern: string,
  options?: MinimatchOptions,
) => {
  assertValidPattern(pattern)

  // shortcut: comments match nothing.
  if (!options?.nocomment && pattern.charAt(0) === '#') {
    return false
  }

  return cachedMinimatch(pattern, options).match(p)
}

// The Minimatch objects that minimatch() used most recently, by options
// and then by pattern. When the cache is full, it becomes the old one,
// and the objects used from the old one are moved back to a new one.
// So it keeps 256 to 512 objects.
// The patterns can come from users, so the cache is also bounded by
// the total weight of the objects (see cacheWeight()), and an object
// that is too heavy is never kept. Otherwise a few unique patterns
// with large brace expansions would fill the heap.
let cache = new Map<number | string, Map<string, Minimatch>>()
let oldCache = new Map<number | string, Map<string, Minimatch>>()
let cacheSize = 0
let cacheTotalWeight = 0
const cacheMax = 256
const cacheMaxWeight = 1 << 15
const cacheMaxEntryWeight = 1 << 12

// About the memory that a cache entry keeps: the pattern as given,
// which is the key, and the expanded patterns or the rows of which set
// is made. Each row is about the size of the pattern it came from, but
// with optimizationLevel 2 there can be many more rows than patterns.
// The object's own pattern can be much shorter than the key, because
// it does not have the leading `!` characters.
const cacheWeight = (mm: Minimatch, pattern: string): number => {
  let s = 0
  for (const g of mm.globSet) {
    s += g.length + 1
    if (s > cacheMaxEntryWeight) return s
  }
  let r = 0
  for (const parts of mm.globParts) {
    for (const p of parts) r += p.length + 1
    if (r > cacheMaxEntryWeight) return r
  }
  return pattern.length + Math.max(s, r)
}

type BooleanOption =
  | 'nobrace'
  | 'nocomment'
  | 'nonegate'
  | 'noglobstar'
  | 'noext'
  | 'nonull'
  | 'windowsPathsNoEscape'
  | 'allowWindowsEscape'
  | 'partial'
  | 'dot'
  | 'nocase'
  | 'nocaseMagicOnly'
  | 'magicalBraces'
  | 'matchBase'
  | 'flipNegate'
  | 'preserveMultipleSlashes'
  | 'windowsNoMagicRoot'
type OtherOption =
  | 'normalize'
  | 'platform'
  | 'optimizationLevel'
  | 'braceExpandMax'
  | 'maxGlobstarRecursion'
// tsc fails here if a new option is in neither type. Add it to
// optionsKey() too.
const allOptionsKeyed: [
  Exclude<keyof MinimatchOptions, BooleanOption | OtherOption>,
] extends [never]
  ? true
  : never = true
void allOptionsKeyed

// 0, 1 or 2 for undefined, falsy or truthy.
const tri = (v: unknown) => (v === undefined ? 0 : v ? 2 : 1)

// The weight of each boolean option's base-3 digit in the key. The
// weights below 24 are for optimizationLevel (1), platform (3) and
// windowsPathsNoEscape (12). tsc fails here if a boolean option is
// not in the list.
const booleanWeights = new Map<string, number>(
  Object.keys({
    nobrace: 0,
    nocomment: 0,
    nonegate: 0,
    noglobstar: 0,
    noext: 0,
    nonull: 0,
    partial: 0,
    dot: 0,
    nocase: 0,
    nocaseMagicOnly: 0,
    magicalBraces: 0,
    matchBase: 0,
    flipNegate: 0,
    preserveMultipleSlashes: 0,
    windowsNoMagicRoot: 0,
  } satisfies Record<
    Exclude<BooleanOption, 'windowsPathsNoEscape' | 'allowWindowsEscape'>,
    0
  >).map((k, i) => [k, 24 * 3 ** i]),
)

// JSON.stringify() only reads own keys, so the key is made from the
// copy that Minimatch gets, which has the inherited keys as its own.
// It writes NaN and Infinity as null, so those get a string with a
// prefix. Each string gets a prefix too, so that it is not equal to
// one of those.
const jsonKey = (o: MinimatchOptions) =>
  JSON.stringify(copyOptions(o), (_, v: unknown) =>
    typeof v === 'string'
      ? 's' + v
      : typeof v === 'number' && !Number.isFinite(v)
        ? 'n' + v
        : v,
  )

// The cache key for a set of options. It is a number, unless an
// option is set to a value that the number can not show, such as
// normalize or an uncommon platform. Then it is a JSON string.
// The defaults give 0, the same key as no options.
// It only reads the keys that are set, so that the speed does not
// depend on the shape of the options object.
const optionsKey = (o: MinimatchOptions): number | string => {
  let n = 0
  let wpe = false
  // inherited keys too, because Minimatch reads them
  // oxlint-disable-next-line guard-for-in
  for (const k in o) {
    const v = (o as Record<string, unknown>)[k]
    switch (k) {
      // the same test as the Minimatch constructor
      case 'windowsPathsNoEscape':
        if (v) wpe = true
        break
      case AWE_KEY:
        if (v === false) wpe = true
        break

      case 'platform': {
        // the same test as the Minimatch constructor
        const p = v || defaultPlatform
        if (p === defaultPlatform) break
        if (p === 'darwin') n += 3
        else if (p === 'win32') n += 6
        else if (p === 'linux') n += 9
        else return jsonKey(o)
        break
      }

      case 'optimizationLevel':
        // The same tests as Minimatch: 1 when undefined, then >= 2,
        // >= 1, or else 0. The default level 1 adds 0.
        if (v === undefined) break
        n += (v as number) >= 2 ? 1 : (v as number) >= 1 ? 0 : 2
        break

      // the same test as Minimatch: only a finite number is a limit
      case 'braceExpandMax':
        if (
          (limit(v) ?? DEFAULT_BRACE_EXPAND_MAX) !==
          DEFAULT_BRACE_EXPAND_MAX
        ) {
          return jsonKey(o)
        }
        break
      case 'maxGlobstarRecursion':
        if (
          (limit(v) ?? DEFAULT_GLOB_STAR_RECURSION_MAX) !==
          DEFAULT_GLOB_STAR_RECURSION_MAX
        ) {
          return jsonKey(o)
        }
        break
      case 'normalize':
        if (v !== undefined) return jsonKey(o)
        break

      default:
        // unknown keys have no weight
        n += (booleanWeights.get(k) ?? 0) * tri(v)
    }
  }
  return wpe ? n + 12 : n
}

// A copy, so a later change to the options can not change it. It has
// the inherited keys as its own keys, and no prototype. So Minimatch
// reads from it only the values that optionsKey() read, and a
// `__proto__` key is a plain key.
const copyOptions = (o: MinimatchOptions) => {
  const copy = Object.create(null) as Record<string, unknown>
  // oxlint-disable-next-line guard-for-in
  for (const k in o) copy[k] = (o as Record<string, unknown>)[k]
  return copy as MinimatchOptions
}

// Used when there are no options, so that keys inherited from
// Object.prototype are read the same as Minimatch reads them.
const noOptions: MinimatchOptions = {}

const cachedMinimatch = (pattern: string, options?: MinimatchOptions) => {
  options ||= noOptions
  const key = optionsKey(options)
  let mm = cache.get(key)?.get(pattern)
  if (mm) return mm
  mm =
    oldCache.get(key)?.get(pattern) ??
    new Minimatch(pattern, copyOptions(options))
  const weight = cacheWeight(mm, pattern)
  // too big to keep, so it is compiled again each time
  if (weight > cacheMaxEntryWeight) return mm
  if (
    cacheSize >= cacheMax ||
    cacheTotalWeight + weight > cacheMaxWeight
  ) {
    oldCache = cache
    cache = new Map()
    cacheSize = 0
    cacheTotalWeight = 0
  }
  let byPattern = cache.get(key)
  if (!byPattern) cache.set(key, (byPattern = new Map()))
  byPattern.set(pattern, mm)
  cacheSize++
  cacheTotalWeight += weight
  return mm
}

const defaultPlatform: Platform = (
  typeof process === 'object' && process
    ? process.env?.__MINIMATCH_TESTING_PLATFORM__ || process.platform
    : // ubq: not measured: tests always run where process exists
      'posix'
) as Platform

export type Sep = '\\' | '/'

const path: { [k: string]: { sep: Sep } } = {
  win32: { sep: '\\' },
  posix: { sep: '/' },
}

export const sep =
  defaultPlatform === 'win32' ? path.win32.sep : path.posix.sep
minimatch.sep = sep

export const GLOBSTAR = Symbol('globstar **')
minimatch.GLOBSTAR = GLOBSTAR

export const filter = (pattern: string, options?: MinimatchOptions) => {
  let mm: Minimatch | undefined
  return (p: string) => (mm ??= cachedMinimatch(pattern, options)).match(p)
}
minimatch.filter = filter

// Merge two options objects, including inherited keys, the same way
// minimatch() and new Minimatch() read them. Object.assign() would
// drop inherited options, so defaults() lost them.
const ext = (a: MinimatchOptions, b: MinimatchOptions = {}) => {
  const copy: Record<string, unknown> = {}
  for (const o of [a, b]) {
    // oxlint-disable-next-line guard-for-in
    for (const k in o) {
      const v = (o as Record<string, unknown>)[k]
      if (k === '__proto__') {
        // the same as Object.assign() did before: an own __proto__
        // key becomes the prototype, and its options are inherited
        Object.assign(copy, { [k]: v })
      } else {
        copy[k] = v
      }
    }
  }
  return copy as MinimatchOptions
}

export const defaults = (def: MinimatchOptions): typeof minimatch => {
  // inherited keys count too, as they do everywhere else
  let empty = true
  if (def && typeof def === 'object') {
    // oxlint-disable-next-line guard-for-in
    for (const k in def) {
      void k
      empty = false
      break
    }
  }
  if (empty) {
    return minimatch
  }

  const orig = minimatch

  const m = (p: string, pattern: string, options: MinimatchOptions = {}) =>
    orig(p, pattern, ext(def, options))

  return Object.assign(m, {
    Minimatch: class Minimatch extends orig.Minimatch {
      constructor(pattern: string, options: MinimatchOptions = {}) {
        super(pattern, ext(def, options))
      }
      static defaults(options: MinimatchOptions) {
        return orig.defaults(ext(def, options)).Minimatch
      }
    },

    unescape: (
      s: string,
      options: Pick<
        MinimatchOptions,
        'windowsPathsNoEscape' | 'allowWindowsEscape' | 'magicalBraces'
      > = {},
    ) => orig.unescape(s, ext(def, options)),

    escape: (
      s: string,
      options: Pick<
        MinimatchOptions,
        'windowsPathsNoEscape' | 'allowWindowsEscape' | 'magicalBraces'
      > = {},
    ) => orig.escape(s, ext(def, options)),

    filter: (pattern: string, options: MinimatchOptions = {}) =>
      orig.filter(pattern, ext(def, options)),

    defaults: (options: MinimatchOptions) =>
      orig.defaults(ext(def, options)),

    braceExpand: (pattern: string, options: MinimatchOptions = {}) =>
      orig.braceExpand(pattern, ext(def, options)),

    match: (
      list: string[],
      pattern: string,
      options: MinimatchOptions = {},
    ) => orig.match(list, pattern, ext(def, options)),

    sep: orig.sep,
    GLOBSTAR: GLOBSTAR as typeof GLOBSTAR,
  })
}
minimatch.defaults = defaults

// Brace expansion:
// a{b,c}d -> abd acd
// a{b,}c -> abc ac
// a{0..3}d -> a0d a1d a2d a3d
// a{b,c{d,e}f}g -> abg acdfg acefg
// a{b,c}d{e,f}g -> abdeg acdeg abdeg abdfg
//
// Invalid sets are not expanded.
// a{2..}b -> a{2..}b
// a{b}c -> a{b}c
export const braceExpand = (
  pattern: string,
  options: MinimatchOptions = {},
) => {
  assertValidPattern(pattern)

  // Thanks to Yeting Li <https://github.com/yetingli> for
  // improving this regexp to avoid a ReDOS vulnerability.
  if (
    options.nobrace ||
    !pattern.includes('{') ||
    !/\{(?:(?!\{).)*\}/s.test(pattern)
  ) {
    // shortcut. no need to expand.
    return [pattern]
  }

  // brace-expansion turns each escaped backslash '\\' into a single '\',
  // which then escapes the next character instead, and can turn an
  // escaped magic character (for example '\\\*') into a live one.
  // In windowsPathsNoEscape mode, '\' is a path separator rather than an
  // escape character, so double every '\' to prevent brace-expansion from
  // treating '\{', '\}', '\,' or '\.' as escapes. Otherwise double every
  // pair, so an escaped backslash comes back out still escaped and the
  // parity of each run of backslashes is unchanged.
  // brace-expansion does not know about [...] classes. In
  // windowsPathsNoEscape mode, escape() writes a literal brace as '[{]'
  // or '[}]'. Escape the brace for brace-expansion, which removes that
  // backslash again, leaving '[{]' or '[}]'.
  const wpne = options.windowsPathsNoEscape || options[AWE_KEY] === false
  const p = wpne
    ? pattern.replace(/\\/g, '\\\\').replace(/\[([{}])\]/g, '[\\$1]')
    : pattern.replace(/\\\\/g, '\\\\\\\\')
  return expand(p, { max: limit(options.braceExpandMax) })
}
minimatch.braceExpand = braceExpand

// A numeric range with at least this many values is matched as one
// pattern portion, rather than expanded. For a glob walk, that is
// one directory read, in place of a stat for each value.
const RANGE_MIN = 100
// a {lo..hi} range that is not escaped, and not a ${...} variable
const rangeRe = /(?<![\\$])\{(-?\d+)\.\.(-?\d+)\}/g

// true if a range mark in this portion is inside a `!(...)`,
// `*(...)` or `+(...)` extglob. Those repeat or negate their
// contents, so one Matcher for the whole range does not match the
// same strings as the union of one pattern per value. For example,
// `*({1..100})` would match `510` as `5` then `10`, and `!({1..100})`
// would not match `5`, but every expanded pattern except `!(5)` does.
// `@(...)` and `?(...)` are fine: they pick one value at most.
const inRepeatOrNegExt = (portion: string, mark: string): boolean => {
  const stack: string[] = []
  for (let i = 0; i < portion.length; i++) {
    const c = portion.charAt(i)
    if (c === '\\') {
      i++
    } else if (c === mark) {
      if (stack.some(t => t !== '@' && t !== '?')) return true
    } else if (portion.charAt(i + 1) === '(' && '!?+*@'.includes(c)) {
      stack.push(c)
      i++
    } else if (c === ')') {
      stack.pop()
    }
  }
  return false
}

export const match = (
  list: string[],
  pattern: string,
  options: MinimatchOptions = {},
) => {
  const mm = new Minimatch(pattern, options)
  list = list.filter(f => mm.match(f))
  if (mm.options.nonull && !list.length) {
    list.push(pattern)
  }
  return list
}
minimatch.match = match

// Index of the `]` that closes the class that starts at `start`,
// or -1 if it is not closed. Posix classes such as `[:alpha:]` are
// not skipped, so this can find a `]` before the real end. That
// only makes a class look less like a literal.
const classEnd = (pattern: string, start: number) => {
  let i = start + 1
  if (pattern.charAt(i) === '!' || pattern.charAt(i) === '^') i++
  let sawStart = false
  for (; i < pattern.length; i++) {
    const c = pattern.charAt(i)
    if (c === ']' && sawStart) return i
    sawStart = true
    if (c === '\\') i++
  }
  return -1
}

// A run of chars that literal() does not have to look at one by one.
const plainRun = /[^\\*?[+@!]+/y

// If a path portion pattern has no magic, return the string it
// matches. Otherwise, return undefined. This can report magic for
// a pattern that is in fact literal (eg, `[]`), but never the
// reverse, so a string result is always safe to compare directly.
const literal = (pattern: string, noext: boolean): string | undefined => {
  // a pattern that is only an empty extglob, such as `?()`, is literal
  if (!noext && /^[?*+@]\(\)$/.test(pattern)) return pattern
  let lit = ''
  let classDot = false
  // If one [ is not closed, then no later [ is closed, because the
  // scan for its ] went to the end of the pattern.
  let unclosed = false
  // Set when a search for a ) fails, so no later extglob is closed.
  let noParen = false
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i)
    if (c === '\\') {
      // a trailing \ is a literal \
      lit += pattern.charAt(++i) || c
    } else if (c === '*' || c === '?') {
      return undefined
    } else if (c === '[') {
      const close = unclosed ? -1 : classEnd(pattern, i)
      if (close === -1) {
        // not closed, so the [ is a literal
        unclosed = true
        lit += c
        continue
      }
      // a class of one char, such as `[*]` or `[\b]`, is a literal
      let body = pattern.slice(i + 1, close)
      if (body.startsWith('\\')) body = body.slice(1)
      if ([...body].length !== 1 || '!^'.includes(pattern.charAt(i + 1))) {
        return undefined
      }
      if (body === '.') {
        // a class is never an explicit dot at the start of a portion
        if (!lit) return undefined
        classDot = true
      }
      lit += body
      i = close
    } else if (
      !noext &&
      !noParen &&
      '+@!'.includes(c) &&
      pattern.charAt(i + 1) === '('
    ) {
      if (pattern.includes(')', i + 2)) return undefined
      noParen = true
      lit += c
    } else {
      // add a run of chars that have no special meaning in one piece
      plainRun.lastIndex = i
      const run = plainRun.exec(pattern)?.[0] ?? c
      lit += run
      i += run.length - 1
    }
  }
  // a portion with a class never matches `.` or `..`
  return classDot && isDots(lit) ? undefined : lit
}

// The matching engine compiles and walks extglobs recursively, so a
// path portion with very many extglobs (nested, such as `*(*(*(a)))`,
// or in a row, such as `?(a)?(a)?(a)`) can exhaust the call stack.
// Portions with more than this many extglobs are rejected.
const MAX_EXTGLOBS = 256

// The number of extglob openers, such as `*(`, in a path portion
// pattern. Chars in a class are counted too, so this can be more than
// the number of extglobs, but never less.
const extglobCount = (pattern: string): number => {
  let n = 0
  for (let i = 0; i < pattern.length - 1; i++) {
    const c = pattern.charAt(i)
    if (c === '\\') {
      i++
    } else if ('+@!?*'.includes(c) && pattern.charAt(i + 1) === '(') {
      n++
      i++
    }
  }
  return n
}

const assertValidExtglobs = (pattern: string) => {
  if (extglobCount(pattern) > MAX_EXTGLOBS) {
    throw new TypeError('pattern has too many extglobs')
  }
}

// True if the portion pattern has the same meaning as an alternative
// inside `@(...)`. It must not have a `|` or `)` that is not in a
// closed extglob (those are literal at the top level), an extglob
// that is not closed (the `)` of the `@(...)` would close it), a
// trailing `\` (it would escape the next `|`), or a `[` that is not
// closed (a `]` in a later alternative could close it). A pattern
// that is only an empty extglob, such as `?()`, is literal on its
// own, but not in `@(...)`. Posix classes such as `[:alpha:]` can
// hide a `]` from classEnd, so patterns with them are not merged.
const extSafe = (pattern: string) => {
  if (/^[?*+@]\(\)$/.test(pattern) || pattern.includes('[:')) return false
  let depth = 0
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern.charAt(i)
    if (c === '\\') {
      if (++i === pattern.length) return false
    } else if (c === '[') {
      const close = classEnd(pattern, i)
      // A `]` in a later alternative could close this class.
      if (close === -1) return false
      i = close
    } else if ('+@!?*'.includes(c) && pattern.charAt(i + 1) === '(') {
      depth++
      i++
    } else if (c === ')') {
      if (!depth--) return false
    } else if (c === '|' && !depth) {
      return false
    }
  }
  return !depth
}

// The last path that Minimatch#match split, and its parts. A path is
// often tested against many patterns in a row (such as a list of
// ignore patterns), so this saves splitting it again. The parts are
// never changed, so they can be shared.
let lastSplit: SplitPath | undefined

/**
 * A path that Minimatch#match split, with the settings that the split
 * depends on. `resolved` is the parts after optimizationLevel 2 has
 * resolved `.` and `..` in them, which only depends on the same
 * settings, once a level 2 Minimatch has needed them.
 */
export type SplitPath = {
  f: string
  isWindows: boolean
  preserveMultipleSlashes: boolean
  normalize: Form | undefined
  parts: string[]
  resolved?: string[]
}

// The last path that Minimatch#match checked before splitting it. If
// the same path is checked again, it is being tested against many
// patterns, so it is split and the parts are kept for the others.
let lastChecked: string | undefined

export type ParseReturnFiltered = string | Matcher | typeof GLOBSTAR

/**
 * The rows that Minimatch#match can match without splitting the path:
 * `**` and one more portion (`tail`), a portion with `**` on each side
 * of it (`mid`), a portion and then `**` (`head`), or one portion that
 * matches the basename of the path, with matchBase (`base`).
 */
export type RowShape = 'tail' | 'mid' | 'head' | 'base'

const isDots = (p: string) => p === '.' || p === '..'

// true if a pattern portion that is not ** matches a path portion.
// An empty path portion only matches an empty pattern portion. As in
// Bash, a `.` or `..` path portion only matches a pattern portion that
// is the same string, and never one with magic. A path portion never
// has a `/`, so the Matcher does not need to check it.
const portionMatch = (p: string | Matcher, f: string) =>
  typeof p === 'string'
    ? f === p
    : f !== '' && p.testUnchecked(f) && !isDots(f)

// Where the last portion of a row matches in a path: the start of the
// last portion of the path, or of the one before a trailing `/`. -1 if
// it matches neither.
const endIndex = (
  p: string | Matcher,
  last: string,
  lastStart: number,
  prev: string | undefined,
  prevStart: number,
) =>
  portionMatch(p, last)
    ? lastStart
    : prev !== undefined && portionMatch(p, prev)
      ? prevStart
      : -1

// a `.` or `..` portion with one or both dots escaped
const escapedDots = /^(?:\\\.(?:\\?\.)?|\.\\\.)$/

// a Windows drive letter portion, like `c:`
const isDrive = (p: ParseReturn | undefined) =>
  typeof p === 'string' && /^[a-z]:$/i.test(p)

// true for the `UNC` portion of a long UNC root, //?/UNC/host/share
const isLongUNC = (p: ParseReturn | undefined) =>
  typeof p === 'string' && /^unc$/i.test(p)

// The index of the host in a row or split path that starts with a
// Windows UNC root: 2 for `//host/share`, and 4 for
// `//?/UNC/host/share`. Otherwise -1. `//?/c:` is not one.
const uncHost = (p: ParseReturn[]) => {
  if (p[0] !== '' || p[1] !== '') return -1
  const h = p[2] !== '?' ? 2 : isLongUNC(p[3]) ? 4 : -1
  const host = p[h]
  const share = p[h + 1]
  return h !== -1 &&
    host !== undefined &&
    host !== '' &&
    host !== GLOBSTAR &&
    share !== undefined &&
    share !== '' &&
    share !== GLOBSTAR
    ? h
    : -1
}

// true if ** can walk the path portion: not `.` or `..`, and not a
// dotfile unless `dot` is set
const walkable = (p: string, dot: boolean) =>
  !isDots(p) && (dot || !p.startsWith('.'))

// True if a portion of the path from `start` to `end` can not be
// walked by **: one that starts with `.`, or with `dot`, one that is
// `.` or `..`. `start` is the start of a portion, and `end` is the end
// of the path, or just after a separator.
const dotPortion = (
  f: string,
  start: number,
  end: number,
  dot: boolean,
  sep: PathSeps,
) => {
  for (let k = start; k < end;) {
    if (f.charCodeAt(k) === 46) {
      if (!dot) return true
      const n = f.charCodeAt(k + 1) === 46 ? k + 2 : k + 1
      if (n >= end || isSep(f.charCodeAt(n), sep)) return true
    }
    // the start of the next portion, after any run of separators
    const s = nextSep(f, k, sep)
    if (s === -1) return false
    k = s + 1
    while (k < end && isSep(f.charCodeAt(k), sep)) k++
  }
  return false
}

/**
 * The separators that a path has: only `/`, only `\` (a Windows path
 * with no `/`), or both. Scanning for the ones it has is faster.
 */
export type PathSeps = '/' | '\\' | 'both'

const isSep = (c: number, sep: PathSeps) =>
  sep === '/' ? c === 47 : sep === '\\' ? c === 92 : c === 47 || c === 92

// the index of the first separator at or after `from`, or -1
const nextSep = (f: string, from: number, sep: PathSeps) => {
  if (sep !== 'both') return f.indexOf(sep, from)
  const s = f.indexOf('/', from)
  const b = f.indexOf('\\', from)
  return s === -1 ? b : b === -1 ? s : Math.min(s, b)
}

// the index of the last separator at or before `from`, or -1
const lastSep = (f: string, from: number, sep: PathSeps) =>
  sep !== 'both'
    ? f.lastIndexOf(sep, from)
    : Math.max(f.lastIndexOf('/', from), f.lastIndexOf('\\', from))

/**
 * A pattern row split on its first and last `**`, from a start
 * index. Each body segment has the number of path portions that it
 * and the ones after it need, to find the last index where it can
 * start in a path.
 */
export type GlobstarParts = {
  head: ParseReturn[]
  body: ParseReturn[]
  tail: ParseReturn[]
  segments: [segment: ParseReturn[], need: number][]
}
export type ParseReturn = ParseReturnFiltered | false

// What parse() returns in place of a Matcher while make() builds and
// merges the rows. Most of the Matchers in rows that are merged would
// never be used, so they are only made for the rows that are left.
const PENDING = {} as Matcher

export class Minimatch {
  options: MinimatchOptions
  set: ParseReturnFiltered[][]
  pattern: string

  windowsPathsNoEscape: boolean
  nonegate: boolean
  negate: boolean
  comment: boolean
  empty: boolean
  preserveMultipleSlashes: boolean
  partial: boolean
  globSet: string[]
  globParts: string[][]
  nocase: boolean

  isWindows: boolean
  platform: Platform
  windowsNoMagicRoot: boolean
  maxGlobstarRecursion: number
  // the path can be checked against the last portion, and the string
  // portions, of each row before it is split. See #canMatch.
  #endCheck: boolean
  #literalCheck: boolean
  // level 2 resolves `.` and `..` portions in the path
  #level2: boolean
  // the unicode normalization form, if any
  #form: Form | undefined
  // the string portions of each row in the set
  #literals: string[][] = []
  // the rows that #canMatch can match without splitting the path
  #shapes: (RowShape | undefined)[] = []
  // the rows whose last portion can be checked against the path's
  #endRows: boolean[] = []
  // brace expansion can make the same portion in many rows, so they
  // share one Matcher, and the states that it caches. Most patterns
  // have at most one magic portion, so keep the first inline and
  // allocate the Map only when a second distinct magic portion is seen.
  #firstMatcherPattern?: string
  #firstMatcher?: Matcher
  #matchers?: Map<string, Matcher>
  // parse() returns PENDING in place of a Matcher
  #pending = false
  // the char that marks numeric ranges in globSet, if any
  #rangeMark?: string
  // the GlobstarParts of each pattern row, by start index and partial
  #globstarParts?: WeakMap<ParseReturn[], GlobstarParts[]>

  constructor(pattern: string, options: MinimatchOptions = {}) {
    assertValidPattern(pattern)

    options = options || {}
    this.options = options
    this.maxGlobstarRecursion =
      limit(options.maxGlobstarRecursion) ??
      DEFAULT_GLOB_STAR_RECURSION_MAX
    this.pattern = pattern
    this.platform = options.platform || defaultPlatform
    this.isWindows = this.platform === 'win32'
    this.windowsPathsNoEscape =
      !!options.windowsPathsNoEscape || options[AWE_KEY] === false
    if (this.windowsPathsNoEscape) {
      this.pattern = this.pattern.replace(/\\/g, '/')
    }
    this.preserveMultipleSlashes = !!options.preserveMultipleSlashes
    this.negate = false
    this.nonegate = !!options.nonegate
    this.comment = false
    this.empty = false
    this.partial = !!options.partial
    this.nocase = !!this.options.nocase
    this.windowsNoMagicRoot =
      options.windowsNoMagicRoot !== undefined
        ? options.windowsNoMagicRoot
        : !!(this.isWindows && this.nocase)

    this.globSet = []
    this.globParts = []
    this.set = []
    this.#endCheck = !this.preserveMultipleSlashes
    this.#level2 = (options.optimizationLevel ?? 1) >= 2
    const n = options.normalize
    this.#form = n === true ? 'NFC' : n || undefined

    // make the set of Matchers etc.
    this.make()

    // On Windows, the portions of a row up to its drive letter or UNC
    // share are skipped or compared without case, if the path has one
    // too. So the checks only use the portions after it.
    const drives = this.set.map(row => this.#rootIndex(row))
    this.#endRows = this.set.map(
      (row, r) => this.#endCheck && row.length - 1 > drives[r]!,
    )
    // with the end check, the last portion is already checked
    this.#literals = this.set.map((row, r) => {
      const end = this.#endRows[r] ? row.length - 1 : row.length
      const lits = row
        .slice(drives[r]! + 1, end)
        .filter((p): p is string => typeof p === 'string' && !!p)
      return [...new Set(lits)]
    })
    this.#literalCheck = this.#literals.some(l => l.length)
    this.#shapes = this.set.map((row, r) => {
      const [p0, p1, p2] = row
      if (this.#endRows[r] && row.length === 2) {
        if (p0 === GLOBSTAR && p1 !== GLOBSTAR) return 'tail'
      }
      // the basename of a path that is split on / is its last portion,
      // or the one before a trailing /, the same as the end check
      if (
        this.#endRows[r] &&
        options.matchBase &&
        row.length === 1 &&
        p0 !== GLOBSTAR &&
        p0 !== ''
      ) {
        return 'base'
      }
      // the portion must not be a root, or '', which can be a
      // different portion on Windows (where //x paths get an extra '')
      if (!this.#endCheck || drives[r] !== -1) return undefined
      if (
        row.length === 3 &&
        p0 === GLOBSTAR &&
        p2 === GLOBSTAR &&
        p1 !== GLOBSTAR &&
        p1 !== '' &&
        // the portion between is only matched below this limit
        this.maxGlobstarRecursion > 0
      ) {
        return 'mid'
      }
      if (
        row.length === 2 &&
        p1 === GLOBSTAR &&
        p0 !== GLOBSTAR &&
        p0 !== ''
      ) {
        return 'head'
      }
      return undefined
    })
  }

  // a string portion of a pattern, normalized if the option is set
  #norm(p: string) {
    return this.#form ? p.normalize(this.#form) : p
  }

  // On Windows, the index of the last root portion of a row, as
  // #matchRow finds it: 0 for `c:/...`, 3 for `//?/c:/...` and
  // `//host/share/...`, and 5 for `//?/UNC/host/share/...`. For any
  // other `//?/...`, it is 2, the `?`. Otherwise -1.
  #rootIndex(row: ParseReturn[]) {
    if (!this.isWindows) return -1
    if (isDrive(row[0])) return 0
    const long = row[0] === '' && row[1] === '' && row[2] === '?'
    if (long && isDrive(row[3])) return 3
    const h = uncHost(row)
    return h !== -1 ? h + 1 : long ? 2 : -1
  }

  hasMagic(): boolean {
    if (this.options.magicalBraces && this.set.length > 1) {
      return true
    }
    for (const pattern of this.set) {
      for (const part of pattern) {
        if (typeof part !== 'string') return true
      }
    }
    return false
  }

  make() {
    const pattern = this.pattern
    const options = this.options

    // empty patterns and comments match nothing.
    if (!options.nocomment && pattern.charAt(0) === '#') {
      this.comment = true
      return
    }

    if (!pattern) {
      this.empty = true
      return
    }

    // step 1: figure out negation, etc.
    this.parseNegate()

    // step 2: expand braces
    const expanded = this.#expandBraces()
    this.globSet = expanded.length > 1 ? [...new Set(expanded)] : expanded

    // step 3: now we have a set, so turn each one into a series of
    // path-portion matching patterns.
    // These will be Matchers, except in the case of "**", which is
    // set to the GLOBSTAR object for globstar behavior,
    // and will not contain any / characters
    //
    // First, we preprocess to make the glob pattern sets a bit simpler
    // and deduped.  There are some perf-killing patterns that can cause
    // problems with a glob walk, but we can simplify them down a bit.
    const rawGlobParts = this.globSet.map(s => this.#slashSplit(s))
    this.globParts = this.preprocess(rawGlobParts)

    // glob --> Matchers
    // Defer Matcher creation only when mergeRows() can run (more than
    // one row and extglobs enabled).
    const canMerge = !options.noext && this.globParts.length > 1
    this.#pending = canMerge
    let set = this.globParts.map((s, _, __) => {
      if (this.isWindows && this.windowsNoMagicRoot) {
        // check if it's a drive or unc path. The root of a long UNC
        // path, //?/UNC/host/share, is 6 portions.
        const n = s[2] === '?' && isLongUNC(s[3]) ? 6 : 4
        // the string that each root portion matches, if it has no magic
        const root =
          s[0] === '' && s[1] === ''
            ? s
                .slice(0, n)
                .map((p, i) =>
                  i === 2 && p === '?' ? p : this.#literal(p),
                )
            : []
        if (
          root.length &&
          !root.includes(undefined) &&
          // `//host` with no share, and `//?/UNC` with no host and
          // share, are not roots. Any other `//?/x` is a device root.
          (uncHost(root as string[]) !== -1 ||
            (root[2] === '?' && !!root[3] && !isLongUNC(root[3])))
        ) {
          return [
            ...(root as string[]).map(p => this.#norm(p)),
            ...s.slice(n).map(ss => this.parse(ss)),
          ]
        } else if (isDrive(s[0])) {
          return [
            this.#norm(s[0]!),
            ...s.slice(1).map(ss => this.parse(ss)),
          ]
        }
      }
      return s.map(ss => this.parse(ss))
    })

    // filter out everything that didn't compile properly.
    this.set = set.filter(
      s => s.indexOf(false) === -1,
    ) as ParseReturnFiltered[][]

    // do not treat the ? in UNC paths as magic
    if (this.isWindows) {
      for (let i = 0; i < this.set.length; i++) {
        const p = this.set[i]!
        const g = this.globParts[i]!
        if (
          p[0] === '' &&
          p[1] === '' &&
          g[2] === '?' &&
          (isDrive(p[3]) || isLongUNC(g[3]))
        ) {
          p[2] = '?'
          if (isLongUNC(g[3])) {
            const p3 = p[3]!
            p[3] = 'UNC'
            if (uncHost(p) !== 4) p[3] = p3
          }
        }
      }
    }

    // with noext or a single row, rows cannot be merged
    if (canMerge) {
      this.mergeRows()
      this.#pending = false
      for (let i = 0; i < this.set.length; i++) {
        const row = this.set[i]!
        for (let k = 0; k < row.length; k++) {
          if (row[k] === PENDING) {
            row[k] = this.parse(this.globParts[i]![k]!) as Matcher
          }
        }
      }
    }
  }

  // Merge rows that only differ in one portion, where each of them
  // is a Matcher, into one row that matches any of them with
  // `@(a|b|...)`. Then a path is only walked once for all of them,
  // for example with `**/*.{js,ts}`.
  mergeRows() {
    let merged = true
    // A pattern can be made so that each pass only allows one more
    // merge in the next pass. Merging is only an optimization, so
    // stop when the passes have gone over about 4 times the rows.
    let budget = 4 * this.set.length
    while (merged && budget > 0) {
      merged = false
      // a single row cannot be merged with anything
      if (this.set.length < 2) return
      budget -= this.set.length
      let { keys, rekey } = this.#mergeKeys()
      const len = Math.max(0, ...this.set.map(r => r.length))
      // the suffix ids are at most the number of rows at this point
      const R = this.set.length + 1
      for (let k = 0; k < len; k++) {
        // the rows that are the same other than at portion k, keyed
        // by the ids of the parts before k and the parts after k
        const groups = new Map<number, number[]>()
        this.set.forEach((row, i) => {
          if (
            !(row[k] instanceof Matcher || row[k] === PENDING) ||
            !extSafe(this.globParts[i]![k]!)
          ) {
            return
          }
          const { pre, suf } = keys[i]!
          const key = pre[k]! * R + suf[k + 1]!
          const g = groups.get(key)
          if (g) g.push(i)
          else groups.set(key, [i])
        })
        const drop = new Set<number>()
        for (const g of groups.values()) {
          if (g.length < 2) continue
          const [first, ...rest] = g as [number, ...number[]]
          const alts = g.map(i => this.globParts[i]![k]!)
          const glob = `@(${alts.join('|')})`
          // merging is only an optimization, so leave the rows as they
          // are if the merged portion would be too long or have too
          // many extglobs
          if (
            glob.length > MAX_PATTERN_LENGTH ||
            extglobCount(glob) > MAX_EXTGLOBS
          ) {
            continue
          }
          this.globParts[first]![k] = glob
          this.set[first]![k] = this.parse(glob) as Matcher
          rekey(keys[first]!.pre, this.globParts[first]!, k)
          for (const i of rest) drop.add(i)
        }
        if (drop.size) {
          merged = true
          this.set = this.set.filter((_, i) => !drop.has(i))
          this.globParts = this.globParts.filter((_, i) => !drop.has(i))
          if (this.set.length < 2) return
          keys = keys.filter((_, i) => !drop.has(i))
        }
      }
    }
  }

  // For each row, number ids for its prefixes and suffixes, such that
  // pre[k] identifies parts[0..k) and suf[k] identifies parts[k..n).
  // Two rows are the same other than at portion k exactly when they
  // have the same pre[k] and suf[k + 1]. This is linear in the size of
  // the rows, where joining the whole row for every k was quadratic.
  //
  // `rekey(pre, parts, k)` sets the prefix ids of a row again, after its
  // portion k was merged. It takes the row itself, since its index
  // changes when other rows are dropped. The suffix ids of the row from
  // k down are then out of date, so only use them for the portions
  // after k.
  #mergeKeys(): {
    keys: { pre: number[]; suf: number[] }[]
    rekey: (pre: number[], parts: string[], k: number) => void
  } {
    const partIds = new Map<string, number>()
    const partId = (s: string) => {
      let id = partIds.get(s)
      if (id === undefined) partIds.set(s, (id = partIds.size))
      return id
    }
    const ids = this.globParts.map(parts => parts.map(partId))
    // ids are only compared at the same k, so they are numbered per
    // portion, with 0 for the empty prefix or suffix. Each merge
    // drops a row, and adds at most one part and one prefix id for
    // each portion. So the ids are at most twice the number of rows,
    // and id * P + part id is a safe integer key for any set that
    // fits in memory.
    const P = partIds.size + this.globParts.length
    const len = Math.max(0, ...ids.map(r => r.length))
    const keys = ids.map(r => ({
      pre: [0] as number[],
      suf: new Array<number>(r.length + 1).fill(0),
    }))
    const preIds: Map<number, number>[] = []
    for (let k = 0; k < len; k++) {
      const m = new Map<number, number>()
      preIds.push(m)
      ids.forEach((r, i) => {
        if (k >= r.length) return
        const { pre } = keys[i]!
        const key = pre[k]! * P + r[k]!
        let id = m.get(key)
        if (id === undefined) m.set(key, (id = m.size + 1))
        pre.push(id)
      })
    }
    for (let k = len - 1; k >= 0; k--) {
      const m = new Map<number, number>()
      ids.forEach((r, i) => {
        if (k >= r.length) return
        const { suf } = keys[i]!
        const key = suf[k + 1]! * P + r[k]!
        let id = m.get(key)
        if (id === undefined) m.set(key, (id = m.size + 1))
        suf[k] = id
      })
    }
    const rekey = (pre: number[], parts: string[], k: number) => {
      for (let j = k; j < parts.length; j++) {
        const m = preIds[j]!
        const key = pre[j]! * P + partId(parts[j]!)
        let id = m.get(key)
        if (id === undefined) m.set(key, (id = m.size + 1))
        pre[j + 1] = id
      }
    }
    return { keys, rekey }
  }

  // various transforms to equivalent pattern sets that are
  // faster to process in a filesystem walk.  The goal is to
  // eliminate what we can, and push all ** patterns as far
  // to the right as possible, even if it increases the number
  // of patterns that we have to process.
  preprocess(globParts: string[][]) {
    // `\.` is the same portion as `.`, and `\.\.` the same as `..`
    if (this.pattern.includes('\\.')) {
      for (const partset of globParts) {
        for (let j = 0; j < partset.length; j++) {
          if (escapedDots.test(partset[j]!)) {
            partset[j] = partset[j]!.replaceAll('\\', '')
          }
        }
      }
    }

    // if we're not in globstar mode, then turn ** into *
    if (this.options.noglobstar) {
      for (const partset of globParts) {
        for (let j = 0; j < partset.length; j++) {
          if (partset[j] === '**') {
            partset[j] = '*'
          }
        }
      }
    }

    const { optimizationLevel = 1 } = this.options

    if (optimizationLevel >= 2) {
      // aggressive optimization for the purpose of fs walking
      globParts = this.firstPhasePreProcess(globParts)
      globParts = this.secondPhasePreProcess(globParts)
    } else if (optimizationLevel >= 1) {
      // just basic optimizations to remove some .. parts
      globParts = this.levelOneOptimize(globParts)
    } else {
      // just collapse multiple ** portions into one
      globParts = this.adjascentGlobstarOptimize(globParts)
    }

    return globParts
  }

  // just get rid of adjascent ** portions
  adjascentGlobstarOptimize(globParts: string[][]) {
    return globParts.map(parts => {
      let gs: number = -1
      while (-1 !== (gs = parts.indexOf('**', gs + 1))) {
        let i = gs
        while (parts[i + 1] === '**') {
          i++
        }
        if (i !== gs) {
          parts.splice(gs, i - gs)
        }
      }
      return parts
    })
  }

  // get rid of adjascent ** and resolve .. portions
  levelOneOptimize(globParts: string[][]) {
    return globParts.map(parts => {
      // a leading '' portion is the root of an absolute pattern, so a
      // pattern that resolves down to it alone is '/', not ''
      const absolute = parts.length > 1 && parts[0] === ''
      // .. can not remove the root of a Windows path
      const root = this.#rootIndex(parts) + 1
      parts = parts.reduce((set: string[], part) => {
        const prev = set[set.length - 1]
        if (part === '**' && prev === '**') {
          return set
        }
        if (part === '..') {
          if (
            set.length > root &&
            prev &&
            prev !== '..' &&
            prev !== '.' &&
            prev !== '**'
          ) {
            set.pop()
            return set
          }
        }
        set.push(part)
        return set
      }, [])
      // a lone '' portion is matched as '' only (see match()), so an
      // absolute pattern that resolves to the root must stay ['', '']
      if (parts.length === 0) return ['']
      if (absolute && parts.length === 1 && parts[0] === '') {
        return ['', '']
      }
      return parts
    })
  }

  // Check the path against each row before it is split. 'no' if no
  // row can match, so it does not need to be split. 'yes' if a row of
  // `**` and one more portion matches. 'maybe' if it must be split to
  // know. None of this applies with partial, where the path can end
  // before the row does.
  //
  // On Windows, `\` is a separator in the path too, and the portions of
  // a row up to its drive letter or UNC share are not checked (see
  // #rootIndex).
  //
  // Each string portion of a row must be a portion of the path, so the
  // path must contain it. Level 2 can only take portions out of the
  // path, so this is still true then.
  //
  // The last portion of a row must match the last portion of the path,
  // or the one before a trailing `/` (as a/* and a/**/* match a/b/).
  // This does not apply to rows that end in **, rows that end in a
  // root, or preserveMultipleSlashes (which can leave more
  // than one '' at the end). At level 2, it does not apply if that
  // portion is `.` or `..`, which can be
  // resolved away. Level 2 only takes other portions out of the
  // middle of the path.
  //
  // A row of `**/x` then matches if the ** can walk the portions
  // before the one that x matches, the same as #matchGlobstar. At
  // level 2, this is only known if none of them are `.` or `..`, so
  // that the path does not change when it is resolved.
  #canMatch(f: string): 'no' | 'yes' | 'maybe' {
    const sep: PathSeps =
      !this.isWindows || !f.includes('\\')
        ? '/'
        : f.includes('/')
          ? 'both'
          : '\\'
    // the portions that f.split(/\/+/) would end with, and where they
    // start in f, found when a row needs them. `ends` is 0 until they
    // are found, then 1, or -1 if they can not be used.
    let ends = this.#endCheck ? 0 : -1
    let last = ''
    let lastStart = 0
    let prev: string | undefined
    let prevStart = 0
    const dot = !!this.options.dot
    // A string compare is cheaper than includes(), and a Matcher test
    // costs more, so the cheaper check goes first.
    ROWS: for (let r = 0; r < this.set.length; r++) {
      const row = this.set[r]!
      const p = row[row.length - 1]
      let end = ends !== -1 && this.#endRows[r]! && p !== GLOBSTAR
      if (end && ends === 0) {
        const i = lastSep(f, f.length, sep)
        lastStart = i + 1
        last = f.slice(lastStart)
        if (last === '' && i >= 0) {
          let j = i
          while (j > 0 && isSep(f.charCodeAt(j - 1), sep)) j--
          prevStart = j === 0 ? 0 : lastSep(f, j - 1, sep) + 1
          prev = f.slice(prevStart, j)
        }
        const resolves =
          this.#level2 &&
          (isDots(last) ||
            (last === '' && prev !== undefined && isDots(prev)))
        ends = resolves ? -1 : 1
        end = !resolves
      }
      let tailStart = -1
      if (end && typeof p === 'string') {
        tailStart = endIndex(p, last, lastStart, prev, prevStart)
        if (tailStart === -1) continue
      }
      if (this.#literalCheck) {
        for (const l of this.#literals[r]!) {
          if (!f.includes(l)) continue ROWS
        }
      }
      if (end && typeof p === 'object') {
        tailStart = endIndex(p, last, lastStart, prev, prevStart)
        if (tailStart === -1) continue
      }
      const shape = this.#shapes[r]
      if (shape === 'base' && end) return 'yes'
      if (shape === 'tail' && end) {
        if (this.#level2 && dotPortion(f, 0, tailStart, true, sep)) {
          return 'maybe'
        }
        if (!dotPortion(f, 0, tailStart, dot, sep)) return 'yes'
        continue
      }
      if (shape === 'mid' || shape === 'head') {
        const m = this.#walk(f, row, shape === 'head', dot, sep)
        if (m !== 'no') return m
        continue
      }
      return 'maybe'
    }
    return 'no'
  }

  // Match a row of a known shape against the split path, the same as
  // #matchGlobstar and #matchGlobStarBodySections do. None of these
  // rows have a drive letter, so they start at the first portion.
  #matchShape(
    file: string[],
    row: ParseReturnFiltered[],
    shape: 'tail' | 'mid' | 'head',
  ): boolean {
    const dot = !!this.options.dot
    const n = file.length
    if (shape === 'head') {
      // x, then at least one portion that ** can walk
      if (n < 2 || !portionMatch(row[0] as string | Matcher, file[0]!)) {
        return false
      }
      for (let i = 1; i < n; i++)
        if (!walkable(file[i]!, dot)) return false
      return true
    }
    const x = row[1] as string | Matcher
    if (shape === 'tail') {
      // x is the last portion, or the one before a trailing ''
      let t = n - 1
      if (!portionMatch(x, file[t]!)) {
        if (file[t] !== '' || n === 1 || !portionMatch(x, file[--t]!)) {
          return false
        }
      }
      for (let i = 0; i < t; i++)
        if (!walkable(file[i]!, dot)) return false
      return true
    }
    // mid: the first x that ** can walk to, with a portion after it,
    // and ** can walk all of those
    for (let k = 0; k < n; k++) {
      if (portionMatch(x, file[k]!) && k + 1 < n) {
        let i = k + 1
        while (i < n && walkable(file[i]!, dot)) i++
        if (i === n) return true
      }
      if (!walkable(file[k]!, dot)) return false
    }
    return false
  }

  // Match a row of `**/x/**` or `x/**` against the path, the same as
  // #matchGlobstar and #matchGlobStarBodySections do once it is split.
  // x must match a portion (the first one, for `x/**`), the ** before
  // it must be able to walk the portions before that one, and there
  // must be a portion after it, which the ** after it can walk. At
  // level 2, this is only known if no portion is `.` or `..`.
  #walk(
    f: string,
    row: ParseReturnFiltered[],
    head: boolean,
    dot: boolean,
    sep: PathSeps,
  ): 'yes' | 'no' | 'maybe' {
    if (this.#level2 && dotPortion(f, 0, f.length, true, sep))
      return 'maybe'
    const x = row[head ? 0 : 1] as string | Matcher
    // the last portion has none after it, so it can not be x
    let s = 0
    for (let e = nextSep(f, s, sep); e !== -1; e = nextSep(f, s, sep)) {
      // the start of the next portion
      let next = e + 1
      while (next < f.length && isSep(f.charCodeAt(next), sep)) next++
      const hit =
        typeof x === 'string'
          ? e - s === x.length && f.startsWith(x, s)
          : portionMatch(x, f.slice(s, e))
      if (hit && !dotPortion(f, next, f.length, dot, sep)) return 'yes'
      if (head || dotPortion(f, s, next, dot, sep)) return 'no'
      s = next
    }
    return 'no'
  }

  // the last split, if it was the same path with the same split
  // settings
  #cachedSplit(f: string) {
    const last = lastSplit
    return last?.f === f &&
      last.isWindows === this.isWindows &&
      last.preserveMultipleSlashes === this.preserveMultipleSlashes &&
      last.normalize === this.#form
      ? last
      : undefined
  }

  // split a path for match(), and keep the parts for the next call
  #split(f: string) {
    const { isWindows, preserveMultipleSlashes } = this
    // windows: need to use /, not \
    let parts = this.#slashSplit(isWindows ? f.split('\\').join('/') : f)
    // normalize each portion, so that a char that normalizes to `/`
    // does not make a new portion
    const normalize = this.#form
    if (normalize) parts = parts.map(p => p.normalize(normalize))
    lastSplit = {
      f,
      isWindows,
      preserveMultipleSlashes,
      normalize,
      parts,
    }
    return lastSplit
  }

  // On Windows, true for the `.` in a `//./` device path
  #isDeviceDot(parts: string[], i: number) {
    return (
      this.isWindows &&
      i === 2 &&
      parts[i] === '.' &&
      parts[0] === '' &&
      parts[1] === ''
    )
  }

  // resolve `.` and `..` portions of a path, for level 2
  #levelTwoFileOptimize(file: string[]) {
    // work on a copy, so that the cached parts do not change
    const parts = [...file]
    let didSomething: boolean = false

    do {
      didSomething = false
      // <pre>/<e>/<rest> -> <pre>/<rest>
      if (!this.preserveMultipleSlashes) {
        for (let i = 1; i < parts.length - 1; i++) {
          const p = parts[i]
          // don't squeeze out UNC patterns
          if (i === 1 && p === '' && parts[0] === '') continue
          // keep the `.` of a Windows `//./` device path, so that it
          // does not turn into a UNC `//host/share` root
          if (this.#isDeviceDot(parts, i)) continue
          if (p === '.' || p === '') {
            didSomething = true
            parts.splice(i, 1)
            i--
          }
        }
        if (
          parts[0] === '.' &&
          parts.length === 2 &&
          (parts[1] === '.' || parts[1] === '')
        ) {
          didSomething = true
          parts.pop()
        }
      }

      // <pre>/<p>/../<rest> -> <pre>/<rest>
      // .. can not remove the root of a Windows path
      // in a path, ** is a plain directory name, so .. removes it
      const root = this.#rootIndex(parts) + 1
      let dd: number = root
      while (-1 !== (dd = parts.indexOf('..', dd + 1))) {
        const p = parts[dd - 1]
        if (p && p !== '.' && p !== '..') {
          didSomething = true
          parts.splice(dd - 1, 2)
          dd = Math.max(dd - 2, root)
        }
      }
    } while (didSomething)
    // as in levelOneOptimize, keep the root of an absolute path as
    // ['', ''], so it does not resolve to the '' of a relative one
    if (parts.length === 0) return ['']
    if (
      file.length > 1 &&
      file[0] === '' &&
      parts.length === 1 &&
      parts[0] === ''
    ) {
      return ['', '']
    }
    return parts
  }

  // First phase: single-pattern processing
  // <pre> is 1 or more portions
  // <rest> is 1 or more portions
  // <p> is any portion other than ., .., '', or **
  // <e> is . or ''
  //
  // **/.. is *brutal* for filesystem walking performance, because
  // it effectively resets the recursive walk each time it occurs,
  // and ** cannot be reduced out by a .. pattern part like a regexp
  // or most strings (other than .., ., and '') can be.
  //
  // <pre>/**/../<p>/<p>/<rest> -> {<pre>/../<p>/<p>/<rest>,<pre>/**/<p>/<p>/<rest>}
  // <pre>/<e>/<rest> -> <pre>/<rest>
  // <pre>/<p>/../<rest> -> <pre>/<rest>
  // **/**/<rest> -> **/<rest>
  //
  // **/*/<rest> -> */**/<rest> <== not valid because ** doesn't follow
  // this WOULD be allowed if ** did follow symlinks, or * didn't
  firstPhasePreProcess(globParts: string[][]) {
    // each **/.. split doubles the patterns, and adds a copy of the
    // whole pattern. Throw if either gets too large. A partial split
    // would match some paths and not others, depending on which rows
    // the pass reached first.
    const braceExpandMax =
      limit(this.options.braceExpandMax) ?? DEFAULT_BRACE_EXPAND_MAX
    let splitCells = 0
    const maxSplitCells = 1_000_000
    let didSomething = false
    do {
      didSomething = false
      // <pre>/**/../<p>/<p>/<rest> -> {<pre>/../<p>/<p>/<rest>,<pre>/**/<p>/<p>/<rest>}
      for (let parts of globParts) {
        const absolute = parts.length > 1 && parts[0] === ''
        let gs: number = -1
        while (-1 !== (gs = parts.indexOf('**', gs + 1))) {
          let gss: number = gs
          while (parts[gss + 1] === '**') {
            // <pre>/**/**/<rest> -> <pre>/**/<rest>
            gss++
          }
          // eg, if gs is 2 and gss is 4, that means we have 3 **
          // parts, and can remove 2 of them.
          if (gss > gs) {
            parts.splice(gs + 1, gss - gs)
          }

          let next = parts[gs + 1]
          const p = parts[gs + 2]
          const p2 = parts[gs + 3]
          if (next !== '..') continue
          if (
            !p ||
            p === '.' ||
            p === '..' ||
            !p2 ||
            p2 === '.' ||
            p2 === '..'
          ) {
            continue
          }
          // Check before changing parts or allocating the new row.
          const addedCells = parts.length - 1
          if (
            globParts.length >= braceExpandMax ||
            splitCells + addedCells > maxSplitCells
          ) {
            throw new RangeError(
              `optimizationLevel 2: too many patterns from '**/..'`,
            )
          }
          didSomething = true
          // edit parts in place, and push the new one
          parts.splice(gs, 1)
          const other = parts.slice(0)
          other[gs] = '**'
          splitCells += addedCells
          globParts.push(other)
          gs--
        }

        // <pre>/<e>/<rest> -> <pre>/<rest>
        if (!this.preserveMultipleSlashes) {
          for (let i = 1; i < parts.length - 1; i++) {
            const p = parts[i]
            // don't squeeze out UNC patterns
            if (i === 1 && p === '' && parts[0] === '') continue
            // keep the `.` of a Windows `//./` device path, so that it
            // does not turn into a UNC `//host/share` root
            if (this.#isDeviceDot(parts, i)) continue
            if (p === '.' || p === '') {
              didSomething = true
              parts.splice(i, 1)
              i--
            }
          }
          if (
            parts[0] === '.' &&
            parts.length === 2 &&
            (parts[1] === '.' || parts[1] === '')
          ) {
            didSomething = true
            parts.pop()
          }
        }

        // <pre>/<p>/../<rest> -> <pre>/<rest>
        // .. can not remove the root of a Windows path
        const root = this.#rootIndex(parts) + 1
        let dd: number = root
        while (-1 !== (dd = parts.indexOf('..', dd + 1))) {
          const p = parts[dd - 1]
          if (p && p !== '.' && p !== '..' && p !== '**') {
            didSomething = true
            const needDot = dd === 1 && parts[dd + 1] === '**'
            const splin = needDot ? ['.'] : []
            parts.splice(dd - 1, 2, ...splin)
            if (parts.length === 0) parts.push('')
            dd = Math.max(dd - 2, root)
          }
        }

        // as in levelOneOptimize, an absolute pattern that resolves
        // to the root stays ['', ''], not the lone '' of a relative one
        if (absolute && parts.length === 1 && parts[0] === '') {
          parts.push('')
        }
      }
    } while (didSomething)

    return globParts
  }

  // second phase: multi-pattern dedupes
  // {<pre>/<rest>,<pre>/<rest>} -> <pre>/<rest>
  // {<pre>/*/<rest>,<pre>/<p>/<rest>} -> <pre>/*/<rest>
  secondPhasePreProcess(globParts: string[][]): string[][] {
    const keys = new Set<string>()
    const rows = globParts.filter(parts => {
      const key = parts.join('/')
      if (keys.has(key)) return false
      keys.add(key)
      return true
    })

    // A row is covered by another row that has `*` at some positions,
    // and is the same at all others. Collect each distinct set of `*`
    // positions, then look up each row with `*` put at those positions.
    const stars = new Map<string, number[]>()
    for (const parts of rows) {
      const s: number[] = []
      for (let i = 0; i < parts.length; i++) {
        if (parts[i] === '*') s.push(i)
      }
      if (s.length) stars.set(s.join(','), s)
    }
    // Each row is checked against each set of `*` positions, so skip
    // this if there are too many. The patterns match the same paths
    // either way.
    if (!stars.size || rows.length * stars.size > 100_000) return rows

    return rows.filter(parts => {
      for (const s of stars.values()) {
        if (s[s.length - 1]! >= parts.length) continue
        const c = [...parts]
        let ok = true
        let changed = false
        for (const i of s) {
          const p = parts[i]!
          if (p === '*') continue
          if (!this.#starCovers(p)) {
            ok = false
            break
          }
          c[i] = '*'
          changed = true
        }
        if (ok && changed && keys.has(c.join('/'))) return false
      }
      return true
    })
  }

  // An alternative like @(.env|.npmrc) can match a dotfile even
  // though it doesn't start with a dot. Only drop it if we know
  // that * can match every name it matches.
  #starCovers(p: string) {
    if (!p || p === '**') return false
    if (!this.#form && !p.includes('.')) return true
    // Escapes, classes, extglobs and normalization can hide a
    // leading dot. Ordinary wildcards like *.js cannot.
    if (this.#form || /[\\[(]/.test(p)) {
      const lit = literal(p, !!this.options.noext)
      if (lit === undefined) return false
      p = this.#norm(lit)
    }
    return walkable(p, !!this.options.dot)
  }

  parseNegate() {
    if (this.nonegate) return

    const pattern = this.pattern
    let negate = false
    let negateOffset = 0

    for (let i = 0; i < pattern.length && pattern.charAt(i) === '!'; i++) {
      negate = !negate
      negateOffset++
    }

    if (negateOffset) this.pattern = pattern.slice(negateOffset)
    this.negate = negate
  }

  // Match the parts of a path against one row of the set. `resolved`
  // is the parts after level 2 resolves `.` and `..` in them, or the
  // same parts below level 2. Set partial to true to test if, for
  // example, "/a/b" matches the start of "/*/b/*/d". Partial means, if
  // you run out of file before you run out of pattern, then that's
  // fine, as long as all the parts match.
  #matchRow(
    file: string[],
    resolved: string[],
    pattern: ParseReturn[],
    partial: boolean,
  ) {
    let fileStartIndex = 0
    let patternStartIndex = 0

    // UNC paths like //?/X:/... can match X:/... and vice versa, and
    // //?/UNC/host/share/... can match //host/share/... and vice versa.
    // Drive letters in absolute drive or unc paths, and the host and
    // share of UNC paths, are always compared case-insensitively.
    const fh = this.isWindows ? uncHost(resolved) : -1
    const ph = fh === -1 ? -1 : uncHost(pattern)
    if (ph !== -1) {
      const host = pattern[ph]
      const share = pattern[ph + 1]
      if (typeof host !== 'string' || typeof share !== 'string') {
        // a host or share with magic is matched as usual
        fileStartIndex = fh
        patternStartIndex = ph
      } else if (
        resolved[fh]!.toLowerCase() === host.toLowerCase() &&
        resolved[fh + 1]!.toLowerCase() === share.toLowerCase()
      ) {
        fileStartIndex = fh + 2
        patternStartIndex = ph + 2
      }
    } else if (this.isWindows) {
      const fileDrive =
        typeof file[0] === 'string' && /^[a-z]:$/i.test(file[0])
      const fileUNC =
        !fileDrive &&
        file[0] === '' &&
        file[1] === '' &&
        file[2] === '?' &&
        /^[a-z]:$/i.test(file[3])

      const patternDrive =
        typeof pattern[0] === 'string' && /^[a-z]:$/i.test(pattern[0])
      const patternUNC =
        !patternDrive &&
        pattern[0] === '' &&
        pattern[1] === '' &&
        pattern[2] === '?' &&
        typeof pattern[3] === 'string' &&
        /^[a-z]:$/i.test(pattern[3])

      const fdi = fileUNC ? 3 : fileDrive ? 0 : undefined
      const pdi = patternUNC ? 3 : patternDrive ? 0 : undefined
      if (typeof fdi === 'number' && typeof pdi === 'number') {
        const [fd, pd]: [string, string] = [
          file[fdi],
          pattern[pdi] as string,
        ]
        // the drives match, so start matching after them
        if (fd.toLowerCase() === pd.toLowerCase()) {
          patternStartIndex = pdi + 1
          fileStartIndex = fdi + 1
        }
      }
    }

    // the drive letters are found in the parts before level 2 resolves
    // them, and the match uses the resolved parts
    file = resolved

    if (pattern.includes(GLOBSTAR)) {
      return this.#matchGlobstar(
        file,
        pattern,
        partial,
        fileStartIndex,
        patternStartIndex,
      )
    }

    return this.#matchOne(
      file,
      pattern,
      partial,
      fileStartIndex,
      patternStartIndex,
    )
  }

  #matchGlobstar(
    file: string[],
    pattern: ParseReturn[],
    partial: boolean,
    fileIndex: number,
    patternIndex: number,
  ) {
    const { head, body, tail, segments } = this.#getGlobstarParts(
      pattern,
      partial,
      patternIndex,
    )

    // check the head, from the current file/pattern index.
    if (head.length) {
      const headEnd = fileIndex + head.length
      if (!this.#matchOne(file, head, partial, fileIndex, 0, headEnd)) {
        return false
      }
      fileIndex += head.length
      patternIndex += head.length
    }
    // now we know the head matches!

    // if the last portion is not empty, it MUST match the end
    // check the tail
    let fileTailMatch: number = 0
    if (tail.length) {
      // if head + tail > file, then we cannot possibly match
      if (tail.length + fileIndex > file.length) return false

      // try to match the tail
      let tailStart = file.length - tail.length
      if (this.#matchOne(file, tail, partial, tailStart, 0)) {
        fileTailMatch = tail.length
      } else {
        // affordance for stuff like a/**/* matching a/b/
        // if the last file portion is '', and there's more to the pattern
        // then try without the '' bit.
        if (
          file[file.length - 1] !== '' ||
          fileIndex + tail.length === file.length
        ) {
          return false
        }
        tailStart--
        if (!this.#matchOne(file, tail, partial, tailStart, 0)) {
          return false
        }
        fileTailMatch = tail.length + 1
      }
    }

    // now we know the tail matches!

    // the middle is zero or more portions wrapped in **, possibly
    // containing more ** sections.
    // so a/**/b/**/c/**/d has become **/b/**/c/**
    // if it's empty, it means a/**/b, just verify we have no bad dots
    // if there's no tail, so it ends on /**, then we must have *something*
    // after the head, or it's not a matc
    if (!body.length) {
      let sawSome = !!fileTailMatch
      for (let i = fileIndex; i < file.length - fileTailMatch; i++) {
        const f = String(file[i])
        sawSome = true
        if (
          f === '.' ||
          f === '..' ||
          (!this.options.dot && f.startsWith('.'))
        ) {
          return false
        }
      }
      // in partial mode, we just need to get past all file parts
      return partial || sawSome
    }

    // now we know that there's one or more body sections, which can
    // be matched anywhere from the 0 index (because the head was pruned)
    // through to the length-fileTailMatch index.
    return !!this.#matchGlobStarBodySections(
      file,
      segments,
      file.length - fileTailMatch,
      fileIndex,
      0,
      partial,
      0,
      !!fileTailMatch,
      new Array<number>(segments.length).fill(-1),
    )
  }

  // Split the pattern into head, tail, and middle of ** delimited
  // parts. The tail has to be at the end, and the others just have to
  // be found in order from the head. These only depend on the pattern
  // row, so they are kept for the next path.
  #getGlobstarParts(
    pattern: ParseReturn[],
    partial: boolean,
    patternIndex: number,
  ): GlobstarParts {
    const cache = (this.#globstarParts ??= new WeakMap())
    let byStart = cache.get(pattern)
    if (!byStart) {
      byStart = []
      cache.set(pattern, byStart)
    }
    const key = patternIndex * 2 + (partial ? 1 : 0)
    const found = byStart[key]
    if (found) return found

    const firstgs = pattern.indexOf(GLOBSTAR, patternIndex)
    const lastgs = pattern.lastIndexOf(GLOBSTAR)
    const head = pattern.slice(patternIndex, firstgs)
    const body = pattern.slice(firstgs + 1, partial ? undefined : lastgs)
    const tail = partial ? [] : pattern.slice(lastgs + 1)

    // split the body up into sections, and note the number of
    // portions that must come after the start of each one
    const segments: [ParseReturn[], number][] = [[[], 0]]
    let current = segments[0]!
    let nonGsParts = 0
    const nonGsPartsSums: number[] = [0]
    for (const b of body) {
      if (b === GLOBSTAR) {
        nonGsPartsSums.push(nonGsParts)
        current = [[], 0]
        segments.push(current)
      } else {
        current[0].push(b)
        nonGsParts++
      }
    }
    // the portions in this section and the ones after it
    segments.forEach((b, i) => {
      b[1] = nonGsParts - (nonGsPartsSums[i] as number)
    })

    const parts = { head, body, tail, segments }
    byStart[key] = parts
    return parts
  }

  // return false for "nope, not matching"
  // return null for "not matching, cannot keep trying"
  #matchGlobStarBodySections(
    file: string[],
    // pattern section, and the portions that it and the rest need
    bodySegments: [ParseReturn[], number][],
    // the end of the file portions that the body can match
    fileLength: number,
    fileIndex: number,
    bodyIndex: number,
    partial: boolean,
    globStarDepth: number,
    sawTail: boolean,
    // for each body segment, the last file index that a walk has
    // already tried it at, or -1. A walk from a place does the same no
    // matter how it got there, and it only comes back if it found no
    // match, so a walk that gets to one stops. The walks of a segment
    // only go forward: each walk of the one before it tries it at
    // later places, and starts after the places that walk tried. So
    // the places it was tried at are the ones up to this index.
    tried: number[],
  ): boolean | null {
    // take the first body segment, and walk from fileIndex to its "after"
    // value at the end
    // If it doesn't match at that position, we increment, until we hit
    // that final possible position, and give up.
    // If it does match, then advance and try to rest.
    // If any of them fail we keep walking forward.
    // this is still a bit recursively painful, but it's more constrained
    // than previous implementations, because we never test something that
    // can't possibly be a valid matching condition.
    const bs = bodySegments[bodyIndex]
    if (!bs) {
      // with partial, the body is the rest of the pattern, so it
      // matches if no portions are left, or only the '' of a trailing
      // / (as a/* matches a/b/). A ** at the end walks them as its own
      // empty section.
      if (partial) {
        return (
          fileIndex >= fileLength ||
          (fileIndex === fileLength - 1 && file[fileIndex] === '')
        )
      }
      // just make sure that there's no bad dots before the tail
      for (let i = fileIndex; i < fileLength; i++) {
        sawTail = true
        const f = file[i]
        if (
          f === '.' ||
          f === '..' ||
          (!this.options.dot && f.startsWith('.'))
        ) {
          return false
        }
      }
      return sawTail
    }

    // have a non-globstar body section to test, up to the last index
    // where it can start
    const [body, need] = bs
    // with partial, the path can end before the body does
    const after = partial ? fileLength : fileLength - need
    while (fileIndex <= after) {
      if (fileIndex <= tried[bodyIndex]!) return false
      tried[bodyIndex] = fileIndex
      const m = this.#matchOne(
        file,
        body,
        partial,
        fileIndex,
        0,
        fileIndex + body.length,
      )
      // if limit exceeded, no match. intentional false negative,
      // acceptable break in correctness for security.
      if (m && globStarDepth < this.maxGlobstarRecursion) {
        // match! see if the rest match. if so, we're done!
        const sub = this.#matchGlobStarBodySections(
          file,
          bodySegments,
          fileLength,
          fileIndex + body.length,
          bodyIndex + 1,
          partial,
          globStarDepth + 1,
          sawTail,
          tried,
        )
        if (sub !== false) {
          return sub
        }
      }
      // the ** does not walk past the last place the body can start
      if (fileIndex === after) break
      const f = file[fileIndex]!
      if (
        f === '.' ||
        f === '..' ||
        (!this.options.dot && f.startsWith('.'))
      ) {
        return false
      }

      fileIndex++
    }
    // walked off. no point continuing
    return partial || null
  }

  #matchOne(
    file: string[],
    pattern: ParseReturn[],
    partial: boolean,
    fileIndex: number,
    patternIndex: number,
    // only match the file portions before this index
    fileEnd: number = file.length,
  ) {
    let fi: number
    let pi: number
    let pl: number
    let fl: number
    for (
      fi = fileIndex,
        pi = patternIndex,
        fl = Math.min(fileEnd, file.length),
        pl = pattern.length;
      fi < fl && pi < pl;
      fi++, pi++
    ) {
      let p = pattern[pi]
      let f = file[fi]

      // ubq: not measured: should be impossible
      if (p === false || p === GLOBSTAR) {
        return false
      }

      // something other than **
      // non-magic patterns just have to match exactly
      // patterns with magic have been turned into Matchers.
      if (!portionMatch(p, f)) {
        // with partial, the '' of a trailing / is the end of the path,
        // so this portion of the pattern is just not reached yet
        return partial && f === '' && fi > 0 && fi === file.length - 1
      }
    }

    // Note: ending in / means that we'll get a final ""
    // at the end of the pattern.  This can only match a
    // corresponding "" at the end of the file.
    // If the file ends in /, then it can only match a
    // a pattern that ends in /, unless the pattern just
    // doesn't have any more for it. But, a/b/ should *not*
    // match "a/b/*", even though * can match "", except in
    // partial mode, where it might simply not be reached yet.
    // However, a/b/ should still satisfy a/*

    // now either we fell off the end of the pattern, or we're done.
    if (fi === fl && pi === pl) {
      // ran out of pattern and filename at the same time.
      // an exact hit!
      return true
    } else if (fi === fl) {
      // ran out of file, but still had pattern left.
      // this is ok if we're doing the match as part of
      // a glob fs traversal.
      return partial
    } else if (pi === pl) {
      // ran out of pattern, still have file left.
      // this is only acceptable if we're on the very last
      // empty segment of a file with a trailing slash.
      // a/* should match a/b/
      return fi === fl - 1 && file[fi] === ''
    } else {
      // ubq: not measured: should be unreachable
      throw new Error('wtf?')
    }
  }

  braceExpand() {
    return braceExpand(this.pattern, this.options)
  }

  // Expand braces, except numeric ranges such as {0..999} with at
  // least RANGE_MIN values. Each of those stays in its pattern as
  // `<mark>0..999<mark>`, for the Matcher to test. If a range might
  // be inside a [...] class, expand all of them instead.
  #expandBraces(): string[] {
    const { pattern } = this
    if (
      this.options.nobrace ||
      !pattern.includes('{') ||
      !pattern.includes('..')
    ) {
      return this.braceExpand()
    }
    let code = 0xe000
    while (pattern.includes(String.fromCharCode(code))) {
      if (++code > 0xf8ff) return this.braceExpand()
    }
    const mark = String.fromCharCode(code)
    let found = false
    const marked = pattern.replace(
      rangeRe,
      (m, lo: string, hi: string) => {
        const a = Number(lo)
        const b = Number(hi)
        if (
          !Number.isSafeInteger(a) ||
          !Number.isSafeInteger(b) ||
          Math.abs(a - b) + 1 < RANGE_MIN
        ) {
          return m
        }
        found = true
        return `${mark}${lo}..${hi}${mark}`
      },
    )
    if (!found) return this.braceExpand()
    const set = braceExpand(marked, this.options)
    for (const p of set) {
      for (const portion of p.split('/')) {
        const c = portion.indexOf('[')
        if (c !== -1 && c < portion.lastIndexOf(mark)) {
          return this.braceExpand()
        }
        if (!this.options.noext && inRepeatOrNegExt(portion, mark)) {
          return this.braceExpand()
        }
      }
    }
    this.#rangeMark = mark
    return set
  }

  // The string that a path portion pattern matches, if it has no
  // magic. A numeric range mark is magic.
  #literal(pattern: string) {
    const rangeMark = this.#rangeMark
    return rangeMark && pattern.includes(rangeMark)
      ? undefined
      : literal(pattern, !!this.options.noext)
  }

  parse(pattern: string): ParseReturn {
    assertValidPattern(pattern)

    const options = this.options

    // shortcuts
    if (pattern === '**') return GLOBSTAR
    if (pattern === '') return ''

    const {
      nocase,
      nocaseMagicOnly,
      noext = false,
      dot,
      normalize,
    } = options
    const lit = this.#literal(pattern)
    if (lit !== undefined) {
      const norm = this.#norm(lit)
      // in nocase mode, a literal with cased chars still needs a
      // Matcher, unless nocaseMagicOnly is set.
      if (!(
        nocase &&
        !nocaseMagicOnly &&
        norm.toUpperCase() !== norm.toLowerCase()
      )) {
        return norm
      }
    }

    if (this.#pending) return PENDING
    if (this.#firstMatcherPattern === pattern) return this.#firstMatcher!
    let m = this.#matchers?.get(pattern)
    if (!m) {
      if (!noext) assertValidExtglobs(pattern)
      m = new Matcher(pattern, {
        nocase,
        noext,
        dot,
        normalize,
        ...(this.#rangeMark && { rangeMark: this.#rangeMark }),
      })
      if (this.#firstMatcher === undefined) {
        this.#firstMatcherPattern = pattern
        this.#firstMatcher = m
      } else {
        ;(this.#matchers ??= new Map()).set(pattern, m)
      }
    }
    return m
  }

  #slashSplit(p: string) {
    // if p starts with // on windows, we preserve that
    // so that UNC paths aren't broken.  Otherwise, any number of
    // / characters are coalesced into one, unless
    // preserveMultipleSlashes is set to true.
    if (this.preserveMultipleSlashes) {
      return p.split('/')
    } else if (this.isWindows && /^\/\/[^/]+/.test(p)) {
      // add an extra '' for the one we lose
      return ['', ...p.split(/\/+/)]
    } else {
      return p.split(/\/+/)
    }
  }

  match(f: string, partial = this.partial) {
    // short-circuit in the case of busted things.
    // comments, etc.
    if (this.comment) {
      return false
    }
    if (this.empty) {
      return f === ''
    }

    if (f === '/' && partial) {
      return true
    }

    const options = this.options

    // treat the test path as a set of pathparts. If it was not just
    // split or checked, check that it can match before splitting it.
    let split = this.#cachedSplit(f)
    if (!split) {
      // the checks look at the path as given, so not if it is
      // normalized
      if (
        !partial &&
        !this.#form &&
        (this.#endCheck || this.#literalCheck) &&
        lastChecked !== f
      ) {
        lastChecked = f
        const can = this.#canMatch(f)
        if (can === 'no') return options.flipNegate ? false : this.negate
        if (can === 'yes') return options.flipNegate ? true : !this.negate
      }
      split = this.#split(f)
    }
    const ff = split.parts
    // the parts after level 2 resolves them, kept for the next pattern
    // that tests the same path
    const resolved = this.#level2
      ? (split.resolved ??= this.#levelTwoFileOptimize(ff))
      : ff

    // just ONE of the pattern sets in this.set needs to match
    // in order for it to be valid.  If negating, then just one
    // match means that we have failed.
    // Either way, return on the first hit.

    const set = this.set

    // Find the basename of the path by looking for the last non-empty segment
    let filename: string = ff[ff.length - 1]
    if (!filename) {
      for (let i = ff.length - 2; !filename && i >= 0; i--) {
        filename = ff[i]
      }
    }

    // with partial and matchBase, the path may be a folder with a file
    // under it whose basename matches. A negated pattern is left as is,
    // so that it does not rule out the folder.
    const partialBase =
      partial && options.matchBase && (!this.negate || options.flipNegate)

    for (let r = 0; r < set.length; r++) {
      const pattern = set[r]!
      const shape = partial ? undefined : this.#shapes[r]
      const anyBase =
        partialBase && pattern.length === 1 && pattern[0] !== ''
      // a lone '' portion, from a relative pattern that resolves to
      // nothing (eg 'a/..'), matches only the empty path, not the '/'
      // root, whose trailing '' portion #matchOne would otherwise skip
      const hit =
        !partial && pattern.length === 1 && pattern[0] === ''
          ? resolved.length === 1 && resolved[0] === ''
          : anyBase
            ? true
            : shape === 'base'
              ? portionMatch(pattern[0] as string | Matcher, filename)
              : shape
                ? this.#matchShape(resolved, pattern, shape)
                : options.matchBase && pattern.length === 1
                  ? this.#matchRow(
                      [filename],
                      [filename],
                      pattern,
                      partial,
                    )
                  : this.#matchRow(ff, resolved, pattern, partial)
      if (hit) {
        if (options.flipNegate) {
          return true
        }
        return !this.negate
      }
    }

    // didn't get any hits.  this is success if it's a negative
    // pattern, failure otherwise.
    if (options.flipNegate) {
      return false
    }
    return this.negate
  }

  static defaults(def: MinimatchOptions) {
    return minimatch.defaults(def).Minimatch
  }
}
export { escape } from './escape.js'
export { unescape } from './unescape.js'
export type { Form }
minimatch.Minimatch = Minimatch
minimatch.escape = escape
minimatch.unescape = unescape
