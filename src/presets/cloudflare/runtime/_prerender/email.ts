export class EmailMessage {
  constructor() {
    throw new Error(
      "[nitro] `EmailMessage` from `cloudflare:email` is not available during prerendering."
    );
  }
}
