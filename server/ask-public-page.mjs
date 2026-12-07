import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';

// Only ordinary public unicast addresses may serve publisher pages. Include the
// special-purpose IANA ranges even when an address in one is globally reachable.
// https://www.iana.org/assignments/iana-ipv4-special-registry/
// https://www.iana.org/assignments/iana-ipv6-special-registry/
const blocked = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
  ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24],
  ['192.31.196.0',24], ['192.52.193.0',24], ['192.88.99.0',24], ['192.168.0.0',16],
  ['192.175.48.0',24], ['198.18.0.0',15], ['198.51.100.0',24], ['203.0.113.0',24],
  ['224.0.0.0',4], ['240.0.0.0',4]
]) blocked.addSubnet(network, bits, 'ipv4');
blocked.addAddress('168.63.129.16', 'ipv4'); // Azure platform virtual IP.
const globalUnicast = new BlockList();
globalUnicast.addSubnet('2000::', 3, 'ipv6');
for (const [network, bits] of [
  ['2001::',23], ['2001:db8::',32], ['2002::',16], ['2620:4f:8000::',48], ['3fff::',20]
]) blocked.addSubnet(network, bits, 'ipv6');

function isPublicAddress({address, family}) {
  if (typeof address !== 'string' || address.includes('%') || isIP(address) !== family) return false;
  if (family === 4) return !blocked.check(address, 'ipv4');
  return family === 6 && globalUnicast.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

export function publicPageUrl(input, base) {
  try {
    if (typeof input !== 'string' || !input.trim() || input.length > 2048) return null;
    const url = new URL(input, base);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const host = url.hostname;
    const labels = host.split('.');
    if (host.length > 253 || labels.length < 2 || isIP(host) ||
        !labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        /\.(?:localhost|local|internal|lan|home|onion|arpa|test|invalid|example)$/.test(host)) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

// Called once per hop, only with leads discovered by the search provider.
// The TLS socket's lookup callback itself supplies the validated addresses.
// No second lookup occurs between validation and connection.
export function fetchPublicPage(input, {signal = AbortSignal.timeout(4000)} = {}, {resolve = lookup, request = get} = {}) {
  return new Promise((accept, reject) => {
    signal.throwIfAborted();
    const href = publicPageUrl(input);
    if (!href) throw new Error('Publisher URL unavailable');
    const url = new URL(href);
    const connection = request(url, {
      agent:false, servername:url.hostname, rejectUnauthorized:true, signal,
      headers:{Accept:'text/html', 'Accept-Encoding':'identity', 'User-Agent':'TrendsRadar/1.0 (article reader)'},
      lookup(host, options, callback) {
        // An absolute DNS name avoids applying the server's internal search suffix.
        resolve(host + '.', {all:true}).then(addresses => {
          signal.throwIfAborted();
          if (host !== url.hostname || !addresses.length || !addresses.every(isPublicAddress)) {
            throw new Error('Publisher did not resolve to public addresses');
          }
          return addresses;
        }).then(addresses => {
          if (options.all) return callback(null, addresses);
          const selected = addresses.find(entry => options.family && entry.family === options.family) || addresses[0];
          callback(null, selected.address, selected.family);
        }, callback);
      }
    }, incoming => {
      const status = incoming.statusCode;
      const headers = new Headers();
      for (const name of ['content-type','location']) {
        if (typeof incoming.headers[name] === 'string') headers.set(name, incoming.headers[name]);
      }
      // The reader stops at a fixed byte budget or on abort. It cancels the
      // web stream on every exit, which also closes this hop's underlying socket.
      const body = Readable.toWeb(incoming, {strategy:{highWaterMark:65536,size:chunk => chunk.byteLength}});
      accept({status, ok:status >= 200 && status < 300, headers, body});
    });
    connection.on('error', reject);
  });
}
