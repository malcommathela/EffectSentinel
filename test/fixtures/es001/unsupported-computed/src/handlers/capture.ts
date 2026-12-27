export async function handler(
  event: { Records: Array<Record<string, string>> },
  field: string,
): Promise<string> {
  for (const record of event.Records) {
    const operationId = record[field];
    return operationId;
  }
  return "";
}
