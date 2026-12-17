import { getMetadataEntryValueType } from "viewer/model/helpers/metadata_helpers";
import { describe, expect, it } from "vitest";

describe("getMetadataEntryValueType", () => {
  it("prefers a scalar value over a list", () => {
    for (const stringListValue of [undefined, [], ["a"]]) {
      expect(getMetadataEntryValueType({ key: "k", stringValue: "", stringListValue })).toBe(
        "text",
      );
      expect(getMetadataEntryValueType({ key: "k", numberValue: 0, stringListValue })).toBe(
        "number",
      );
      expect(getMetadataEntryValueType({ key: "k", boolValue: false, stringListValue })).toBe(
        "bool",
      );
    }
  });

  it("treats an entry without a scalar value as a list, even if the list is empty or missing", () => {
    expect(getMetadataEntryValueType({ key: "k", stringListValue: ["a"] })).toBe("textList");
    expect(getMetadataEntryValueType({ key: "k", stringListValue: [] })).toBe("textList");
    expect(getMetadataEntryValueType({ key: "k" })).toBe("textList");
  });
});
