/** What a command-line tool does with a flag it has, one it does not have, and a request for help (scripts/cli-flags.ts). */
import { describe, expect, it } from "vitest";
import { unknownFlag, wantsHelp } from "./cli-flags";

const flags = { value: ["file"], bare: ["remove"] };

describe("unknownFlag", () => {
  it("names the first flag the command does not have", () => {
    expect(unknownFlag(["--fiel", "a.md", "--other"], flags)).toBe("--fiel");
    expect(unknownFlag(["--file", "a.md", "--remove", "--other"], flags)).toBe("--other");
  });

  it("does not take a flag for the value of the one before it", () => {
    expect(unknownFlag(["--file", "--fiel"], flags)).toBe("--fiel");
  });

  it("finds nothing wrong with known flags and plain words", () => {
    expect(unknownFlag(["add", "--file", "a.md", "--remove"], flags)).toBeUndefined();
  });
});

describe("wantsHelp", () => {
  it.each([[["--help"], true], [["add", "-h"], true], [["help"], false], [[], false]] as [string[], boolean][])("%j: %s", (argv, help) => {
    expect(wantsHelp(argv)).toBe(help);
  });
});
