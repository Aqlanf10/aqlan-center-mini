import { ensureSchema, getPool, insertAuditRow } from "./db";
import { CollectionScopeDenied, readReceptionMoneyPermissions, RECEIPT_PRINT_DENIED } from "./reception-collection-scope";

/** Authorize and append the print event together, including any reprint audit. */
export async function recordReceptionReceiptPrint(receiptId: number, username: string): Promise<number | null> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    if (!(await readReceptionMoneyPermissions(client, username, true)).canPrintOwnReceipts) {
      throw new CollectionScopeDenied(RECEIPT_PRINT_DENIED);
    }
    const { rows: [receipt] } = await client.query<{ id: number }>(
      "SELECT id FROM payments WHERE id=$1 AND created_by=$2", [receiptId, username],
    );
    if (!receipt) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('aqlan:receipt-print:' || $1::text, 0))", [receiptId]);
    const { rows: [counter] } = await client.query<{ previous: number }>(
      "SELECT COUNT(*)::int AS previous FROM document_prints WHERE doc_type='receipt' AND doc_id=$1", [String(receiptId)],
    );
    await client.query("INSERT INTO document_prints(doc_type,doc_id,printed_by) VALUES('receipt',$1,$2)", [String(receiptId), username]);
    if (counter.previous > 0) {
      await insertAuditRow(client, { action: "document.reprint", entity: "receipt", entityId: receiptId,
        details: { الطبعة_رقم: counter.previous + 1 }, actor: username, actorRole: "reception" });
    }
    await client.query("COMMIT");
    return counter.previous;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally { client.release(); }
}
