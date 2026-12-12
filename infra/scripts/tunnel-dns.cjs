// In-process only: resolve the RDS endpoint name to the local SSM tunnel, so TLS still verifies
// against that name (verify-full) without editing the system hosts file.
// eslint-disable-next-line @typescript-eslint/no-var-requires -- a --require preload must be CommonJS
const dns = require('node:dns');
const target = process.env.TUNNEL_HOST;
const orig = dns.lookup;
dns.lookup = function (host, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  if (host === target) {
    if (opts && opts.all) return process.nextTick(cb, null, [{ address: '127.0.0.1', family: 4 }]);
    return process.nextTick(cb, null, '127.0.0.1', 4);
  }
  return orig.call(dns, host, opts, cb);
};
