import type { INotice } from "@airbrake/browser";
import {
  getPrefixedErrorMessage,
  moveOriginalErrorToNoticeErrors,
  ORIGINAL_ERROR_PARAM,
  setWarningTypeForWarnings,
} from "libs/airbrake_notice_helpers";
import { describe, expect, it } from "vitest";

const backtrace = [{ function: "f", file: "a.ts", line: 1, column: 2 }];

describe("getPrefixedErrorMessage", () => {
  it("should truncate the message used for grouping but keep the full message", () => {
    const error = new TypeError(`Failed to fetch - Url: https://example.org/${"a".repeat(200)}`);
    const { prefixedMessage, fullMessage } = getPrefixedErrorMessage("Prefix: ", error);

    expect(prefixedMessage).toBe(`Prefix: ${error.toString().slice(0, 80)}`);
    expect(fullMessage).toBe(error.toString());
  });

  it("should stringify non-errors", () => {
    const { prefixedMessage, fullMessage } = getPrefixedErrorMessage("Prefix: ", { a: 1 });

    expect(prefixedMessage).toBe('Prefix: {"a":1}');
    expect(fullMessage).toBe('{"a":1}');
  });
});

describe("moveOriginalErrorToNoticeErrors", () => {
  it("should move the original error from the params into an additional error", () => {
    const fullMessage = `TypeError: Failed to fetch - Url: https://example.org/${"a".repeat(200)}`;
    const notice: INotice = {
      errors: [{ type: "TypeError", message: "Prefix: TypeError: Failed", backtrace }],
      params: { [ORIGINAL_ERROR_PARAM]: fullMessage, other: 1 },
    };

    const result = moveOriginalErrorToNoticeErrors(notice);

    expect(result.params).toEqual({ other: 1 });
    expect(result.errors).toEqual([
      { type: "TypeError", message: "Prefix: TypeError: Failed", backtrace },
      { type: "OriginalError", message: fullMessage, backtrace },
    ]);
  });

  it("should not change the first error, which is used for grouping", () => {
    const fullMessage = `TypeError: ${"a".repeat(100)}`;
    const firstError = {
      type: "TypeError",
      message: `Prefix: ${fullMessage.slice(0, 80)}`,
      backtrace,
    };
    const notice: INotice = {
      errors: [firstError],
      params: { [ORIGINAL_ERROR_PARAM]: fullMessage },
    };

    const result = moveOriginalErrorToNoticeErrors(notice);

    expect(result.errors?.[0]).toEqual(firstError);
  });

  it("should not add an OriginalError if the message wasn't cut", () => {
    // The prefixed message differs from the original one, but contains it completely.
    const notice: INotice = {
      errors: [{ type: "TypeError", message: "Prefix: TypeError: short", backtrace }],
      params: { [ORIGINAL_ERROR_PARAM]: "TypeError: short", other: 1 },
    };

    const result = moveOriginalErrorToNoticeErrors(notice);

    expect(result.errors).toEqual([
      { type: "TypeError", message: "Prefix: TypeError: short", backtrace },
    ]);
    // The redundant param is removed nevertheless.
    expect(result.params).toEqual({ other: 1 });
  });

  it("should add an OriginalError only if the message is longer than the grouping limit", () => {
    const getErrorCount = (messageLength: number) => {
      const fullMessage = "a".repeat(messageLength);
      const notice: INotice = {
        errors: [{ type: "Error", message: `Prefix: ${fullMessage.slice(0, 80)}`, backtrace }],
        params: { [ORIGINAL_ERROR_PARAM]: fullMessage },
      };
      return moveOriginalErrorToNoticeErrors(notice).errors?.length;
    };

    expect(getErrorCount(80)).toBe(1);
    expect(getErrorCount(81)).toBe(2);
  });

  it("should leave notices without original error untouched", () => {
    const notice: INotice = {
      errors: [{ type: "Error", message: "a", backtrace }],
      params: { other: 1 },
    };

    expect(moveOriginalErrorToNoticeErrors(notice)).toEqual({
      errors: [{ type: "Error", message: "a", backtrace }],
      params: { other: 1 },
    });
  });
});

describe("setWarningTypeForWarnings", () => {
  const getResultingType = (type: string, severity: string) => {
    const notice: INotice = {
      errors: [{ type, message: "a", backtrace }],
      context: { severity },
    };
    return setWarningTypeForWarnings(notice).errors?.[0].type;
  };

  it("should replace the generic error type for warnings", () => {
    expect(getResultingType("Error", "warning")).toBe("Warning");
  });

  it("should keep specific error types for warnings", () => {
    expect(getResultingType("TypeError", "warning")).toBe("TypeError");
  });

  it("should keep the type for errors", () => {
    expect(getResultingType("Error", "error")).toBe("Error");
  });
});
