import { createHash, createHmac } from 'node:crypto';
import { config } from '../config';

function settings() {
  if (!config.S3_BUCKET || !config.S3_REGION || !config.S3_ACCESS_KEY_ID || !config.S3_SECRET_ACCESS_KEY) throw new Error('S3 storage is not configured');
  return { bucket: config.S3_BUCKET, region: config.S3_REGION, accessKey: config.S3_ACCESS_KEY_ID, secretKey: config.S3_SECRET_ACCESS_KEY, sessionToken: config.S3_SESSION_TOKEN };
}
function encode(value: string) { return encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`); }
function digest(value: string) { return createHash('sha256').update(value).digest('hex'); }
function hmac(key: Buffer | string, value: string) { return createHmac('sha256', key).update(value).digest(); }
function signingKey(secret: string, date: string, region: string) {
  const dateKey = hmac(`AWS4${secret}`, date);
  return hmac(hmac(hmac(dateKey, region), 's3'), 'aws4_request');
}
function objectAddress(key: string) {
  const s = settings();
  const host = `${s.bucket}.s3.${s.region}.amazonaws.com`;
  const uri = `/${key.split('/').map(encode).join('/')}`;
  return { ...s, host, uri, urlBase: `https://${host}${uri}` };
}
function queryString(values: Record<string, string>) {
  return Object.entries(values)
    .map(([key, value]) => [encode(key), encode(value)] as const)
    .sort(([aKey, aValue], [bKey, bValue]) => aKey < bKey ? -1 : aKey > bKey ? 1 : aValue < bValue ? -1 : aValue > bValue ? 1 : 0)
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
}
function timestamp(date: Date) { return date.toISOString().replace(/[:-]|\.\d{3}/g, ''); }

export function presignS3Put(key: string, contentType: string) {
  const address = objectAddress(key);
  const now = new Date();
  const dateTime = timestamp(now);
  const date = dateTime.slice(0, 8);
  const scope = `${date}/${address.region}/s3/aws4_request`;
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${address.accessKey}/${scope}`,
    'X-Amz-Date': dateTime,
    'X-Amz-Expires': String(config.S3_PRESIGN_TTL_SECONDS),
    'X-Amz-SignedHeaders': 'content-type;host',
  };
  if (address.sessionToken) params['X-Amz-Security-Token'] = address.sessionToken;
  const canonical = `PUT\n${address.uri}\n${queryString(params)}\ncontent-type:${contentType.trim()}\nhost:${address.host}\n\ncontent-type;host\nUNSIGNED-PAYLOAD`;
  const stringToSign = `AWS4-HMAC-SHA256\n${dateTime}\n${scope}\n${digest(canonical)}`;
  const signature = createHmac('sha256', signingKey(address.secretKey, date, address.region)).update(stringToSign).digest('hex');
  return { url: `${address.urlBase}?${queryString({ ...params, 'X-Amz-Signature': signature })}`, expiresInSeconds: config.S3_PRESIGN_TTL_SECONDS };
}

export function presignS3Get(key: string, filename: string, download: boolean) {
  const address = objectAddress(key);
  const now = new Date();
  const dateTime = timestamp(now);
  const date = dateTime.slice(0, 8);
  const scope = `${date}/${address.region}/s3/aws4_request`;
  const params: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${address.accessKey}/${scope}`,
    'X-Amz-Date': dateTime,
    'X-Amz-Expires': String(config.S3_PRESIGN_TTL_SECONDS),
    'X-Amz-SignedHeaders': 'host',
    'response-content-disposition': `${download ? 'attachment' : 'inline'}; filename="${filename.replace(/["\\\r\n]/g, '_')}"`,
  };
  if (address.sessionToken) params['X-Amz-Security-Token'] = address.sessionToken;
  const canonical = `GET\n${address.uri}\n${queryString(params)}\nhost:${address.host}\n\nhost\nUNSIGNED-PAYLOAD`;
  const stringToSign = `AWS4-HMAC-SHA256\n${dateTime}\n${scope}\n${digest(canonical)}`;
  const signature = createHmac('sha256', signingKey(address.secretKey, date, address.region)).update(stringToSign).digest('hex');
  return `${address.urlBase}?${queryString({ ...params, 'X-Amz-Signature': signature })}`;
}

export async function verifyS3Object(key: string, expectedSize: number, expectedType: string) {
  const address = objectAddress(key);
  const now = new Date();
  const dateTime = timestamp(now);
  const date = dateTime.slice(0, 8);
  const payloadHash = digest('');
  const headers: Record<string, string> = { host: address.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': dateTime };
  if (address.sessionToken) headers['x-amz-security-token'] = address.sessionToken;
  const signedHeaders = Object.keys(headers).sort().join(';');
  const canonicalHeaders = Object.keys(headers).sort().map(name => `${name}:${headers[name].trim()}\n`).join('');
  const canonical = `HEAD\n${address.uri}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
  const scope = `${date}/${address.region}/s3/aws4_request`;
  const stringToSign = `AWS4-HMAC-SHA256\n${dateTime}\n${scope}\n${digest(canonical)}`;
  const signature = createHmac('sha256', signingKey(address.secretKey, date, address.region)).update(stringToSign).digest('hex');
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${address.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const response = await fetch(address.urlBase, { method: 'HEAD', headers, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`S3 object verification failed (${response.status})`);
  const size = Number(response.headers.get('content-length'));
  const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  const normalizedExpectedType = expectedType.split(';')[0].trim().toLowerCase();
  if (size !== expectedSize) throw new Error('Uploaded file size did not match the upload request');
  if (type !== normalizedExpectedType) throw new Error('Uploaded file type did not match the upload request');
  return { sizeBytes: size, mimeType: type };
}
