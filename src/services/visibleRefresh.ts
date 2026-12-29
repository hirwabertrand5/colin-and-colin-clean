/** Keep the foreground refresh interval and catch up once when the tab returns. */
export function startVisibleRefresh(refresh: () => void, intervalMs = 30_000) {
  let timer: number | undefined;
  let resumedAt = -Infinity;
  const run = () => {
    if (document.hidden) return;
    refresh();
  };
  const schedule = () => {
    window.clearInterval(timer);
    if (!document.hidden) timer = window.setInterval(run, intervalMs);
  };
  const visibility = () => {
    schedule();
    if (!document.hidden) {
      resumedAt = performance.now();
      run();
    }
  };
  const focus = () => {
    // Browsers commonly dispatch both visibilitychange and focus on return.
    if (document.hidden) return;
    const pairedWithResume = performance.now() - resumedAt < 250;
    resumedAt = -Infinity;
    if (pairedWithResume) return;
    schedule();
    run();
  };
  schedule();
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('focus', focus);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', visibility);
    window.removeEventListener('focus', focus);
  };
}
