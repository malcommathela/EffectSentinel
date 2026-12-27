function getOperationId(record: { messageId: string }): string {
  return record.messageId;
}

export async function handler(event: { Records: Array<{ messageId: string }> }): Promise<string> {
  for (const record of event.Records) {
    const operationId = getOperationId(record);
    return operationId;
  }
  return "";
}
