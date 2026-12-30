import { describe, expect, it } from "vitest";
import { PETS, type PetId } from "../../lib/xiumi-pet";
import { dice } from "../../test/seeded-random";
import { DOWN_MOST } from "./floor";
import { change, firstRoster, settle, type Roster } from "./roster";

const everyone = () => true;

describe("settle", () => {
  it("is the same while nothing changes", () => {
    const roster: Roster = { order: ["naixi", "xiumi"], up: true };
    expect(settle(roster, ["xiumi", "naixi"])).toBe(roster);
  });

  it("keeps who stays in order, and has a new one come in at the end", () => {
    expect(settle({ order: ["naixi", "xueli", "xiumi"], up: false }, ["xiumi", "guaiguai", "naixi"])).toEqual({ order: ["naixi", "xiumi", "guaiguai"], up: false });
  });

  it("has one upstairs as soon as there are more than fit below", () => {
    expect(settle({ order: ["naixi", "xueli", "xiumi"], up: false }, PETS).up).toBe(true);
    expect(settle({ order: ["xiumi"], up: true }, [])).toEqual({ order: [], up: false });
  });
});

it("starts with all that are chosen, in some order", () => {
  for (let seed = 1; seed < 20; seed++) expect([...firstRoster(PETS, dice(seed)).order].sort()).toEqual([...PETS].sort());
});

describe("change", () => {
  it("trades places with a neighbour that is free, and never with one that is not", () => {
    const roster: Roster = { order: PETS, up: true };
    expect(change(roster, 0, everyone, dice(3))).toEqual({ order: ["guaiguai", "xiumi", "xueli", "naixi"], up: true });
    expect(change(roster, 0, () => false, dice(3))).toBeUndefined();
    expect(change(roster, 3, () => false, dice(3))).toBeUndefined();
  });

  it("lets the last one take the stairs alone while there is room for it", () => {
    const pair: Roster = { order: ["xiumi", "naixi"], up: false };
    const up = change(pair, 1, () => false, dice(3));
    expect(up).toEqual({ order: ["xiumi", "naixi"], up: true });
    expect(change(up!, 1, () => false, dice(3))).toEqual(pair);
    expect(change(pair, 0, () => false, dice(3))).toBeUndefined();
  });

  it("brings each of them upstairs and down again in time, one at a time", () => {
    const random = dice(5);
    let roster = firstRoster(PETS, random);
    const above = new Set<PetId>();
    for (let i = 0; i < 200; i++) {
      roster = change(roster, Math.floor(random() * PETS.length), everyone, random) ?? roster;
      expect(roster.order.length - 1).toBeLessThanOrEqual(DOWN_MOST);
      above.add(roster.order[PETS.length - 1]);
    }
    expect(above.size).toBe(PETS.length);
  });
});
