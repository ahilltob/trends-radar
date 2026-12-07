import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import test from 'node:test';
import { fetchPublicPage, publicPageUrl } from '../server/ask-public-page.mjs';

const article = 'https://organizer.ca/news/story';
const publicIP = {address:'93.184.216.34', family:4};

// Replace DNS and HTTPS without opening a socket. Exercise the same lookup
// callback Node invokes to obtain the peer addresses for the TLS connection.
function fakeRequest(onConnect, lookupOptions = {all:true}) {
  return (url, options, onResponse) => {
    const connection = new EventEmitter();
    options.signal.addEventListener('abort', () => connection.emit('error', options.signal.reason), {once:true});
    options.lookup(url.hostname, lookupOptions, (error, address, family) => {
      if (error) return connection.emit('error',error);
      const response = onConnect({url, options, address, family});
      onResponse(response);
    });
    return connection;
  };
}

test('only HTTPS publisher names and ordinary ports are accepted for leads and redirects', () => {
  assert.equal(publicPageUrl(article + '#story'), article);
  assert.equal(publicPageUrl('/news/follow-up', article), 'https://organizer.ca/news/follow-up');
  assert.equal(publicPageUrl('https://mail.ts2023.ca/News/Detail/announcement'), 'https://mail.ts2023.ca/News/Detail/announcement');
  assert.equal(publicPageUrl('https://www.houstonchronicle.com/sports'), 'https://www.houstonchronicle.com/sports');
  for (const url of ['http://organizer.ca', 'file:///article', 'https://user@organizer.ca/',
    'https://organizer.ca:8443/', 'https://localhost/', 'https://foo.internal/', 'https://name.local/',
    'https://127.0.0.1/', 'https://[::1]/', 'https://[2606:4700::1111]/', 'https://1.1.1.1/', 'http://', '']) {
    assert.equal(publicPageUrl(url, article), null, url);
  }
});

test('uses only the addresses validated for this connection, while preserving hostname and certificate verification', async () => {
  let resolves = 0;
  const resolve = async (host, options) => {
    assert.equal(host, 'organizer.ca.');
    assert.deepEqual(options,{all:true});
    resolves++;
    return [publicIP];
  };
  const request = fakeRequest(({url,options,address,family}) => {
    assert.equal(url.hostname,'organizer.ca');
    assert.equal(options.servername,'organizer.ca');
    assert.equal(options.rejectUnauthorized,true);
    assert.equal(options.agent,false);
    assert.equal(options.headers.Authorization,undefined);
    assert.equal(options.headers.Cookie,undefined);
    assert.equal(address,publicIP.address);
    assert.equal(family,4);
    return Object.assign(Readable.from([Buffer.from('article text')]), {
      statusCode:200, headers:{'content-type':'text/html'}
    });
  }, {family:4});
  const result = await fetchPublicPage(article,{headers:{Authorization:'private',Cookie:'test'}},{resolve, request});
  assert.equal(await new Response(result.body).text(),'article text');
  assert.equal(result.headers.get('content-type'),'text/html');
  assert.equal(resolves,1);
});

test('rejects mixed, local, reserved and transition addresses before connecting', async () => {
  for (const address of [
    '0.0.0.1','10.99.0.1','100.64.0.1','127.0.0.1','169.254.10.1','172.16.10.1',
    '192.0.2.1','192.168.1.1','198.18.0.1','203.0.113.1','224.0.0.1','255.255.255.255',
    '168.63.129.16','::1','fe80::1','fc00::1','::ffff:93.184.216.34','64:ff9b::1',
    '2001:db8::1','2002::1','2001::1','3fff::1','ff00::1','2606:4700::1%eth0'
  ]) {
    const resolve = async () => [publicIP,{address, family:address.includes(':') ? 6 : 4}];
    await assert.rejects(fetchPublicPage(article,{},{
      resolve, request: fakeRequest(() => assert.fail('connected to invalid resolution'))
    }), /public addresses/, address);
  }
});

test('allows native public IPv6 and returns a redirect for separate validation of the next hop', async () => {
  const address = {address:'2606:4700:4700::1111',family:6};
  const request = fakeRequest(peer => {
    assert.deepEqual(peer.address,[address]);
    return Object.assign(new Readable({read(){}}), {
      statusCode:302, headers:{location:'https://different.ca/'}
    });
  });
  const response = await fetchPublicPage(article,{}, {resolve:async () => [address],request});
  assert.equal(response.ok,false);
  assert.equal(response.headers.get('location'),'https://different.ca/');
  await response.body.cancel();
});

test('honors cancellation before and during DNS, with no connection after the deadline', async () => {
  const controller = new AbortController();
  const records = Promise.withResolvers();
  let attempts = 0;
  const transport = {resolve:() => records.promise, request:fakeRequest(() => {attempts++;})};
  const promise = fetchPublicPage(article,{signal:controller.signal}, transport);
  controller.abort();
  await assert.rejects(promise, {name:'AbortError'});
  records.resolve([publicIP]);
  await new Promise(done => setImmediate(done));
  await assert.rejects(fetchPublicPage(article,{signal:controller.signal},{
    resolve:()=>assert.fail('DNS after abort'),request:()=>assert.fail('HTTPS after abort')
  }), {name:'AbortError'});
  assert.equal(attempts,0);
});
