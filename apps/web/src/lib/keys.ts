/** Keys that phones don't have, for the key bar. */

export interface Key {
  label: string
  /** What the terminal sends for it. */
  data: string
  /** Read out instead of a label that is only a symbol. */
  name?: string
}

const symbols: [string, string][] = [
  ['|', 'Pipe'],
  ['/', 'Slash'],
  ['-', 'Minus'],
  ['~', 'Tilde'],
  ['_', 'Underscore'],
  ['$', 'Dollar'],
  ['*', 'Star'],
  ['&', 'Ampersand'],
  ['>', 'Greater than'],
  ['<', 'Less than'],
  ['\\', 'Backslash'],
  ['"', 'Double quote'],
  ["'", 'Single quote'],
  ['`', 'Backtick'],
  ['=', 'Equals'],
  ['+', 'Plus'],
  [':', 'Colon'],
  [';', 'Semicolon'],
  ['.', 'Dot'],
  ['!', 'Exclamation mark'],
  ['?', 'Question mark'],
  ['#', 'Hash'],
  ['%', 'Percent'],
  ['@', 'At'],
  ['^', 'Caret'],
  ['(', 'Opening parenthesis'],
  [')', 'Closing parenthesis'],
  ['[', 'Opening bracket'],
  [']', 'Closing bracket'],
  ['{', 'Opening brace'],
  ['}', 'Closing brace'],
]

const withCtrl = [...'CDZRLAEKUWXOGNPT'].map((letter) => ({
  label: `^${letter}`,
  data: String.fromCharCode(letter.charCodeAt(0) - 64),
  name: `Ctrl ${letter}`,
}))

const functionKeys = [
  ...['P', 'Q', 'R', 'S'].map((letter) => `\x1bO${letter}`),
  ...[15, 17, 18, 19, 20, 21, 23, 24].map((number) => `\x1b[${number}~`),
].map((data, i) => ({ label: `F${i + 1}`, data }))

/** Everything that the second row can have, in groups. */
export const KEY_GROUPS: { title: string; keys: Key[] }[] = [
  { title: 'Signs', keys: symbols.map(([label, name]) => ({ label, data: label, name })) },
  { title: 'With Ctrl', keys: withCtrl },
  {
    title: 'Moving around',
    keys: [
      { label: 'Home', data: '\x1b[H' },
      { label: 'End', data: '\x1b[F' },
      { label: 'PgUp', data: '\x1b[5~', name: 'Page up' },
      { label: 'PgDn', data: '\x1b[6~', name: 'Page down' },
      { label: 'Ins', data: '\x1b[2~', name: 'Insert' },
      { label: 'Del', data: '\x1b[3~', name: 'Delete' },
      { label: '⇤', data: '\x1b[Z', name: 'Shift Tab' },
    ],
  },
  { title: 'Function keys', keys: functionKeys },
]

export const USUAL_KEYS = [
  '|',
  '/',
  '-',
  '~',
  '_',
  '$',
  '*',
  '&',
  '>',
  '\\',
  '"',
  "'",
  '`',
  '=',
  ':',
  ';',
]

const byLabel = new Map(KEY_GROUPS.flatMap(({ keys }) => keys).map((key) => [key.label, key]))

/** The keys with these labels. Leaves out what a later version may have had. */
export function findKeys(labels: string[] | null): Key[] {
  return (labels ?? USUAL_KEYS).flatMap((label) => byLabel.get(label) ?? [])
}

/** What is offered while Ctrl is held. Any other letter works too. */
export const CTRL_KEYS: { letter: string; does?: string }[] = [
  { letter: 'C', does: 'stop' },
  { letter: 'D', does: 'exit' },
  { letter: 'Z', does: 'pause' },
  { letter: 'R', does: 'search' },
  { letter: 'L', does: 'clear' },
  { letter: 'X' },
  { letter: 'O' },
  { letter: 'W' },
  { letter: 'K' },
  { letter: 'U' },
  { letter: 'A' },
  { letter: 'E' },
  { letter: 'G' },
]
