import type { MinimatchOptions } from './index.js'

/**
 * Un-escape a string that has been escaped with {@link escape}.
 *
 * If the {@link MinimatchOptions.windowsPathsNoEscape} option is used, then
 * square-bracket escapes are removed, but not backslash escapes.
 *
 * For example, it will turn the string `'[*]'` into `*`, but it will not
 * turn `'\\*'` into `'*'`, because `\` is a path separator in
 * `windowsPathsNoEscape` mode.
 *
 * When `windowsPathsNoEscape` is not set, then both square-bracket escapes and
 * backslash escapes are removed.
 *
 * Slashes (and backslashes in `windowsPathsNoEscape` mode) cannot be escaped
 * or unescaped.
 *
 * When `magicalBraces` is not set, escapes of braces (`{` and `}`) will not be
 * unescaped.
 */

export const unescape = (
  s: string,
  {
    windowsPathsNoEscape = false,
    magicalBraces = true,
  }: Pick<MinimatchOptions, 'windowsPathsNoEscape' | 'magicalBraces'> = {},
): string => {
  // escape() writes a leading '!' as '@(!)' in windowsPathsNoEscape mode
  if (windowsPathsNoEscape && s.startsWith('@(!)')) {
    return (
      '!' + unescape(s.slice(4), { windowsPathsNoEscape, magicalBraces })
    )
  }
  // Skip backslash escapes while finding bracket escapes, without
  // consuming the character before a bracket (which may close the
  // previous escape).
  if (magicalBraces) {
    return windowsPathsNoEscape ?
        s.replace(/\[([^/\\])\]/g, '$1')
      : s
          .replace(/\\.|\[([^/\\])\]/g, (match, value) => value ?? match)
          .replace(/\\([^/])/g, '$1')
  }
  return windowsPathsNoEscape ?
      s.replace(/\[([^/\\{}])\]/g, '$1')
    : s
        .replace(/\\.|\[([^/\\{}])\]/g, (match, value) => value ?? match)
        .replace(/\\([^/{}])/g, '$1')
}
