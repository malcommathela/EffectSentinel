export async function handler(event, deps) {
  for (const record of event.Records) {
    const body = JSON.parse(record.body);
    const key = body.data.paymentOperationId;
    try {
      await deps.provider.capture({ key, operation: "capture-payment" });
    } catch {
      await deps.provider.capture({ key, operation: "capture-payment" });
    }
  }
  return { statusCode: 200 };
}
