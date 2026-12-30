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

/** "--file", or a short "-x": no command has a short flag but `-h`, so one is a slip. A negative number, "-" alone and a sentence are values. */
const isFlag = (a: string): boolean => a.startsWith("--") || /^-[a-z]\S*$/i.test(a);

/** The first flag the command does not have, or undefined. A value flag's value is not looked at, unless it is itself a `--flag`. */
export function unknownFlag(args: readonly string[], { value = [], bare = [] }: Flags): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!isFlag(a)) continue;
    const name = a.startsWith("--") ? a.slice(2) : ""; // a short flag is never one the command has
    if (value.includes(name)) {
      if (args[i + 1] !== undefined && !args[i + 1].startsWith("--")) i++; // its value may begin with one dash: "-draft.md", "-36.8"
    } else if (!bare.includes(name)) return a;
  }
  return undefined;
}
