import { createTestKeystrokes } from "@rwh/keystrokes";
import { KEY_REMAP, normalizeDigitKeyEvent } from "libs/keystrokes_options";
import { describe, expect, it, vi } from "vitest";

// Guards the fix for the bug where every single-key shortcut (1, 2, 3, b, j, ...)
// stopped working for the rest of the session after typing a shifted punctuation
// character into any text field.
//
// The fix lives in the scalableminds fork of @rwh/keystrokes.
describe("keystrokes key state", () => {
  // Mirrors what the browser bindings pass: `identity` is the physical key
  // (event.code) and `key` is the label, which depends on modifier state.
  const ev = (key: string, code: string) => ({ key, aliases: [`@${code}`], identity: code }) as any;

  it("does not strand a key whose label differs between keydown and keyup", () => {
    const keystrokes = createTestKeystrokes({ keyRemap: KEY_REMAP });
    const branchPointHandler = vi.fn();
    keystrokes.bindKeyCombo("b", { onPressed: branchPointHandler });

    // Typing "?" and letting go of shift before the slash key: the keydown reports
    // "?" while the keyup reports "/".
    keystrokes.press(ev("shift", "ShiftLeft"));
    keystrokes.press(ev("?", "Slash"));
    keystrokes.release(ev("shift", "ShiftLeft"));
    keystrokes.release(ev("/", "Slash"));

    // A stranded key would stay in this list forever.
    expect(keystrokes.pressedKeys).toEqual([]);

    keystrokes.press(ev("b", "KeyB"));
    expect(branchPointHandler).toHaveBeenCalledTimes(1);
  });

  // https://github.com/scalableminds/webknossos/issues/10456
  describe("shortcuts held at the same time", () => {
    const codes: Record<string, string> = {
      d: "KeyD",
      f: "KeyF",
      arrowleft: "ArrowLeft",
      arrowup: "ArrowUp",
      shift: "ShiftLeft",
    };

    // Plays `+key` (press), `-key` (release) and `*key` (key repeat of a held key)
    // and returns the handlers that fired, in order.
    const bindShortcuts = (combos: string[]) => {
      const keystrokes = createTestKeystrokes({ keyRemap: KEY_REMAP });
      const fired: string[] = [];
      for (const combo of combos) {
        keystrokes.bindKeyCombo(combo, {
          onPressed: () => fired.push(`+${combo}`),
          onReleased: () => fired.push(`-${combo}`),
        });
      }
      return (...steps: string[]) => {
        for (const step of steps) {
          const key = step.slice(1);
          if (step[0] === "-") keystrokes.release(ev(key, codes[key]));
          else keystrokes.press(ev(key, codes[key]));
        }
        return fired;
      };
    };
    const movementShortcuts = ["d", "f", "arrowleft", "arrowup", "shift + f"];

    it("moves along z and within the plane at the same time", () => {
      expect(bindShortcuts(movementShortcuts)("+d", "+arrowleft", "-arrowleft", "-d")).toEqual([
        "+d",
        "+arrowleft",
        "-arrowleft",
        "-d",
      ]);
      expect(bindShortcuts(movementShortcuts)("+arrowleft", "+d", "-arrowleft", "-d")).toEqual([
        "+arrowleft",
        "+d",
        "-arrowleft",
        "-d",
      ]);
    });

    it("moves diagonally within the plane", () => {
      expect(
        bindShortcuts(movementShortcuts)("+arrowleft", "+arrowup", "-arrowup", "-arrowleft"),
      ).toEqual(["+arrowleft", "+arrowup", "-arrowup", "-arrowleft"]);
    });

    it("prefers the shortcut with the modifier over the plain key", () => {
      expect(bindShortcuts(movementShortcuts)("+shift", "+f", "-f", "-shift")).toEqual([
        "+shift + f",
        "-shift + f",
      ]);
    });

    // A movement loop that never gets its release keeps moving the viewport.
    it("releases a held key whose repeats went to a shortcut with a modifier", () => {
      expect(bindShortcuts(movementShortcuts)("+f", "+shift", "*f", "-f", "-shift")).toEqual([
        "+f",
        "+shift + f",
        "-f",
        "-shift + f",
      ]);
    });
  });

  it("exposes releaseAllKeys so held state can be recovered", () => {
    const keystrokes = createTestKeystrokes({ keyRemap: KEY_REMAP });

    keystrokes.press(ev("b", "KeyB"));
    expect(keystrokes.pressedKeys).toEqual(["b"]);

    keystrokes.releaseAllKeys();
    expect(keystrokes.pressedKeys).toEqual([]);
  });
});

describe("normalizeDigitKeyEvent", () => {
  // Digits are normalized so that "shift + 2" still matches the binding "2".
  // This is about matching only; keeping keydown and keyup consistent is handled
  // by the library tracking keys via `identity`.
  it("reports the digit regardless of the modifiers held", () => {
    const digitEvent = (key: string) => ({ key, originalEvent: { code: "Digit3" } }) as any;

    expect(normalizeDigitKeyEvent(digitEvent("3")).key).toBe("3");
    expect(normalizeDigitKeyEvent(digitEvent("§")).key).toBe("3");
  });

  it("leaves non-digit keys untouched", () => {
    const event = { key: "?", originalEvent: { code: "Slash" } } as any;
    expect(normalizeDigitKeyEvent(event).key).toBe("?");
  });
});
