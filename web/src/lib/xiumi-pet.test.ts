// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chosenPets, petMood, PETS, setXiumiPetInHeader, setXiumiPetShown, stretchesAfter, togglePet, XIUMI_PET_HEADER_KEY, XIUMI_PET_KEY, XIUMI_PETS_KEY, xiumiPetInHeader, xiumiPetShown } from "./xiumi-pet";

beforeEach(() => {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  setXiumiPetShown(true);
});
afterEach(() => vi.restoreAllMocks());

describe("petMood", () => {
  it.each([
    [{ working: false, stretching: false, looking: false }, "play"],
    [{ working: false, stretching: false, looking: true }, "sit"],
    [{ working: false, stretching: true, looking: false }, "stretch"],
    [{ working: false, stretching: true, looking: true }, "stretch"],
    [{ working: true, stretching: false, looking: false }, "work"],
    [{ working: true, stretching: false, looking: true }, "work"],
    [{ working: true, stretching: true, looking: true }, "work"],
  ] as const)("%o → %s", (state, mood) => {
    expect(petMood(state)).toBe(mood);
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

describe("the choice to show pets", () => {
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

describe("the page's header", () => {
  const told = () => window.dispatchEvent(new StorageEvent("storage", { key: XIUMI_PET_HEADER_KEY }));

  it("has none of them until that is turned on, and stores only that", () => {
    expect(xiumiPetInHeader()).toBe(false);
    setXiumiPetInHeader(true);
    expect([xiumiPetInHeader(), localStorage.getItem(XIUMI_PET_HEADER_KEY)]).toEqual([true, "on"]);
    setXiumiPetInHeader(false);
    expect([xiumiPetInHeader(), localStorage.getItem(XIUMI_PET_HEADER_KEY)]).toEqual([false, null]);
  });

  it.each(["", "off", "1", "true", "ON"])("has none when %o is stored", (text) => {
    localStorage.setItem(XIUMI_PET_HEADER_KEY, text);
    expect(xiumiPetInHeader()).toBe(false);
  });

  it("follows another tab, both ways, and is a choice of its own", () => {
    localStorage.setItem(XIUMI_PET_HEADER_KEY, "on");
    told();
    expect([xiumiPetInHeader(), xiumiPetShown(), localStorage.getItem(XIUMI_PET_KEY)]).toEqual([true, true, null]);
    localStorage.removeItem(XIUMI_PET_HEADER_KEY);
    told();
    expect(xiumiPetInHeader()).toBe(false);
  });

  it("holds for the page when the browser stores nothing, until another tab says otherwise", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    setXiumiPetInHeader(true);
    window.dispatchEvent(new StorageEvent("storage", { key: XIUMI_PET_KEY }));
    expect(xiumiPetInHeader()).toBe(true);
    told();
    expect(xiumiPetInHeader()).toBe(false);
  });

  it.each(["setItem", "removeItem"] as const)("can be turned off and on over what is stored when %s fails", (broken) => {
    const stored = broken === "removeItem" ? "on" : null;
    if (stored) localStorage.setItem(XIUMI_PET_HEADER_KEY, stored);
    vi.spyOn(Storage.prototype, broken).mockImplementation(() => { throw new Error("denied"); });
    for (const shown of [false, true, false]) {
      setXiumiPetInHeader(shown);
      expect(xiumiPetInHeader()).toBe(shown);
    }
  });

  it("holds the choice for the page when the storage cannot be read either", () => {
    for (const broken of ["getItem", "setItem", "removeItem"] as const) vi.spyOn(Storage.prototype, broken).mockImplementation(() => { throw new Error("denied"); });
    expect(xiumiPetInHeader()).toBe(false);
    setXiumiPetInHeader(true);
    expect(xiumiPetInHeader()).toBe(true);
    setXiumiPetInHeader(false);
    expect(xiumiPetInHeader()).toBe(false);
  });
});

describe("the choice of pets", () => {
  const told = (key: string | null) => window.dispatchEvent(new StorageEvent("storage", { key }));

  it("is all four until one is taken away, and stores nothing for all four", () => {
    expect(chosenPets()).toEqual(["xiumi", "guaiguai", "xueli", "naixi"]);
    expect(localStorage.getItem(XIUMI_PETS_KEY)).toBeNull();
    togglePet("guaiguai");
    expect(chosenPets()).toEqual(["xiumi", "xueli", "naixi"]);
    expect(localStorage.getItem(XIUMI_PETS_KEY)).toBe('["xiumi","xueli","naixi"]');
    togglePet("guaiguai");
    expect(chosenPets()).toEqual(PETS);
    expect(localStorage.getItem(XIUMI_PETS_KEY)).toBeNull();
  });

  it("leaves what was stored before there were four as it was", () => {
    localStorage.setItem(XIUMI_PET_KEY, "off");
    told(XIUMI_PET_KEY);
    expect(xiumiPetShown()).toBe(false);
    setXiumiPetShown(true);
    expect(chosenPets()).toEqual(PETS);
    togglePet("naixi");
    expect(localStorage.getItem(XIUMI_PET_KEY)).toBeNull();
  });

  it("turns the pets off with the last one, which is back when they are turned on", () => {
    (["xiumi", "guaiguai", "naixi"] as const).forEach(togglePet);
    expect(chosenPets()).toEqual(["xueli"]);
    expect(xiumiPetShown()).toBe(true);
    togglePet("xueli");
    expect(xiumiPetShown()).toBe(false);
    expect(localStorage.getItem(XIUMI_PET_KEY)).toBe("off");
    setXiumiPetShown(true);
    expect(chosenPets()).toEqual(["xueli"]);
  });

  it("follows another tab, and gives the same list until it changes", () => {
    const all = chosenPets();
    expect(chosenPets()).toBe(all);
    localStorage.setItem(XIUMI_PETS_KEY, '["naixi","xiumi"]');
    told(XIUMI_PETS_KEY);
    expect(chosenPets()).toEqual(["xiumi", "naixi"]);
    expect(chosenPets()).toBe(chosenPets());
    localStorage.clear();
    told(null);
    expect(chosenPets()).toEqual(PETS);
  });

  it.each(["", "null", "{}", "[]", '["rex"]', "[1", '"xiumi"'])("is all four when %o is stored", (text) => {
    localStorage.setItem(XIUMI_PETS_KEY, text);
    expect(chosenPets()).toEqual(PETS);
  });

  it("drops a pet it does not know", () => {
    localStorage.setItem(XIUMI_PETS_KEY, '["rex","xueli"]');
    expect(chosenPets()).toEqual(["xueli"]);
  });

  it("holds for the page when the browser stores nothing", () => {
    const full = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    togglePet("xiumi");
    expect(chosenPets()).toEqual(["guaiguai", "xueli", "naixi"]);
    togglePet("naixi");
    expect(chosenPets()).toEqual(["guaiguai", "xueli"]);
    full.mockRestore();
    togglePet("naixi");
    expect(localStorage.getItem(XIUMI_PETS_KEY)).toBe('["guaiguai","xueli","naixi"]');
  });
});
