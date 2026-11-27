import { describe, expect, it } from "vitest";
import { formatItalianDate, longItalianDate, maskDigits, monthGrid, parseItalianDate, shiftDays, shiftMonths, todayIso, weekdayOf } from "./dates";

const today = "2026-11-10";
const parse = (text: string, yearOptional = false) => parseItalianDate(text, { today, yearOptional });

describe("parseItalianDate", () => {
  it("reads day, month and year with any usual separator", () => {
    expect(parse("5/11/26")).toBe("2026-11-05");
    expect(parse("05-11-2026")).toBe("2026-11-05");
    expect(parse("5.11.2026")).toBe("2026-11-05");
    expect(parse(" 5 11 2026 ")).toBe("2026-11-05");
    expect(parse("5 / 11 / 2026")).toBe("2026-11-05");
    expect(parse("2026-11-05")).toBe("2026-11-05");
    expect(parse("31/12/1999")).toBe("1999-12-31");
  });

  it("puts a two-digit year in the nearest sensible century", () => {
    expect(parse("1/1/00")).toBe("2000-01-01");
    expect(parse("1/1/46")).toBe("2046-01-01");
    expect(parse("1/1/47")).toBe("1947-01-01");
    expect(parse("1/1/98")).toBe("1998-01-01");
  });

  it("knows oggi, ieri and domani", () => {
    expect(parse("oggi")).toBe("2026-11-10");
    expect(parse("Ieri ")).toBe("2026-11-09");
    expect(parse("DOMANI")).toBe("2026-11-11");
    expect(parseItalianDate("ieri", { today: "2026-03-01" })).toBe("2026-02-28");
  });

  it("gives an empty value for an empty field", () => {
    expect(parse("")).toBe("");
    expect(parse("   ")).toBe("");
  });

  it("takes the year as optional only when asked", () => {
    expect(parse("5/11")).toBeNull();
    expect(parse("5/11", true)).toBe("2026-11-05");
  });

  it("refuses what is not a date", () => {
    for (const text of ["31/2/2026", "29/2/2026", "0/1/2026", "1/13/2026", "32/1/2026", "5/11/202", "5/11/2", "abc", "5", "5/11/", "11/5/26/1", "1/1/1899", "1/1/2101", "2026-13-01", "5//11/2026"])
      expect(parse(text), text).toBeNull();
    expect(parse("29/2/2028")).toBe("2028-02-29");
  });

  it("is the month second, never first", () => {
    expect(parse("3/4/2026")).toBe("2026-04-03");
    expect(parse("13/4/2026")).toBe("2026-04-13");
    expect(parse("4/13/2026")).toBeNull();
  });
});

describe("formatting", () => {
  it("writes gg/mm/aaaa", () => {
    expect(formatItalianDate("2026-11-05")).toBe("05/11/2026");
    expect(formatItalianDate("")).toBe("");
    expect(formatItalianDate("2026-02-31")).toBe("");
    expect(formatItalianDate("2026-11-05T10:00:00")).toBe("");
  });

  it("round-trips with the parser", () => {
    for (const iso of ["2026-01-01", "2024-02-29", "1999-12-31"]) expect(parse(formatItalianDate(iso))).toBe(iso);
  });

  it("writes the long form", () => {
    expect(longItalianDate("2026-11-05")).toBe("giovedì 5 novembre 2026");
    expect(longItalianDate("2026-11-01")).toBe("domenica 1 novembre 2026");
  });

  it("reads today from the local clock", () => {
    expect(todayIso(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("moving through the calendar", () => {
  it("shifts by days across months and years", () => {
    expect(shiftDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(shiftDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftDays("2026-11-05", 7)).toBe("2026-11-12");
    expect(shiftDays("2100-12-31", 1)).toBe("");
    expect(shiftDays("boh", 1)).toBe("");
  });

  it("shifts by months, staying inside the shorter month", () => {
    expect(shiftMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(shiftMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(shiftMonths("2026-01-15", -1)).toBe("2025-12-15");
  });

  it("starts the week on Monday", () => {
    expect(weekdayOf("2026-11-09")).toBe(0);
    expect(weekdayOf("2026-11-01")).toBe(6);
    const grid = monthGrid(2026, 11);
    expect(grid[0]).toEqual(["", "", "", "", "", "", "2026-11-01"]);
    expect(grid[grid.length - 1]).toEqual(["2026-11-30", "", "", "", "", "", ""]);
    expect(grid.every((row) => row.length === 7)).toBe(true);
    expect(grid.flat().filter(Boolean)).toHaveLength(30);
  });
});

import { dateTimeLabel, shortItalianDate } from "./dates";

describe("le due forme scritte", () => {
  it("«7 nov 2026» per elenchi e intestazioni, senza Intl", () => {
    expect(shortItalianDate("2026-11-07")).toBe("7 nov 2026");
    expect(shortItalianDate("2026-01-31")).toBe("31 gen 2026");
    expect(shortItalianDate("")).toBe("");
    expect(shortItalianDate("presto")).toBe("presto");
  });
  it("da un istante del motore prende il giorno e l'ora del computer", () => {
    const local = new Date(2026, 10, 7, 14, 5, 9);
    expect(shortItalianDate(local.toISOString())).toBe("7 nov 2026");
    expect(dateTimeLabel(local.toISOString())).toBe("7 nov 2026, 14:05");
    expect(dateTimeLabel("2026-11-07")).toBe("7 nov 2026");
    expect(dateTimeLabel("")).toBe("");
  });
});

describe("maskDigits (come il DateField della suite)", () => {
  it("mette le barre mentre si scrivono le cifre", () => {
    expect(maskDigits("2311")).toBe("23/11/");
    expect(maskDigits("23112026")).toBe("23/11/2026");
    expect(maskDigits("23")).toBe("23/");
    expect(maskDigits("23", false)).toBe("23");
    expect(maskDigits("1/")).toBe("01/");
    expect(maskDigits("05/11//")).toBe("05/11/");
  });
  it("lascia com'è ciò che non è fatto di cifre e barre", () => {
    expect(maskDigits("oggi")).toBe("oggi");
    expect(maskDigits("5.11.2026")).toBe("5.11.2026");
    expect(maskDigits("")).toBe("");
  });
  it("le stesse cifre danno lo stesso giorno", () => {
    expect(parseItalianDate(maskDigits("16102026"))).toBe("2026-10-16");
  });
});
