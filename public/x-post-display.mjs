const easternTime = new Intl.DateTimeFormat('en-CA', {
  timeZone:'America/Toronto', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'
});

export function postTimeLabel(value) {
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? easternTime.format(instant) + ' ET' : '';
}

export function postWindowLabel(window) {
  const start = postTimeLabel(window?.start), end = postTimeLabel(window?.end);
  return start && end ? start + ' to ' + end : '';
}

export function postScopeDescription(scope) {
  if (scope === 'geotagged-ca-us') return 'The search included posts tagged in Canada or the U.S.';
  if (scope === 'public') return 'The search included public posts from any location.';
  return 'The authors may be outside the selected region.';
}

export function emptyPostDescription(sample, mode) {
  const range = postWindowLabel(sample.window);
  if (!sample.fetchedAt) {
    const message = mode === 'replay' ? 'No X posts were saved for this trend by the selected replay time.'
      : 'No X post sample is saved for this snapshot.';
    return range ? message + ' The selected window was ' + range + '.' : message;
  }
  const description = sample.searchScope === 'geotagged-ca-us' ? ' posts tagged in Canada or the U.S.'
    : sample.searchScope === 'public' ? ' public posts' : ' posts';
  return 'The saved X search contains no matching' + description + (range ? ' dated ' + range : ' in this window') + '.';
}
