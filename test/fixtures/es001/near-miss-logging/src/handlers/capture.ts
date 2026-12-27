export async function handler(event: { Records: Array<{ messageId: string; body: string }> }): Promise<string> {
  for (const record of event.Records) {
    console.log(record.messageId);
    const body = JSON.parse(record.body) as { data: { paymentOperationId: string } };
    const operationId = body.data.paymentOperationId;
    return operationId;
  }
  return "";
}
