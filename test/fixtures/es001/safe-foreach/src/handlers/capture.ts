export async function handler(event: { Records: Array<{ body: string }> }): Promise<string[]> {
  const results: string[] = [];
  event.Records.forEach((record) => {
    const body = JSON.parse(record.body) as { data: { paymentOperationId: string } };
    results.push(body.data.paymentOperationId);
  });
  return results;
}
