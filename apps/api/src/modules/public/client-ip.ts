import { isIP } from 'node:net';

export const CLIENT_IP_HEADER = 'x-bms-client-ip';

export interface IpRequest {
  headers: Record<string, string | string[] | undefined>;
  socket: { remoteAddress?: string };
  /** Set by OriginGuard once the origin secret matched: only then is the CloudFront header ours. */
  originVerified?: boolean;
}

/** `::ffff:203.0.113.9` is the same peer as `203.0.113.9`. */
const plain = (ip: string): string => ip.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, '$1').toLowerCase();

/**
 * The address a public limit counts. CloudFront writes the viewer's address to `x-bms-client-ip` (overwriting any value the client
 * sent) and adds the origin secret, so the header is trusted only on a request that passed the secret check; otherwise (and when the
 * header is not an IP address) the socket peer counts. X-Forwarded-For is never read: a client can write anything in it.
 */
export function clientIp(req: IpRequest): string {
  const header = req.headers[CLIENT_IP_HEADER];
  const value = typeof header === 'string' ? header.trim() : '';
  if (req.originVerified === true && isIP(value) !== 0) return plain(value);
  return plain(req.socket.remoteAddress ?? 'unknown');
}
