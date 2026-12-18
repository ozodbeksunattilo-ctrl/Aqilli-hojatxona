/**
 * Dahua access controller (e.g. DHI-ASI2212J) over the LAN: HTTP CGI with Digest auth.
 * The controller keeps every card swipe in its own log (AccessControlCardRec), so the PC reads
 * that log instead of a live stream — nothing is lost while the PC is off or the cable is out.
 */
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';

export interface DahuaRecord {
  recNo: number;
  /** unix seconds, controller clock */
  createTime: number;
  cardNo: string;
  userId: string;
  /** 1 = access granted */
  status: number;
  method: number;
  type: string;
}

/** Wrong login: retrying would get the account locked on the controller. */
export class DahuaAuthError extends Error {}

const md5 = (s: string) => createHash('md5').update(s).digest('hex');

function get(host: string, path: string, auth?: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port: 80, path, headers: auth ? { Authorization: auth } : {}, timeout: 6000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`${host} javob bermadi`)));
    req.on('error', reject);
  });
}

export class DahuaClient {
  private challenge: Record<string, string> | null = null;
  private nc = 0;

  constructor(readonly host: string, private user: string, private password: string) {}

  private authHeader(path: string) {
    const c = this.challenge!;
    const nc = (++this.nc).toString(16).padStart(8, '0');
    const cnonce = randomBytes(8).toString('hex');
    const ha1 = md5(`${this.user}:${c.realm}:${this.password}`);
    const ha2 = md5(`GET:${path}`);
    const response = md5(`${ha1}:${c.nonce}:${nc}:${cnonce}:auth:${ha2}`);
    return `Digest username="${this.user}", realm="${c.realm}", nonce="${c.nonce}", uri="${path}", qop=auth, nc=${nc}, cnonce="${cnonce}", response="${response}"${c.opaque ? `, opaque="${c.opaque}"` : ''}`;
  }

  /** GET with Digest auth; the nonce is reused until the controller rejects it. */
  async cgi(path: string): Promise<string> {
    let res = await get(this.host, path, this.challenge ? this.authHeader(path) : undefined);
    if (res.status === 401) {
      const header = String(res.headers['www-authenticate'] ?? '');
      this.challenge = Object.fromEntries([...header.matchAll(/(\w+)="?([^",]*)"?/g)].map((m) => [m[1], m[2]]));
      this.nc = 0;
      res = await get(this.host, path, this.authHeader(path));
      if (res.status === 401) throw new DahuaAuthError('Turniket login yoki paroli noto‘g‘ri');
    }
    if (res.status !== 200) throw new Error(`Turniket xatosi: HTTP ${res.status}`);
    return res.body;
  }

  private static kv(body: string) {
    const out: Record<string, string> = {};
    for (const line of body.split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return out;
  }

  async systemInfo() {
    const kv = DahuaClient.kv(await this.cgi('/cgi-bin/magicBox.cgi?action=getSystemInfo'));
    return { serial: kv.serialNumber ?? this.host, model: kv.deviceType ?? 'Dahua' };
  }

  /** Cards enrolled on the controller: card number → the name typed in for it there. */
  async cardNames(): Promise<Record<string, string>> {
    const kv = DahuaClient.kv(await this.cgi('/cgi-bin/recordFinder.cgi?action=find&name=AccessControlCard&count=1000'));
    const names: Record<string, string> = {};
    for (const [key, card] of Object.entries(kv)) {
      const m = /^records\[(\d+)\]\.CardNo$/.exec(key);
      const name = m && kv[`records[${m[1]}].CardName`];
      if (card && name) names[card.toUpperCase()] = name;
    }
    return names;
  }

  /** How many swipe records the controller holds. */
  async recordCount(): Promise<number> {
    const kv = DahuaClient.kv(await this.cgi('/cgi-bin/recordFinder.cgi?action=getQuerySize&name=AccessControlCardRec'));
    return Number(kv.count ?? kv.Size ?? 0);
  }

  /**
   * Swipe records created at or after `since` (unix seconds, controller clock), in log order.
   * (Paging by `offset` is not supported by every firmware: the men's controller ignores it.)
   */
  async recordsSince(since: number, count = 1000): Promise<DahuaRecord[]> {
    const kv = DahuaClient.kv(await this.cgi(`/cgi-bin/recordFinder.cgi?action=find&name=AccessControlCardRec&StartTime=${Math.max(0, since)}&count=${count}`));
    const rows = new Map<string, Record<string, string>>();
    for (const [key, value] of Object.entries(kv)) {
      const m = /^records\[(\d+)\]\.(\w+)$/.exec(key);
      if (!m) continue;
      if (!rows.has(m[1])) rows.set(m[1], {});
      rows.get(m[1])![m[2]] = value;
    }
    return [...rows.values()]
      .map((r) => ({
        recNo: Number(r.RecNo), createTime: Number(r.CreateTime), cardNo: r.CardNo ?? '', userId: r.UserID ?? '',
        status: Number(r.Status), method: Number(r.Method), type: r.Type ?? '',
      }))
      .filter((r) => Number.isFinite(r.recNo) && Number.isFinite(r.createTime))
      .sort((a, b) => a.recNo - b.recNo);
  }
}
