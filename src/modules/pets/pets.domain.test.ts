import { describe, expect, it } from "vitest";
import {
  ageGroupOf,
  ageGroupRange,
  isLegalTransition,
  PUBLIC_LIST_STATUSES,
} from "./pets.domain.js";
import type { PetStatus } from "#contracts";

describe("ageGroupRange", () => {
  it.each([
    ["baby", [0, 5]],
    ["young", [6, 23]],
    ["adult", [24, 95]],
    ["senior", [96, 360]],
  ] as const)("%s -> %j", (group, expected) => {
    expect(ageGroupRange(group)).toEqual(expected);
  });
});

describe("ageGroupOf", () => {
  it.each([
    [0, "baby"],
    [5, "baby"],
    [6, "young"],
    [23, "young"],
    [24, "adult"],
    [95, "adult"],
    [96, "senior"],
    [360, "senior"],
  ] as const)("%i months -> %s", (ageMonths, expected) => {
    expect(ageGroupOf(ageMonths)).toBe(expected);
  });

  it("clamps values outside the catalogue to the nearest bucket", () => {
    expect(ageGroupOf(-1)).toBe("baby");
    expect(ageGroupOf(361)).toBe("senior");
  });

  it("round-trips with ageGroupRange at both ends of every bucket", () => {
    for (const group of ["baby", "young", "adult", "senior"] as const) {
      const [lo, hi] = ageGroupRange(group);
      expect(ageGroupOf(lo)).toBe(group);
      expect(ageGroupOf(hi)).toBe(group);
    }
  });
});

describe("isLegalTransition", () => {
  const LEGAL: Array<[PetStatus, PetStatus]> = [
    ["available", "reserved"],
    ["available", "adopted"],
    ["available", "withdrawn"],
    ["reserved", "available"],
    ["reserved", "adopted"],
    ["reserved", "withdrawn"],
    ["adopted", "withdrawn"],
    ["withdrawn", "available"],
  ];

  const ILLEGAL: Array<[PetStatus, PetStatus]> = [
    ["available", "available"],
    ["adopted", "available"],
    ["adopted", "reserved"],
    ["adopted", "adopted"],
    ["withdrawn", "reserved"],
    ["withdrawn", "adopted"],
    ["withdrawn", "withdrawn"],
  ];

  it.each(LEGAL)("%s -> %s is legal", (from, to) => {
    expect(isLegalTransition(from, to)).toBe(true);
  });

  it.each(ILLEGAL)("%s -> %s is illegal", (from, to) => {
    expect(isLegalTransition(from, to)).toBe(false);
  });
});

describe("PUBLIC_LIST_STATUSES", () => {
  it("is exactly available and reserved (R-1)", () => {
    expect(PUBLIC_LIST_STATUSES).toEqual(["available", "reserved"]);
  });
});
