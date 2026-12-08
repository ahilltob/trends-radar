export function mountFeedNotice(container) {
  const label = container.querySelector('[role="status"]');
  const retry = container.querySelector('button');

  function show(message = '', onRetry = null) {
    label.textContent = message;
    retry.onclick = onRetry;
    retry.hidden = !onRetry;
    container.hidden = !message;
  }

  function failed(error, mode, onRetry) {
    const timeout = error?.name === 'TimeoutError' || /timed?\s*out|timeout/i.test(error?.message || '');
    const reason = timeout ? 'The feed request timed out.' : 'Collected feeds are temporarily unavailable.';
    const hasSavedSnapshots = mode === 'live';
    const fallback = hasSavedSnapshots ? ' Showing the last saved snapshots.' :
      mode === 'sample' ? ' Showing fictional sample data.' : '';
    show(reason+fallback, () => {
      show(hasSavedSnapshots ? 'Refreshing collected feeds…' : 'Loading collected feeds…');
      return onRetry();
    });
  }

  return {show, failed};
}
