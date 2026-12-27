export async function handler(event: { Records: Array<{ messageId: string; body: string }> }): Promise<string> {
  const record = event.Records[0];
  const body = JSON.parse(record.body) as { total: number };
  const operationId = record.messageId;
  return `${operationId}:${body.total}`;
}
