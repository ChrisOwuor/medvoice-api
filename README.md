# medvoice-api

Use `.env.example` for local development and `.env.production.example` on the Droplet. Copy the production template to `.env.production` and set `NODE_ENV=production` in the service environment; the API then loads `.env.production`. Local development loads `.env`. These files are ignored by Git. MongoDB transactions require Atlas or a MongoDB replica set. Start locally with `npm run dev`; create the admin account with `npm run seed`.

## First production deployment (Vercel + DigitalOcean Droplet)

Deploy the Vite frontend from `D:\reactjs\medvoice` to Vercel using `npm run build` and output directory `dist`. Its `vercel.json` proxies `/api/*` and `/socket.io/*` to `https://api.cosavo.co.ke`, then falls back to `index.html` for client-side routes. Set the Vercel Production environment variable `VITE_API_URL=/api` and redeploy. Browser API and Socket.IO requests stay on the Vercel origin while Vercel forwards them to the Droplet.

Run the API on an Ubuntu Droplet with Node.js 22 or newer and a reverse proxy (such as Nginx) that terminates HTTPS and forwards HTTP and WebSocket traffic to `127.0.0.1:4000`. Build with `npm ci && npm run build`, seed the administrator with `npm run seed`, and run `npm start` under a process manager. Configure the Droplet firewall to allow SSH from your address and inbound TCP 80/443; keep port 4000 private. Use a MongoDB Atlas URI with the Droplet network allowed.

Set the backend production environment values: `NODE_ENV=production`, `PORT=4000`, `MONGODB_URI`, a random `JWT_SECRET` of at least 16 characters, `CLIENT_ORIGIN` equal to the exact Vercel site origin (for example `https://medvoice.vercel.app`), `COOKIE_SAME_SITE=none`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD`. Configure Cloudflare TURN key ID and secret here when ready; never put these credentials in Vercel. Vercel and a separate API domain are cross-site, so `COOKIE_SAME_SITE=none` requires HTTPS. If you later use frontend and API hostnames under the same registrable domain, `lax` may be appropriate instead. The production frontend’s WebSocket connection uses the host portion of `VITE_API_URL`, so the proxy must support Socket.IO upgrade requests.

Set `STORAGE_PROVIDER=local` to store recordings on the API's local `uploads/` directory. For production recording storage, set `STORAGE_PROVIDER=s3`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` (and optionally `S3_SESSION_TOKEN`). Browsers upload directly to a private S3 bucket using a short-lived presigned PUT URL; the API verifies the uploaded object's size and content type before it creates the recording and credits participants. Playback and downloads use short-lived presigned GET URLs. The API IAM identity needs `s3:PutObject`, `s3:GetObject`, and `s3:HeadObject` access for the recording prefix. Configure bucket CORS to allow your exact frontend origin, `PUT`, and the `Content-Type` request header. Keep the bucket private and do not put S3 credentials in the frontend. `S3_PRESIGN_TTL_SECONDS` defaults to 900. `npm start` expects compiled `dist/index.js`.

To seed the 20 initial pairs (`PAIR-01` through `PAIR-20`), run `npm run seed:pairs` from the API directory. To seed the 45 medical specialties and their example topics, run `npm run seed:specialties`. Both commands are safe to rerun and preserve existing pair assignments, recording counters, and specialty entries. Creators select a specialty, then enter the actual conversation topic in their own words; the examples only help them choose a topic.

Room creation requires an assigned pair, a medical specialty, a custom conversation topic, and participant consent before recording starts. An admin creates pairs and assigns up to two users. Pair recording numbers increment independently and use IDs such as `SCIL24-AUD-PAIR-04-RECORDING001`. The browser mixes both participants and encodes mono MP3 at 96 kbps in a worker while recording; after the host ends the room, it uploads `<recordingId>.mp3` under `pairs/<pairId>/`. Actual room participants receive pending earnings. A pair member who did not participate receives a separate default credit that is visible in their wallet and is not withdrawable. Form submission remains manual: users or admins download the recording, upload it to the external form, then mark the recording as uploaded in Medvoice.

## API

All errors are JSON in the form `{ "error": "..." }`. Auth uses an HTTP-only cookie; use `-c cookies.txt` and `-b cookies.txt` with curl.
Recording earnings use the configured `$5/hour` default and are stored as integer cents; responses also include `earningUsd` for display (for example, 90 cents is `$0.90`). The wallet endpoint retains cent values and includes dollar display values.
Set `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_KEY_SECRET` in `.env` to enable Cloudflare's authenticated credential API. The authenticated `GET /api/rtc/ice-servers` endpoint returns short-lived ICE server credentials (`TURN_CREDENTIAL_TTL_SECONDS`, default 1 hour). Keep the Cloudflare key secret on the backend. If those settings are absent, the endpoint returns the static `RTC_ICE_SERVERS` fallback. The frontend passes `iceServers` from this endpoint into `RTCPeerConnection`. Rooms left in `waiting`, `joined`, or `audio_check` are deleted after `ROOM_IDLE_MINUTES` without activity; a cleanup timer runs every `ROOM_CLEANUP_INTERVAL_MINUTES`.

## Withdrawals

Users request a withdrawal in dollars; funds are reserved from the available balance atomically. Admins can approve, reject (which releases the reserve), and mark an approved request paid after sending the payout. Each step has a timestamp and can only transition once. Store payout method/details securely and restrict admin access.

```sh
# User: request $12.50 and review own requests
curl -b cookies.txt -H 'Content-Type: application/json' -d '{"amountUsd":"12.50","payoutMethod":"M-Pesa","payoutDetails":"254700000000"}' -X POST http://localhost:4000/api/withdrawals
curl -b cookies.txt 'http://localhost:4000/api/withdrawals/mine?page=1&limit=20'

# Admin: list, approve/reject, then mark an approved request paid after payout
curl -b admin-cookies.txt 'http://localhost:4000/api/admin/withdrawals?page=1&limit=20&status=pending_review'
curl -b admin-cookies.txt -X POST http://localhost:4000/api/admin/withdrawals/WITHDRAWAL_ID/approve
curl -b admin-cookies.txt -H 'Content-Type: application/json' -d '{"reason":"Payout details could not be verified"}' -X POST http://localhost:4000/api/admin/withdrawals/WITHDRAWAL_ID/reject
curl -b admin-cookies.txt -H 'Content-Type: application/json' -d '{"paymentReference":"MPESA-REFERENCE"}' -X POST http://localhost:4000/api/admin/withdrawals/WITHDRAWAL_ID/paid
```

```sh
# Health
curl http://localhost:4000/api/health

# Register (logs in and sets cookie)
curl -i -c cookies.txt -H 'Content-Type: application/json' -d '{"name":"Ari","email":"ari@example.com","password":"password123"}' http://localhost:4000/api/auth/register

# Login / logout / current profile
curl -i -c cookies.txt -H 'Content-Type: application/json' -d '{"email":"ari@example.com","password":"password123"}' http://localhost:4000/api/auth/login
curl -b cookies.txt http://localhost:4000/api/auth/me
curl -b cookies.txt 'http://localhost:4000/api/wallet?page=1&limit=20'
curl -b cookies.txt http://localhost:4000/api/rtc/ice-servers
curl -b cookies.txt -X POST http://localhost:4000/api/auth/logout

# Create room; other participant joins. Both confirm audio, then the creator starts recording.
curl -b cookies.txt -X POST http://localhost:4000/api/rooms
curl -b second-cookies.txt -X POST http://localhost:4000/api/rooms/ROOM_ID/join
curl -b cookies.txt -X POST http://localhost:4000/api/rooms/ROOM_ID/confirm-audio
curl -b second-cookies.txt -X POST http://localhost:4000/api/rooms/ROOM_ID/confirm-audio
curl -b cookies.txt http://localhost:4000/api/rooms/ROOM_ID
curl -b cookies.txt -X POST http://localhost:4000/api/rooms/ROOM_ID/start
curl -b cookies.txt -X POST http://localhost:4000/api/rooms/ROOM_ID/end

# Upload after ending; server derives duration and earnings from the room timestamps.
curl -b cookies.txt -F 'audio=@sample.webm;type=audio/webm' http://localhost:4000/api/rooms/ROOM_ID/recording
curl -b cookies.txt http://localhost:4000/api/recordings/mine
curl -b cookies.txt http://localhost:4000/api/auth/me

# Admin login, recording list, and users (replace credentials)
curl -i -c admin-cookies.txt -H 'Content-Type: application/json' -d '{"email":"admin@example.com","password":"password123"}' http://localhost:4000/api/auth/login
curl -b admin-cookies.txt 'http://localhost:4000/api/admin/recordings?page=1&limit=20'
curl -b admin-cookies.txt http://localhost:4000/api/admin/users
curl -b admin-cookies.txt -X POST http://localhost:4000/api/admin/recordings/RECORDING_ID/approve
curl -b admin-cookies.txt -H 'Content-Type: application/json' -d '{"reason":"Audio is not eligible"}' -X POST http://localhost:4000/api/admin/recordings/RECORDING_ID/reject

# Audio stream; supports HTTP Range for seeking. Admin or recording participant cookie required.
curl -b admin-cookies.txt -H 'Range: bytes=0-1023' http://localhost:4000/api/recordings/RECORDING_ID/audio -o chunk.bin
```
