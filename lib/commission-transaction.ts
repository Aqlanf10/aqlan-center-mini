/** PostgreSQL 40001 guarantees this transaction did not commit. A lost response
 * or connection error has no such guarantee and must never replay a cash write. */
export async function retryAbortedCommissionWrite<T>(attempt: () => Promise<T>): Promise<T> {
  for (let number = 1; ; number++) {
    try {
      return await attempt();
    } catch (error) {
      if (number >= 3 || typeof error !== "object" || error === null || !("code" in error) || error.code !== "40001") {
        throw error;
      }
    }
  }
}
