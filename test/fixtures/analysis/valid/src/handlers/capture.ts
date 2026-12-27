import "./boom";

export function handler(event: { data: { paymentOperationId: string } }): string {
  void event;
  throw new Error("handler executed");
}
