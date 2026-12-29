/**
 * What every command-line tool a routine run uses does with its flags, before anything is read or written.
 *
 *   wantsHelp(argv)                       // `--help` or `-h` anywhere: print the usage and do nothing else
 *   const bad = unknownFlag(rest, { value: ["file"], bare: ["remove"] })   // "--fiel": refuse it, naming it
 *
 * A flag that is ignored is dangerous: the command runs as if it had not been typed, so asking for help once did the work.
 */
export interface Flags {
  /** Flags followed by a value, without their dashes. */
  value?: readonly string[];
  /** Flags that stand alone. */
  bare?: readonly string[];
}

export const wantsHelp = (argv: readonly string[]): boolean => argv.includes("--help") || argv.includes("-h");

/** The first `--flag` the command does not have, or undefined. A value flag's value is not looked at, unless it is itself a flag. */
export function unknownFlag(args: readonly string[], { value = [], bare = [] }: Flags): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) continue;
    const name = a.slice(2);
    if (value.includes(name)) {
      if (args[i + 1] !== undefined && !args[i + 1].startsWith("--")) i++;
    } else if (!bare.includes(name)) return a;
  }
  return undefined;
}
