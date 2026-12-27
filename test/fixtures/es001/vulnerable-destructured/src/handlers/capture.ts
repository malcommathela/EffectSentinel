export async function handler(event: { Records: Array<{ messageId: string }> }): Promise<string> {
  for (const record of event.Records) {
    const { messageId } = record;
    return messageId;
  }
  return "";
}
