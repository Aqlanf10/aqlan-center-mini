import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { backupSelectColumns, insertStatement } from "../../lib/backup";
import { assertRealPostgresUrl } from "./_setup";

describe("archive floating-point fidelity on PostgreSQL", () => {
  it("round-trips NaN, both infinities, SQL NULL and finite values for real and double precision", async () => {
    const connectionString = assertRealPostgresUrl();
    const target = new URL(connectionString);
    // This witness is intentionally limited to the local, disposable CI database.
    // Never fall back to an application database or a Railway hostname.
    if (!process.env.TEST_DATABASE_URL?.trim()
      || !["127.0.0.1", "localhost", "[::1]"].includes(target.hostname)
      || target.pathname !== "/aqlan_p1_test") {
      throw new Error("Archive witness requires the isolated local PostgreSQL test database");
    }
    const client = new Client({ connectionString, ssl: false });
    await client.connect();
    try {
      await client.query("CREATE TEMP TABLE archive_float_source (id integer, r real, d double precision)");
      await client.query("CREATE TEMP TABLE archive_float_target (LIKE pg_temp.archive_float_source)");
      await client.query(`INSERT INTO pg_temp.archive_float_source VALUES
        (1, 'NaN', 'NaN'), (2, 'Infinity', 'Infinity'),
        (3, '-Infinity', '-Infinity'), (4, NULL, NULL), (5, 1.25, -2.5)`);
      const columns = [
        { column_name: "id", data_type: "integer" },
        { column_name: "r", data_type: "real" },
        { column_name: "d", data_type: "double precision" },
      ];
      const types = new Map(columns.map(({ column_name, data_type }) => [column_name, data_type]));
      const { rows } = await client.query(`SELECT ${backupSelectColumns(columns)} FROM pg_temp.archive_float_source ORDER BY id`);
      expect(rows).toHaveLength(5);
      expect(Number.isNaN(rows[0].r)).toBe(true);
      expect(rows[1].d).toBe(Infinity);
      expect(rows[2].d).toBe(-Infinity);
      for (const row of rows) {
        await client.query(insertStatement("pg_temp.archive_float_target", ["id", "r", "d"], row, types));
      }
      const restored = await client.query("SELECT id, r::text AS r, d::text AS d FROM pg_temp.archive_float_target ORDER BY id");
      expect(restored.rows).toEqual([
        { id: 1, r: "NaN", d: "NaN" },
        { id: 2, r: "Infinity", d: "Infinity" },
        { id: 3, r: "-Infinity", d: "-Infinity" },
        { id: 4, r: null, d: null },
        { id: 5, r: "1.25", d: "-2.5" },
      ]);
    } finally {
      // Session-local temporary tables vanish on disconnect.
      await client.end();
    }
  });
});
