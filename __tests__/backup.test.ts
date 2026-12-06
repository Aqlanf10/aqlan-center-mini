import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { backupSelectColumns, insertStatement, insertionOrder, legacyPreparedNumberingBackupColumns, sequenceResets, sqlValue, sqlValueForColumn } from "../lib/backup";

describe("النسخة الاحتياطية", () => {
  it("emits an 0080-compatible legacy INSERT after preparing empty numbering fields", () => {
    const columns = ["singleton", "minimum_next", "version", "prefix", "first_number"];
    const row = { singleton: true, minimum_next: 7430, version: 4, prefix: null, first_number: null };
    const projected = legacyPreparedNumberingBackupColumns(columns, row);
    const statement = insertStatement("patient_numbering_policy", projected, row);
    expect(statement).toBe('INSERT INTO patient_numbering_policy ("singleton", "minimum_next", "version") VALUES (TRUE, 7430, 4);');
    expect(columns).toHaveLength(5);
  });

  it("restores both the original and the prepared legacy snapshot to the original database shape", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE TABLE patient_numbering_policy (singleton boolean PRIMARY KEY CHECK (singleton), minimum_next bigint NOT NULL, version bigint NOT NULL)");
      const columns = ["singleton", "minimum_next", "version"];
      const row = { singleton: true, minimum_next: 7430, version: 4, prefix: null, first_number: null };
      const before = insertStatement("patient_numbering_policy", columns, row);
      const projected = legacyPreparedNumberingBackupColumns([...columns, "prefix", "first_number"], row);
      const after = insertStatement("patient_numbering_policy", projected, row);
      for (const statement of [before, after]) {
        await db.exec("BEGIN");
        await db.exec(statement);
        const { rows } = await db.query("SELECT singleton, minimum_next::int AS minimum_next, version::int AS version FROM patient_numbering_policy");
        expect(rows).toEqual([{ singleton: true, minimum_next: 7430, version: 4 }]);
        await db.exec("ROLLBACK");
      }
    } finally {
      await db.close();
    }
  });

  it("never silently discards a stored choice or accepts a partial legacy shape", () => {
    const columns = ["singleton", "minimum_next", "version", "prefix", "first_number"];
    const row = { singleton: true, minimum_next: 7430, version: 4, prefix: null, first_number: null };
    expect(() => legacyPreparedNumberingBackupColumns(columns, { ...row, prefix: "A", first_number: "1" })).toThrow(/not empty/);
    expect(() => legacyPreparedNumberingBackupColumns(columns, { ...row, first_number: "1" })).toThrow(/not empty/);
    expect(() => legacyPreparedNumberingBackupColumns(columns.slice(0, -1), row)).toThrow(/incomplete/);
  });

  it("preserves the exact bigint high-water and version in a prepared legacy backup", async () => {
    // PostgreSQL bigint values may be returned as strings: never coerce to JS Number.
    const columns = ["singleton", "minimum_next", "version", "prefix", "first_number"];
    const row = Object.freeze({ singleton: true, minimum_next: "9007199254740993", version: "9007199254740995", prefix: null, first_number: null });
    const projected = legacyPreparedNumberingBackupColumns(columns, row);
    const db = new PGlite();
    try {
      await db.exec("CREATE TABLE patient_numbering_policy (singleton boolean PRIMARY KEY CHECK (singleton), minimum_next bigint NOT NULL, version bigint NOT NULL)");
      await db.exec(insertStatement("patient_numbering_policy", projected, row));
      const { rows } = await db.query("SELECT minimum_next::text AS minimum_next, version::text AS version FROM patient_numbering_policy");
      expect(rows).toEqual([{ minimum_next: row.minimum_next, version: row.version }]);
      expect(columns).toEqual(["singleton", "minimum_next", "version", "prefix", "first_number"]);
    } finally {
      await db.close();
    }
  });

  it("rejects a missing own field rather than treating it as an empty legacy choice", () => {
    const columns = ["singleton", "minimum_next", "version", "prefix", "first_number"];
    const row = { singleton: true, minimum_next: 7430, version: 4, prefix: null };
    expect(() => legacyPreparedNumberingBackupColumns(columns, row)).toThrow(/incomplete/);
    expect(() => legacyPreparedNumberingBackupColumns(columns, { ...row, first_number: undefined })).toThrow(/not empty/);
  });

  it("projects scalar dates and timestamps as PostgreSQL ISO text before driver decoding", () => {
    expect(backupSelectColumns([
      { column_name: "recorded_at", data_type: "timestamp with time zone" },
      { column_name: 'local"time', data_type: "timestamp without time zone" },
      { column_name: "id", data_type: "integer" },
      { column_name: "depth", data_type: "numeric" },
      { column_name: "details", data_type: "jsonb" },
      { column_name: "tags", data_type: "ARRAY" },
      { column_name: "day", data_type: "date" },
    ])).toBe('(pg_catalog.to_json("recorded_at") #>> \'{}\') AS "recorded_at", '
      + '(pg_catalog.to_json("local""time") #>> \'{}\') AS "local""time", '
      + '"id", "depth", "details", "tags", '
      + '(pg_catalog.to_json("day") #>> \'{}\') AS "day"');
  });

  it("projects DATE even when the table has no timestamp columns", () => {
    expect(backupSelectColumns([
      { column_name: "id", data_type: "integer" },
      { column_name: 'hire"date', data_type: "date" },
    ])).toBe('"id", (pg_catalog.to_json("hire""date") #>> \'{}\') AS "hire""date"');
  });

  it("serializes calendar dates, infinity and SQL NULL without Date conversion", () => {
    for (const value of ["2020-01-01", "2028-02-29", "0099-12-31", "infinity", "-infinity"]) {
      expect(sqlValueForColumn(value, "date")).toBe(`'${value}'`);
    }
    expect(sqlValueForColumn(null, "date")).toBe("NULL");
  });

  it("serializes exact timestamp text and SQL NULL without Date conversion", () => {
    const value = "2001-02-03T04:05:06.123456+05:45";
    expect(sqlValueForColumn(value, "timestamp with time zone")).toBe(`'${value}'`);
    expect(sqlValueForColumn(null, "timestamp with time zone")).toBe("NULL");
    expect(sqlValueForColumn("infinity", "timestamp without time zone")).toBe("'infinity'");
  });

  it("leaves the existing selection unchanged for tables without scalar dates or timestamps", () => {
    expect(backupSelectColumns([
      { column_name: "id", data_type: "integer" },
      { column_name: "details", data_type: "jsonb" },
      { column_name: "tags", data_type: "ARRAY" },
    ])).toBe("*");
  });

  it("يرتّب الجداول: المرجوع إليه قبل من يشير إليه", () => {
    const order = insertionOrder([
      { table: "payments", dependsOn: ["patients", "invoices"] },
      { table: "invoices", dependsOn: ["patients"] },
      { table: "patients", dependsOn: [] },
    ]);
    expect(order.indexOf("patients")).toBeLessThan(order.indexOf("invoices"));
    expect(order.indexOf("invoices")).toBeLessThan(order.indexOf("payments"));
  });

  it("يتجاهل مرجعًا إلى جدول غير مُصدَّر بدل أن يعلّق الترتيب", () => {
    const order = insertionOrder([
      { table: "a", dependsOn: ["جدول_غير_موجود"] },
      { table: "b", dependsOn: ["a"] },
    ]);
    expect(order).toEqual(["a", "b"]);
  });

  it("يكسر الدورة بدل الدوران إلى الأبد", () => {
    const order = insertionOrder([
      { table: "a", dependsOn: ["b"] },
      { table: "b", dependsOn: ["a"] },
    ]);
    expect(order.sort()).toEqual(["a", "b"]);
  });

  it("لا يوقفه المرجع الذاتي", () => {
    const order = insertionOrder([{ table: "a", dependsOn: ["a"] }]);
    expect(order).toEqual(["a"]);
  });

  it("يضعّف الفاصلة العليا في الأسماء العربية", () => {
    // اسمٌ فيه فاصلة عليا كان يكسر ملف النسخة كله فيصير غير قابل للاستعادة.
    expect(sqlValue("عبدالله'")).toBe("'عبدالله'''");
    expect(sqlValue("د. عقلان")).toBe("'د. عقلان'");
  });

  it("يكتب القيم الفارغة والمنطقية والأرقام كما هي لا كنصوص", () => {
    expect(sqlValue(null)).toBe("NULL");
    expect(sqlValue(undefined)).toBe("NULL");
    expect(sqlValue(true)).toBe("TRUE");
    expect(sqlValue(12500)).toBe("12500");
    expect(sqlValue(Number.NaN)).toBe("NULL");
  });

  it("يكتب التاريخ بصيغة قابلة للقراءة في أي منطقة زمنية", () => {
    expect(sqlValue(new Date("2026-08-28T01:30:00.000Z"))).toBe("'2026-08-28T01:30:00.000Z'");
  });

  it("يبني جملة إدراج بأعمدة مقتبسة", () => {
    expect(insertStatement("patients", ["id", "full_name"], { id: 3, full_name: "سعيد" }))
      .toBe(`INSERT INTO patients ("id", "full_name") VALUES (3, 'سعيد');`);
  });

  it("يعيد ضبط العدّادات — وإلا اصطدمت أول فاتورة جديدة برقم موجود", () => {
    const [reset] = sequenceResets(["invoices"]);
    expect(reset).toContain("pg_get_serial_sequence('invoices', 'id')");
    expect(reset).toContain("MAX(id)");
  });
});
