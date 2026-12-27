export async function handler(event, deps) {
  for (const record of event.Records) {
    try {
      await deps.provider.capture({ key: deps.ids.next(), operation: "capture-payment" });
    } catch {
      await deps.provider.capture({ key: record.messageId, operation: "capture-payment" });
    }
  }
  return { statusCode: 200 };
}
