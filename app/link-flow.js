// Only non-sensitive UI context is stored here. The server independently
// verifies the owner, brand, callback state and enrolled social account.
export const LINK_INTENT = "signalnote-link-intent";
export const LINK_CHANGED = "signalnote-link-complete";

export async function launchLink({ brandId, platform, ready, api }) {
  // Open synchronously while the click's user activation is still valid.
  const popup = window.open("about:blank", "_blank", "popup,width=580,height=760");
  const target = popup || window;
  const intent = { brandId, platform, popup: !!popup, expires: Date.now() + 30 * 60_000 };
  try {
    if (popup) {
      popup.opener = null;
      popup.document.title = "Connecting · Signalnote";
      popup.document.body.textContent = "Opening the secure connection page…";
    }
    target.sessionStorage.setItem(LINK_INTENT, JSON.stringify(intent));
    const {url} = ready
      ? await api("connect", "POST", {brandId, platform})
      : await api("zernio/auth/start", "POST", {brandId, platform});
    if (target.closed) throw Error("The connection window was closed. Select Connect account to try again.");
    target.location.replace(url);
    return popup;
  } catch (e) {
    if (popup) popup.close();
    else sessionStorage.removeItem(LINK_INTENT);
    throw e;
  }
}

export function readIntent() {
  try {
    const s = JSON.parse(sessionStorage.getItem(LINK_INTENT));
    if (s?.expires > Date.now() && typeof s.brandId === "string" && ["instagram","linkedin","youtube"].includes(s.platform)) return s;
  } catch { /* Fall back to the Connections screen. */ }
  return null;
}

export function announceLink(brandId,platform) {
  localStorage.setItem(LINK_CHANGED, JSON.stringify({brandId, platform, at:Date.now()}));
}
