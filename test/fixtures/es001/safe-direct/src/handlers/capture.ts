export async function handler(event: { data: { paymentOperationId: string } }): Promise<string> {
  const operationId = event.data.paymentOperationId;
  return operationId;
}
