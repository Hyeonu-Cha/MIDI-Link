/**
 * Command-line arguments <-> the single text field they are edited in.
 * Double quotes group words; `""` inside quotes is a literal quote. Backslash is
 * not an escape character, so Windows paths work unchanged.
 */
export function splitArgs(text: string): string[] {
  const tokens = text.match(/(?:"(?:""|[^"])*"?|[^\s"])+/g) ?? [];
  return tokens.map(token =>
    token.replace(/"((?:""|[^"])*)"?/g, (_, inner: string) => inner.replace(/""/g, '"'))
  );
}

export function joinArgs(args: string[]): string {
  return args
    .map(arg => (arg === '' || /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg))
    .join(' ');
}
