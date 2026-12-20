
type Query = { readonly sql: string; readonly parameters?: readonly unknown[] };

type Result = { readonly rows?: readonly unknown[]; readonly numAffectedRows?: bigint | number };

type Executing = { executeQuery(query: Query): Promise<unknown> };

const WRITE = /^\s*(insert|update|delete|replace)\b/i;

function words(sql: string): string {
  return sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`/g, " ");
}

export function hasReturning(sql: string): boolean {
  return /\breturning\b/i.test(words(sql));
}

export function isPlainWrite(sql: string): boolean {
  return WRITE.test(sql) && !hasReturning(sql);
}

export function wrapWriteCount(connection: Executing): void {
  const inner = connection.executeQuery.bind(connection);
  connection.executeQuery = async (query: Query): Promise<unknown> => {
    const result = await inner(query);
    const answer = result as Result;
    if (answer.numAffectedRows !== undefined || !isPlainWrite(query.sql)) {
      return result;
    }
    const counted = (await inner({ sql: "select changes() as changes", parameters: [] })) as { rows: readonly { changes: number | bigint }[] };
    return { ...answer, numAffectedRows: counted.rows[0]?.changes ?? 0 };
  };
}
