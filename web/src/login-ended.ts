const RELOAD_MARK = 'gengar.loginReload';

/**
 * Reloads the page, which leads the browser through the login. Returns false when the page was
 * already reloaded for this and no request has succeeded since: another reload would only loop.
 */
export function reloadOnceForLogin(): boolean {
  if (sessionStorage.getItem(RELOAD_MARK)) return false;
  sessionStorage.setItem(RELOAD_MARK, 'yes');
  location.reload();
  return true;
}

/** Called after each successful request, so that the next expired login reloads the page again. */
export function allowReloadForLogin() {
  sessionStorage.removeItem(RELOAD_MARK);
}
