export function sslConfigFor(
  rawUrl: string,
  env?: Record<string, string | undefined>,
): false | { rejectUnauthorized: boolean; ca?: string[] };
