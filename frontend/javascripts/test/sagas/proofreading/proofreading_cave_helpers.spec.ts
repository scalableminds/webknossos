import {
  describeCaveRefusal,
  getCaveErrorMessage,
  isCaveEditingAllowed,
} from "viewer/model/sagas/volume/proofreading/cave_edit_sagas";
import { relabelAgglomeratesInMapping } from "viewer/model/sagas/volume/proofreading/local_mapping_update_sagas";
import type { Mapping } from "viewer/store";
import { describe, expect, it } from "vitest";

describe("Proofreading a CAVE graph", () => {
  it("relabels both merged agglomerates to the new id and leaves others alone", () => {
    const mapping = new Map<bigint, bigint>([
      [1n, 10n],
      [2n, 10n],
      [3n, 20n],
      [4n, 30n],
    ]) as Mapping;
    const relabeled = relabelAgglomeratesInMapping(mapping, [10n, 20n], 99n);
    expect(Array.from(relabeled as Map<bigint, bigint>)).toEqual([
      [1n, 99n],
      [2n, 99n],
      [3n, 99n],
      [4n, 30n],
    ]);
  });

  it("keeps the number type of a number-backed mapping", () => {
    const mapping = new Map<number, number>([
      [1, 10],
      [2, 20],
    ]) as Mapping;
    const relabeled = relabelAgglomeratesInMapping(mapping, [10n], 99n);
    expect(Array.from(relabeled as Map<number, number>)).toEqual([
      [1, 99],
      [2, 20],
    ]);
  });

  it("extracts CAVE's own message from the datastore's error chain", () => {
    const error = {
      messages: [
        { error: "CAVE refused or failed the split" },
        {
          chain:
            '[Server Time 2026-12-01] Failed RPC 12: POST https://cave/split. Response: 400 \'{\n  "code": 400,\n  "message": "[400]: All supervoxel must belong to the same object. Already split?"\n}\' 400',
        },
      ],
    };
    expect(getCaveErrorMessage(error)).toBe(
      "All supervoxel must belong to the same object. Already split?",
    );
  });

  it("extracts WEBKNOSSOS's own refusal from the datastore's error chain", () => {
    const error = {
      messages: [
        { error: "WEBKNOSSOS did not provide your CAVE token for this edit." },
        {
          chain:
            '[Server Time 2026-12-03] Failed RPC 7: GET http://localhost:9000/api/datastores/localhost/userCaveToken. Response: 403 \'{"messages":[{"error":"Editing the CAVE graph from WEBKNOSSOS is switched off for this dataset."}]}\' 403',
        },
      ],
    };
    expect(getCaveErrorMessage(error)).toBe(
      "Editing the CAVE graph from WEBKNOSSOS is switched off for this dataset.",
    );
  });

  it("allows CAVE edits only with the dataset's metadata switch", () => {
    expect(isCaveEditingAllowed(undefined)).toBe(false);
    expect(isCaveEditingAllowed([{ type: "string", key: "allowCaveEditing", value: "no" }])).toBe(
      false,
    );
    expect(
      isCaveEditingAllowed([{ type: "string", key: "allowCaveEditing", value: " True " }]),
    ).toBe(true);
  });

  it("explains CAVE's local split and far merge refusals", () => {
    expect(
      describeCaveRefusal(
        "split",
        "Sinks and sources are not connected through the local graph. Please try a different set of vertices to perform the mincut.",
      ),
    ).toContain("CAVE only cuts close to the two selected points");
    expect(
      describeCaveRefusal(
        "merge",
        "Chebyshev distance between merge points exceeded allowed maximum (3 chunks).",
      ),
    ).toContain("too far apart");
    expect(describeCaveRefusal("split", "Something else.")).toBe(
      "CAVE did not split the segments: Something else.",
    );
  });

  it("falls back to the first message if CAVE's message is missing", () => {
    expect(getCaveErrorMessage({ messages: [{ error: "No CAVE token stored." }] })).toBe(
      "No CAVE token stored.",
    );
  });
});
