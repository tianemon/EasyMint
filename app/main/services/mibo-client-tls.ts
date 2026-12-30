// MiBo pairs with a specific leaf, not a signing CA. Electron requires
// explicit partial-chain trust for such certificates. Keep normal TLS name
// and validity checks, and use system trust for unpinned HTTPS connections.
export function miBoClientTls(certificate?: string) {
  return certificate ? { ca: certificate, allowPartialTrustChain: true } : {};
}
