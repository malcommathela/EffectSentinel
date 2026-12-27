export async function handler(event: { Records: Array<{ messageId: string; body: string }> }): Promise<string> {
  for (const record of event.Records) {
    const body = JSON.parse(record.body) as { data: { messageId: string } };
    const operationId = body.data.messageId;
    return operationId;
  }
  return "";
}
