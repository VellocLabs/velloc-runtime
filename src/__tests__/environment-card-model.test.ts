import { describe, expect, it } from "vitest";
import { FOLDER_ROWS_SHOWN, folderRowsOf, uniqueEnvironmentName } from "@/components/assistant-ui/environment-card-model";

describe("uniqueEnvironmentName", () => {
  it("uses the folder name when no saved name matches it", () => {
    expect(uniqueEnvironmentName("velloc", ["docs", "scratch"])).toBe("velloc");
  });

  it("adds the first free number when the name is taken, ignoring case and spaces", () => {
    expect(uniqueEnvironmentName("velloc", ["Velloc "])).toBe("velloc (2)");
    expect(uniqueEnvironmentName("velloc", ["velloc", "velloc (2)"])).toBe("velloc (3)");
  });

  it("cuts a long folder name to what a save accepts, the number included", () => {
    const long = "x".repeat(90);
    const first = uniqueEnvironmentName(long, []);
    expect(first).toBe("x".repeat(80));
    expect(uniqueEnvironmentName(long, [first])).toBe(`${"x".repeat(76)} (2)`);
  });
});

describe("folderRowsOf", () => {
  it("lists every extra folder as a peer when there are few", () => {
    expect(folderRowsOf(["a"], false)).toEqual(["a"]);
  });

  it("holds the rest behind the band past the shown count", () => {
    const extras = ["a", "b", "c", "d"];
    expect(FOLDER_ROWS_SHOWN).toBe(2);
    expect(folderRowsOf(extras, false)).toEqual(["a", "b"]);
  });

  it("shows all of them once expanded", () => {
    expect(folderRowsOf(["a", "b", "c", "d"], true)).toEqual(["a", "b", "c", "d"]);
  });
});
