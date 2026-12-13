import { describe, expect, it } from "vitest";
import { backupSelectColumns, insertStatement, insertionOrder, sequenceResets, sqlValue, sqlValueForColumn } from "../lib/backup";

describe("النسخة الاحتياطية", () => {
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
      + '"id", "depth", "details"::text AS "details", "tags"::text AS "tags", '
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

  it("projects JSON and JSONB even without date columns and preserves quoted identifiers", () => {
    expect(backupSelectColumns([
      { column_name: "id", data_type: "integer" },
      { column_name: 'detail"s', data_type: "jsonb" },
      { column_name: "original", data_type: "json" },
      { column_name: "tags", data_type: "ARRAY" },
    ])).toBe('"id", "detail""s"::text AS "detail""s", "original"::text AS "original", "tags"::text AS "tags"');
    expect(backupSelectColumns([
      { column_name: "id", data_type: "integer" },
      { column_name: "tags", data_type: "ARRAY" },
    ])).toBe('"id", "tags"::text AS "tags"');
  });

  it("preserves database JSON text, scalar strings, large numbers and JSON null versus SQL NULL", () => {
    for (const type of ["json", "jsonb"]) {
      expect(sqlValueForColumn('"O\'Brien"', type)).toBe(`'"O''Brien"'`);
      expect(sqlValueForColumn("9007199254740993", type)).toBe("'9007199254740993'");
      expect(sqlValueForColumn("null", type)).toBe("'null'");
      expect(sqlValueForColumn(null, type)).toBe("NULL");
    }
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

  it("rejects missing, undefined and inherited archive values instead of silently restoring NULL", () => {
    for (const row of [{ id: 1 }, { id: 1, note: undefined }, Object.assign(Object.create({ note: "inherited" }), { id: 1 })]) {
      expect(() => insertStatement("synthetic_archive", ["id", "note"], row))
        .toThrow("Backup row is missing a selected column");
    }
  });

  it("preserves PostgreSQL non-finite floating-point values instead of restoring NULL", () => {
    for (const type of ["real", "double precision"]) {
      expect(sqlValueForColumn(Number.NaN, type)).toBe("'NaN'");
      expect(sqlValueForColumn(Infinity, type)).toBe("'Infinity'");
      expect(sqlValueForColumn(-Infinity, type)).toBe("'-Infinity'");
      expect(sqlValueForColumn(null, type)).toBe("NULL");
      expect(sqlValueForColumn(1.25, type)).toBe("1.25");
      expect(insertStatement("synthetic_archive", ["value"], { value: Infinity }, new Map([["value", type]])))
        .toBe(`INSERT INTO synthetic_archive ("value") VALUES ('Infinity');`);
    }
  });

  it("preserves explicit NULL and escapes quoted projected column names", () => {
    expect(insertStatement("synthetic_archive", ["id", 'local"time'], { id: 1, 'local"time': null, omitted: "not exported" }))
      .toBe('INSERT INTO synthetic_archive ("id", "local""time") VALUES (1, NULL);');
  });

  it("escapes apostrophes in PostgreSQL array elements at the SQL literal layer", () => {
    expect(sqlValueForColumn(["O'Brien", "a,b", null, "NULL"], "ARRAY"))
      .toBe(`'{"O''Brien","a,b",NULL,"NULL"}'`);
    expect(insertStatement("synthetic_archive", ["tags"], { tags: ["O'Brien"] }, new Map([["tags", "ARRAY"]])))
      .toBe(`INSERT INTO synthetic_archive ("tags") VALUES ('{"O''Brien"}');`);
  });

  it("preserves native PostgreSQL array bounds and multidimensional text", () => {
    expect(sqlValueForColumn("[0:1]={a,b}", "ARRAY")).toBe("'[0:1]={a,b}'");
    expect(sqlValueForColumn("{{a,b},{c,NULL}}", "ARRAY")).toBe("'{{a,b},{c,NULL}}'");
    expect(sqlValueForColumn("{O'Brien}", "ARRAY")).toBe("'{O''Brien}'");
    expect(sqlValueForColumn(null, "ARRAY")).toBe("NULL");
    expect(() => sqlValueForColumn(42, "ARRAY")).toThrow("Invalid backup array value");
  });

  it("يعيد ضبط العدّادات — وإلا اصطدمت أول فاتورة جديدة برقم موجود", () => {
    const [reset] = sequenceResets(["invoices"]);
    expect(reset).toContain("pg_get_serial_sequence('invoices', 'id')");
    expect(reset).toContain("MAX(id)");
  });
});
