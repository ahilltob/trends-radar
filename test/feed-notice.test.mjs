import test from 'node:test';
import assert from 'node:assert/strict';
import {mountFeedNotice} from '../public/feed-notice.mjs';

function noticeFixture() {
  const label = {};
  const retry = {};
  const container = {
    querySelector(selector) {
      return {'[role="status"]':label, button:retry}[selector];
    }
  };
  return {container, label, retry, notice:mountFeedNotice(container)};
}

test('a timed-out first load identifies the sample and allows a fresh request', async () => {
  const {container, label, retry, notice} = noticeFixture();
  let attempts = 0;
  notice.failed(new Error('signal timed out'), 'sample', () => {
    attempts++;
    assert.match(label.textContent, /Loading collected feeds/);
    assert.equal(retry.hidden, true);
    notice.show();
  });

  assert.equal(container.hidden, false);
  assert.equal(label.textContent, 'The feed request timed out. Showing fictional sample data.');
  assert.equal(retry.hidden, false);
  await retry.onclick();
  assert.equal(attempts, 1);
  assert.equal(container.hidden, true);
  assert.equal(retry.onclick, null);
});

test('a refresh failure identifies retained snapshots and offers another retry after failure', () => {
  const {container, label, retry, notice} = noticeFixture();
  const failedRefresh = () => {
    assert.match(label.textContent, /Refreshing collected feeds/);
    notice.failed(new DOMException('deadline exceeded', 'TimeoutError'), 'live', () => notice.show());
  };
  notice.failed(new Error('Upstream collector unavailable'), 'live', failedRefresh);
  assert.equal(label.textContent, 'Collected feeds are temporarily unavailable. Showing the last saved snapshots.');
  retry.onclick();
  assert.equal(label.textContent, 'The feed request timed out. Showing the last saved snapshots.');
  assert.equal(retry.hidden, false);
  retry.onclick();
  assert.equal(container.hidden, true);
});

test('an initial feed failure can be retried with no dataset shown', () => {
  const {container, label, retry, notice} = noticeFixture();
  notice.failed(new Error('Upstream collector unavailable'), null, () => notice.show());
  assert.equal(label.textContent, 'Collected feeds are temporarily unavailable.');
  assert.equal(retry.hidden, false);
  retry.onclick();
  assert.equal(container.hidden, true);
});
