/** What the command-line tools refuse before they read or write anything (scripts/cli-flags.ts). triage-client-flags.test.ts runs a real one. */
import { describe, expect, it } from "vitest";
import { unknownFlag, wantsHelp } from "./cli-flags";

const flags = { value: ["file", "lat"], bare: ["remove"] };

describe("unknownFlag", () => {
  it.each([
    [["--fiel", "x.md"], "--fiel"],
    [["-x"], "-x"],
    [["a", "-f", "x.md"], "-f"],
    [["-remove"], "-remove"], // one dash short
    [["--remove", "-r"], "-r"],
    [["--file", "x.md", "-x"], "-x"],
    [["--file", "-x"], "-x"], // a value flag with its value missing does not hide the next one
    [["--file", "--fiel", "x.md"], "--fiel"],
    [["--remove=yes"], "--remove=yes"],
  ])("%j: refuses %s by name", (args, bad) => {
    expect(unknownFlag(args, flags)).toBe(bad);
  });

  it.each([
    [[]],
    [["a", "--file", "x.md", "--remove"]],
    [["--lat", "-36.8"]],
    [["move", "-1"]],
    [["-"]],
    [["- bring a coat", "-maybe later"]],
    [["2027-02-09", "well-known"]],
  ])("%j: nothing to refuse", (args) => {
    expect(unknownFlag(args, flags)).toBeUndefined();
  });

  it("a command with no flags has none", () => {
    expect(unknownFlag(["--file"], {})).toBe("--file");
  });
});

it("wantsHelp: --help or -h anywhere, never the word alone", () => {
  expect([wantsHelp(["publish", "-h"]), wantsHelp(["--help"]), wantsHelp(["publish", "--summary", "help"]), wantsHelp([])]).toEqual([true, true, false, false]);
});
