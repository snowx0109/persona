// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { petPose, setXiumiPetShown, stretchesAfter, XIUMI_PET_KEY, xiumiPetShown } from "./xiumi-pet";

beforeEach(() => {
  localStorage.clear();
  setXiumiPetShown(true);
});
afterEach(() => vi.restoreAllMocks());

describe("petPose", () => {
  it.each([
    [{ working: false, stretching: false, needsYou: false }, "sleep"],
    [{ working: false, stretching: false, needsYou: true }, "sit"],
    [{ working: false, stretching: true, needsYou: false }, "stretch"],
    [{ working: false, stretching: true, needsYou: true }, "stretch"],
    [{ working: true, stretching: false, needsYou: false }, "work"],
    [{ working: true, stretching: false, needsYou: true }, "work"],
    [{ working: true, stretching: true, needsYou: true }, "work"],
  ] as const)("%o → %s", (mood, pose) => {
    expect(petPose(mood)).toBe(pose);
  });
});

describe("stretchesAfter", () => {
  const busy = { chat: "a", working: true, replied: false };
  it.each([
    ["the reply is done", busy, { chat: "a", working: false, replied: true }, true],
    ["the turn failed, was stopped or asks", busy, { chat: "a", working: false, replied: false }, false],
    ["another chat is shown", busy, { chat: "b", working: false, replied: true }, false],
    ["the turn goes on", busy, busy, false],
    ["nothing ran", { chat: "a", working: false, replied: true }, { chat: "a", working: false, replied: true }, false],
  ])("%s", (_, was, now, stretches) => {
    expect(stretchesAfter(was, now)).toBe(stretches);
  });
});

describe("the choice to show the cat", () => {
  it("is on by default, and only off is stored", () => {
    expect(xiumiPetShown()).toBe(true);
    expect(localStorage.getItem(XIUMI_PET_KEY)).toBeNull();
    setXiumiPetShown(false);
    expect(xiumiPetShown()).toBe(false);
    expect(localStorage.getItem(XIUMI_PET_KEY)).toBe("off");
    setXiumiPetShown(true);
    expect(xiumiPetShown()).toBe(true);
    expect(localStorage.getItem(XIUMI_PET_KEY)).toBeNull();
  });

  it("follows another tab, both ways", () => {
    setXiumiPetShown(false);
    localStorage.removeItem(XIUMI_PET_KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: XIUMI_PET_KEY }));
    expect(xiumiPetShown()).toBe(true);
    localStorage.setItem(XIUMI_PET_KEY, "off");
    window.dispatchEvent(new StorageEvent("storage", { key: XIUMI_PET_KEY }));
    expect(xiumiPetShown()).toBe(false);
  });

  it("holds for the page when the browser stores nothing", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    setXiumiPetShown(false);
    expect(xiumiPetShown()).toBe(false);
  });
});
