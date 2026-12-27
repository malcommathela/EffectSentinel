throw new Error("handler module executed during validation");

export function handler(): void {
  throw new Error("handler executed during validation");
}
