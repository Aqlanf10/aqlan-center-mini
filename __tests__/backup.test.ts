import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { backupSelectColumns, insertStatement, insertionOrder, sequenceResets, sqlValue, sqlValueForColumn } from "../lib/backup";

describe("النسخة الاحتياطية", () => {

  it("round-trips text arrays containing SQL quotes, array escapes and nulls", async () => {
    const db = new PGlite();
    try {
      const values = ["O'Brien", "a\"b", "a\\b", "a,b", "NULL", "", null, "نص تجريبي'"];
      await db.exec("CREATE TABLE synthetic_backup_array (tags text[])");
      await db.exec(insertStatement("synthetic_backup_array", ["tags"], { tags: values }, new Map([["tags", "ARRAY"]])));
      const { rows } = await db.query("SELECT tags FROM synthetic_backup_array");
      expect(rows).toEqual([{ tags: values }]);
    } finally {
      await db.close();
    }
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

  it("leaves the existing selection unchanged for scalar tables", () => {
    expect(backupSelectColumns([
      { column_name: "id", data_type: "integer" },
      { column_name: "label", data_type: "text" },
    ])).toBe("*");
  });

  it("round-trips native array text with non-default bounds and dimensions", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE TABLE synthetic_array_source (id integer, tags text[]); CREATE TABLE synthetic_array_target (LIKE synthetic_array_source)");
      const values = [null, "{}", "[0:1][2:3]={{\"O'Brien\",NULL},{\"NULL\",\"a,b\"}}"];
      for (const [index, value] of values.entries()) {
        await db.query("INSERT INTO synthetic_array_source VALUES ($1, $2::text[])", [index + 1, value]);
      }
      const columns = [{ column_name: "id", data_type: "integer" }, { column_name: "tags", data_type: "ARRAY" }];
      const projection = backupSelectColumns(columns);
      expect(projection).toBe('"id", "tags"::text AS "tags"');
      const { rows } = await db.query<Record<string, unknown>>(`SELECT ${projection} FROM synthetic_array_source ORDER BY id`);
      const types = new Map(columns.map(c => [c.column_name, c.data_type]));
      for (const row of rows) await db.exec(insertStatement("synthetic_array_target", ["id", "tags"], row, types));
      const restored = await db.query(`SELECT ${projection} FROM synthetic_array_target ORDER BY id`);
      expect(restored.rows).toEqual(rows);
      expect(rows[2].tags).toContain("[0:1][2:3]=");
    } finally {
      await db.close();
    }
  });

  it("round-trips JSON scalar strings, JSON null, SQL NULL and exact large numbers", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE TABLE synthetic_json_source (id integer, data json, details jsonb); CREATE TABLE synthetic_json_target (LIKE synthetic_json_source)");
      const values = [
        null,
        "null",
        JSON.stringify("نص تجريبي O'Brien"),
        JSON.stringify("null"),
        '{"number":9007199254740993,"text":"synthetic"}',
        '[true,9007199254740993,null]',
      ];
      for (const [index, value] of values.entries()) {
        await db.query("INSERT INTO synthetic_json_source VALUES ($1, $2::json, $3::jsonb)", [index + 1, value, value]);
      }
      const columns = [
        { column_name: "id", data_type: "integer" },
        { column_name: "data", data_type: "json" },
        { column_name: "details", data_type: "jsonb" },
      ];
      const projection = backupSelectColumns(columns);
      expect(projection).toBe('"id", "data"::text AS "data", "details"::text AS "details"');
      const { rows } = await db.query<Record<string, unknown>>(`SELECT ${projection} FROM synthetic_json_source ORDER BY id`);
      const columnTypes = new Map(columns.map(c => [c.column_name, c.data_type]));
      for (const row of rows) {
        await db.exec(insertStatement("synthetic_json_target", columns.map(c => c.column_name), row, columnTypes));
      }
      const restored = await db.query(`SELECT ${projection} FROM synthetic_json_target ORDER BY id`);
      expect(restored.rows).toEqual(rows);
      expect(rows[0]).toMatchObject({ data: null, details: null });
      expect(rows[1]).toMatchObject({ data: "null", details: "null" });
      expect(rows[4].data).toContain("9007199254740993");
    } finally {
      await db.close();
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

  it("يعيد ضبط العدّادات — وإلا اصطدمت أول فاتورة جديدة برقم موجود", () => {
    const [reset] = sequenceResets(["invoices"]);
    expect(reset).toContain("pg_get_serial_sequence('invoices', 'id')");
    expect(reset).toContain("MAX(id)");
  });
});
