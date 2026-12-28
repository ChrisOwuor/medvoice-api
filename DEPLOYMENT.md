# Medvoice production deployment runbook

## AWS EC2 quick deployment (Ubuntu 26.04)

The current one-VM setup uses this repository for the API, AWS Secrets Manager for production configuration, and Nginx only as the API reverse proxy for `api.cosavo.co.ke`. The frontend remains hosted separately.

Before running the script, confirm:

- The EC2 instance is Ubuntu 26.04 x86_64 and has outbound HTTPS access.
- DNS A record `api.cosavo.co.ke` points to the instance.
- The EC2 security group allows inbound TCP 22, 80, and 443. Do not expose API port 4000 publicly.
- MongoDB Atlas IP Access List allows the EC2 public IPv4 address.
- The instance's existing IAM role has `secretsmanager:GetSecretValue` permission scoped to the production secret.
- The secret is named `medvoice/production` in `eu-north-1` and its SecretString is a JSON object whose environment variable names and values match the settings in `.env.production.example`.

After committing and pushing `deploy-ec2.sh` to the public GitHub repository, connect to the instance over SSH and run:

```bash
curl -fsSLo /tmp/deploy-ec2.sh https://raw.githubusercontent.com/ChrisOwuor/medvoice-api/main/deploy-ec2.sh
sudo bash /tmp/deploy-ec2.sh
```

The script installs Node.js 26, Git, AWS CLI, Nginx, and Certbot; fetches the secret using the EC2 role; writes `/var/www/medvoice-api/.env.production` with restricted permissions; clones or fast-forward updates this repository; installs dependencies, builds the API, seeds the admin account, and configures a `systemd` service. It then configures an API-only Nginx proxy and requests a Let's Encrypt certificate. It prompts for a certificate contact email. It does not configure the AWS security group, DNS, or Atlas IP Access List.

The script defaults to secret `medvoice/production`, region `eu-north-1`, and host `api.cosavo.co.ke`. Override those defaults when needed:

```bash
sudo MEDVOICE_SECRET_ID='medvoice/production' MEDVOICE_AWS_REGION='eu-north-1' MEDVOICE_API_DOMAIN='api.cosavo.co.ke' bash /tmp/deploy-ec2.sh
```

Use `update-ec2.sh` for routine deployments after the first setup. It refreshes the secret, pulls the latest code, runs `npm ci` and `npm run build`, then restarts the service and checks local health. It does not rerun the seed script or configure packages, Nginx, or TLS. For a Secrets Manager-only change, use its environment-only mode to skip Git and the build:

```bash
sudo bash /tmp/update-ec2.sh --env-only
```

For a code update, fetch the pushed script and run it without the flag:

```bash
curl -fsSLo /tmp/update-ec2.sh https://raw.githubusercontent.com/ChrisOwuor/medvoice-api/main/update-ec2.sh
sudo bash /tmp/update-ec2.sh
```

Useful checks after deployment:

```bash
systemctl status medvoice-api --no-pager
journalctl -u medvoice-api -n 100 --no-pager
curl -i https://api.cosavo.co.ke/api/health
```

The manual DigitalOcean runbook follows for reference; its server setup steps are not needed when using `deploy-ec2.sh`.

This guide deploys the Express + Socket.IO API to a fresh DigitalOcean Ubuntu Droplet, the React/Vite frontend to Vercel, and either MongoDB Atlas or local MongoDB Community Server. It includes the first deployment, Nginx/HTTPS setup, MongoDB Compass access, verification, updates, logs, and recovery.

Replace all values in `<ANGLE_BRACKETS>` before running commands. Do not paste real secrets into chat, commit them to Git, or put backend secrets into Vercel. Run server commands from a local PowerShell terminal using `ssh`, or directly in the Droplet console.

## 1. Values to decide first

Have these ready:

| Value | Example | Used for |
| --- | --- | --- |
| Droplet IPv4 | `203.0.113.10` | DNS and SSH |
| API hostname | `api.example.com` | Nginx and HTTPS |
| SSH key path | `C:\\Users\\you\\.ssh\\medvoice_do` | Key used by SSH |
| Vercel frontend origin | `https://medvoice.vercel.app` | API CORS and cookie setup |
| Git repository URL | `git@github.com:account/medvoice-api.git` | Clone API onto server |
| MongoDB Atlas URI | `mongodb+srv://...` | API database |
| Admin email/password | your admin credentials | Seed administrator |
| Cloudflare TURN credentials | optional for initial deploy | TURN relay fallback |

The two project directories are separate: deploy `D:\express aps\medvoice-api` as the backend and `D:\reactjs\medvoice` as the frontend. Both projects must be pushed to a Git provider before the Droplet can clone the backend and Vercel can import the frontend. If your actual folder paths differ, adjust them accordingly.

## 2. Create a DigitalOcean Droplet

In DigitalOcean:

1. Create an Ubuntu 24.04 LTS Droplet in a region suitable for your users. Choose at least 2 GB RAM for the initial API and audio uploads.
2. Create or choose an SSH key pair on your Windows machine and add its **public** key to DigitalOcean during Droplet creation. Keep the private key on your machine and do not share or upload it. Do not enable password login for root.
3. Create and attach a Cloud Firewall. Allow inbound TCP 22 from your current IP (recommended), and TCP 80 and 443 from all IPv4/IPv6 addresses. Do **not** open 4000 or MongoDB port 27017. Leave outbound internet access available so the app can reach Atlas and package repositories.
4. Record the Droplet's public IPv4 address.

DigitalOcean recommends SSH key login, a non-root sudo user, and a Cloud Firewall for Droplets. See [DigitalOcean's production Droplet setup](https://docs.digitalocean.com/products/droplets/getting-started/recommended-droplet-setup/) and [firewall rules](https://docs.digitalocean.com/products/networking/firewalls/how-to/configure-rules/).

## 3. Configure DNS

At your DNS provider, create:

```text
Type: A
Name: api
Value: <DROPLET_IPV4>
TTL: Auto (or 300)
```

This creates `api.<YOUR_DOMAIN>`, for example `api.example.com`. If there is an AAAA record, make sure it points to a working IPv6 address on the Droplet; remove a stale AAAA record. Wait until DNS resolves before requesting a certificate:

```powershell
Resolve-DnsName api.<YOUR_DOMAIN>
```

## 4. First login through the web console and install your SSH key

Open the Droplet in DigitalOcean and launch its **web console**. This first console login works even before SSH from your PC is configured. In the console, confirm the account:

```bash
whoami
```

Continue as `root`. On your Windows PC, copy the public key you already generated (upload only the `.pub` file; never copy the private key):

```powershell
Get-Content "$env:USERPROFILE\.ssh\medvoice_droplet.pub" | Set-Clipboard
```

Back in the Droplet web console, add that public key to root's authorized keys:

```bash
mkdir -p /root/.ssh
chmod 700 /root/.ssh
nano /root/.ssh/authorized_keys
```

Paste the copied key as one complete line. Save in nano with **Ctrl+O**, Enter, then **Ctrl+X**. Set ownership and permissions:

```bash
chown -R root:root /root/.ssh
chmod 600 /root/.ssh/authorized_keys
```

Keep the web console open. From a **new PowerShell window** on your PC, test SSH using the matching private key and the Droplet IPv4:

```powershell
ssh -i "$env:USERPROFILE\.ssh\medvoice_droplet" root@<DROPLET_IPV4>
```

Replace the key filename if yours differs. If you set a passphrase, enter it when prompted. Continue with the web console if this SSH test fails; you can troubleshoot the key later without blocking deployment setup.

## 5. Initial Ubuntu server setup

Run the following in the web console as root. Update packages and create the non-root `deploy` administrator:

```bash
apt update && apt upgrade -y
adduser deploy
usermod -aG sudo deploy
```

Copy the authorized public key from root to the deploy account:

```bash
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
cp /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 600 /home/deploy/.ssh/authorized_keys
```

Keep the web console open and test the non-root login from PowerShell:

```powershell
ssh -i "$env:USERPROFILE\.ssh\medvoice_droplet" deploy@<DROPLET_IPV4>
```

After this succeeds, use the `deploy` account for the remaining server setup. You can continue in the web console or connect from PowerShell over SSH.

Configure UFW as a second firewall. Add SSH before enabling it to avoid locking yourself out:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
sudo ufw status verbose
```

Keep the DigitalOcean Cloud Firewall rules and UFW rules consistent. UFW should not allow port 4000 publicly. DigitalOcean Cloud Firewall and the server's firewall are separate layers.

## 6. Install Node.js, Nginx, Git, and PM2

The project should use a current Node.js LTS release (Node 22 or newer):

```bash
sudo apt install -y ca-certificates curl gnupg git nginx
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node --version
npm --version
sudo npm install --global pm2
```

## 7. Set up the database: Atlas or local MongoDB

Choose one option below. **Atlas is the simpler managed option.** If you prefer MongoDB installed on this Droplet, use the local MongoDB option. The API connects to whichever database is set in `MONGODB_URI` in its `.env` file.

### Option A: MongoDB Atlas

In Atlas, open **Security → Network Access → IP Access List** and add the Droplet's public IPv4 as a `/32` entry. Add your workstation's current public IP separately if MongoDB Compass will connect directly from your computer. Do not use `0.0.0.0/0` for a production database.

Create a dedicated database user for the API, with access only to the `medvoice` database if your Atlas configuration supports that scope. Use that username/password in `MONGODB_URI`. URL-encode special characters in the password (for example, `@` becomes `%40`).

Atlas requires the source IP to be on the project's IP access list and a database user to exist. See [MongoDB's Atlas + Compass instructions](https://www.mongodb.com/docs/atlas/compass-connection/).

Use the Atlas URI in the API `.env`, for example:

```dotenv
MONGODB_URI=mongodb+srv://<DB_USER>:<URL_ENCODED_PASSWORD>@<ATLAS_CLUSTER>/medvoice?retryWrites=true&w=majority
```

### Option B: Install MongoDB Community Server on this Droplet

These commands are for the Ubuntu 24.04 LTS Droplet from the official MongoDB 8.0 APT repository. Run them as the `deploy` user with `sudo`:

```bash
sudo apt-get install -y gnupg curl
curl -fsSL https://pgp.mongodb.com/server-8.0.asc | sudo gpg -o /usr/share/keyrings/mongodb-server-8.0.gpg --dearmor
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/8.0 multiverse" | sudo tee /etc/apt/sources.list.d/mongodb-org-8.0.list
sudo apt-get update
sudo apt-get install -y mongodb-org
sudo systemctl enable --now mongod
sudo systemctl status mongod --no-pager
```

The default MongoDB config binds to localhost (`127.0.0.1`), which is what we want here: the API on the same Droplet can connect, but MongoDB is not exposed to the internet. Do not add port 27017 to either firewall and do not change `bindIp` to `0.0.0.0`.

Create a database user with access to the app database. Open the shell:

```bash
mongosh
```

At the `mongosh` prompt, create the database-scoped user (replace the placeholders with a strong unique username/password):

```javascript
use admin
db.createUser({ user: "<DB_USER>", pwd: "<STRONG_DB_PASSWORD>", roles: [{ role: "readWrite", db: "medvoice" }] })
exit
```

Then turn on authorization. Edit `/etc/mongod.conf`:

```bash
sudo nano /etc/mongod.conf
```

Under the existing `security:` section, set:

```yaml
security:
  authorization: enabled
```

Keep the existing `net.bindIp: 127.0.0.1` value. If there is already a `security:` section, add `authorization: enabled` underneath it rather than creating a duplicate. Restart and verify:

```bash
sudo systemctl restart mongod
sudo systemctl status mongod --no-pager
mongosh --quiet --eval 'db.runCommand({ ping: 1 })' 'mongodb://<DB_USER>:<URL_ENCODED_PASSWORD>@127.0.0.1:27017/medvoice?authSource=admin'
```

Use this URI in the API's production `.env`:

```dotenv
MONGODB_URI=mongodb://<DB_USER>:<URL_ENCODED_PASSWORD>@127.0.0.1:27017/medvoice?authSource=admin
```

URL-encode reserved password characters (for example, `@` becomes `%40`). MongoDB's default localhost binding and service commands are documented in [MongoDB's Ubuntu Community installation guide](https://www.mongodb.com/docs/v8.0/tutorial/install-mongodb-on-ubuntu/). With local MongoDB, Compass on your PC cannot connect directly over the public network; use an SSH tunnel or use Atlas for remote administration.

## 8. Deploy the API code

The API repository must be accessible to the Droplet. For a private GitHub repository, configure a read-only deploy key, then clone using its SSH URL. Example:

```bash
sudo mkdir -p /var/www/medvoice-api
sudo chown deploy:deploy /var/www/medvoice-api
git clone https://github.com/ChrisOwuor/medvoice-api.git /var/www/medvoice-api
cd /var/www/medvoice-api
npm ci
```

Copy the production template to the untracked `.env` on the Droplet, then replace every placeholder:

```bash
cp .env.production.example .env
nano .env
chmod 600 .env
```

Set at least these real values in `.env`:

```dotenv
NODE_ENV=production
PORT=4000
MONGODB_URI=mongodb+srv://<DB_USER>:<URL_ENCODED_PASSWORD>@<ATLAS_CLUSTER>/medvoice?retryWrites=true&w=majority
JWT_SECRET=<LONG_RANDOM_SECRET_AT_LEAST_32_CHARACTERS>
CLIENT_ORIGIN=https://<YOUR_VERCEL_PROJECT>.vercel.app
COOKIE_SAME_SITE=none
ADMIN_EMAIL=<YOUR_ADMIN_EMAIL>
ADMIN_PASSWORD=<STRONG_ADMIN_PASSWORD>
```

The local template is [`.env.example`](.env.example); production uses [`.env.production.example`](.env.production.example). Both list the same settings with environment-appropriate comments and values. Optional `CLOUDFLARE_TURN_KEY_ID` and `CLOUDFLARE_TURN_KEY_SECRET` belong only on the backend. Add both together to enable Cloudflare TURN credentials; do not add them to Vercel. For generating a strong `JWT_SECRET` on Ubuntu:

```bash
openssl rand -base64 48
```

Build and seed the admin user (the seed script is safe to rerun if the account already exists):

```bash
npm run build
npm run seed
```

Run `npm run seed` after creating the environment file so dotenv loads the production `MONGODB_URI` and admin credentials.

Test the server locally on the Droplet:

```bash
npm start
```

In another SSH session, check the local health route:

```bash
curl -i http://127.0.0.1:4000/api/health
```

Stop the foreground process with Ctrl+C. Start the API under PM2 and configure it to start after reboot:

```bash
cd /var/www/medvoice-api
pm2 start npm --name medvoice-api -- start
pm2 startup
```

PM2 will print a `sudo ...` command. Copy and run the exact command it prints, then save the process list:

```bash
pm2 save
pm2 status
pm2 logs medvoice-api --lines 100
```

PM2's startup hook restores the saved process list after a reboot. See [PM2 startup hook docs](https://pm2.io/docs/runtime/guide/startup-hook/).

## 9. Configure Nginx for Express and Socket.IO

Create an Nginx site file (replace hostname):

```bash
sudo nano /etc/nginx/sites-available/medvoice-api
```

Use this config:

```nginx
server {
    listen 80;
    listen [::]:80;
    server_name api.<YOUR_DOMAIN>;

    client_max_body_size 105m;

    location / {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
        proxy_buffering off;
    }
}
```

Enable and validate it:

```bash
sudo ln -s /etc/nginx/sites-available/medvoice-api /etc/nginx/sites-enabled/medvoice-api
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
```

`client_max_body_size` is above the API's 100 MB upload cap so Nginx does not reject files before Express handles them. The upgrade headers and HTTP/1.1 proxy support Socket.IO WebSocket transport.

## 10. Enable HTTPS with Let's Encrypt

First verify DNS points to the Droplet and ports 80/443 are allowed in both firewalls. Then install Certbot and issue the certificate:

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d api.<YOUR_DOMAIN>
```

Follow the prompts and choose the HTTP-to-HTTPS redirect. Verify renewal configuration:

```bash
sudo certbot renew --dry-run
sudo nginx -t
sudo systemctl status nginx --no-pager
```

Certbot configures Nginx and renewal. See [DigitalOcean's Certbot guide](https://www.digitalocean.com/community/tutorials/how-to-secure-nginx-with-let-s-encrypt-on-ubuntu-22-04).

## 11. Deploy the frontend to Vercel

Push the frontend repository to GitHub/GitLab/Bitbucket, then import it in Vercel. Choose:

- Framework preset: **Vite**
- Root directory: frontend repository root
- Build command: `npm run build`
- Output directory: `dist`
- Production environment variable: `VITE_API_URL=https://api.<YOUR_DOMAIN>/api`

The frontend repository includes `vercel.json` for SPA deep links and same-origin API/Socket.IO proxying. On Vercel, set Production `VITE_API_URL=/api`. The `/api/*` and `/socket.io/*` rewrites forward to the Droplet. Vite variables prefixed with `VITE_` are public in the built frontend, so only put public configuration there—no secrets. Redeploy after adding or changing environment variables.

After Vercel assigns a production domain, set the API's `CLIENT_ORIGIN` to that exact origin (scheme + hostname, no path or trailing slash), e.g. `https://medvoice.vercel.app`. If using a custom frontend domain, set `CLIENT_ORIGIN` to that domain instead. Restart the API after changing `.env`:

```bash
pm2 restart medvoice-api --update-env
```

The frontend and API are on different sites in this setup, so `COOKIE_SAME_SITE=none` and HTTPS are needed for the browser's login cookie. CORS credentials are already enabled by the API.

## 12. MongoDB Compass setup

Compass runs on your Windows workstation. Choose the section matching the database option from Step 7.

### If using Atlas

1. Add your current workstation public IP to **Security → Network Access → IP Access List** (in addition to the Droplet IP).
2. In Atlas, go to **Database → Connect → Compass** and copy the Compass URI.
3. Open Compass on Windows, paste the URI, replace the password placeholder, and connect.
4. Select the `medvoice` database to view users, rooms, recordings, wallets, transactions, and withdrawals.

### If using local MongoDB on the Droplet

Keep MongoDB bound to `127.0.0.1` and port 27017 closed in both firewalls. From PowerShell, create an SSH tunnel using your key and Droplet IP:

```powershell
ssh -i "$env:USERPROFILE\.ssh\medvoice_droplet" -N -L 27018:127.0.0.1:27017 deploy@<DROPLET_IPV4>
```

Keep that terminal running while you use Compass. In Compass, connect to:

```text
mongodb://<DB_USER>:<URL_ENCODED_PASSWORD>@localhost:27018/medvoice?authSource=admin
```

The tunnel forwards your local port 27018 over authenticated SSH to MongoDB's localhost port on the Droplet. Stop the tunnel with Ctrl+C when finished.

## 13. First deployment verification

Run these from your workstation after DNS and HTTPS are ready:

```powershell
Invoke-RestMethod https://api.<YOUR_DOMAIN>/api/health
```

Expected response includes `ok: true`. Then verify in a browser:

1. Open the Vercel production URL and register a test account.
2. Refresh `/dashboard` directly to check SPA routing.
3. Log out and in again to verify the secure cross-site cookie.
4. Create a room in one account and join from another browser/account.
5. Confirm audio, make a short call, end it, and verify its recording is uploaded.
6. Check wallet and admin pages.
7. Test microphone permission and WebSocket connectivity from a second network. TURN relay requires Cloudflare credentials and should be verified on a restrictive network.

Check service state and logs:

```bash
pm2 status
pm2 logs medvoice-api --lines 100
sudo nginx -t
sudo systemctl status nginx --no-pager
sudo tail -n 100 /var/log/nginx/error.log
```

## 14. Routine deployment updates

From the backend directory on the Droplet:

```bash
cd /var/www/medvoice-api
git pull --ff-only
npm ci
npm run build
pm2 restart medvoice-api --update-env
pm2 status
```

For frontend changes, push to the Vercel production branch; Vercel builds and deploys it. If only an environment variable changes, trigger a new deployment. Avoid running `npm run seed` on every update; run it only when the configured admin account needs to be created. Keep frontend and API code in separate Git repositories (or configure each host's project root correctly if using a monorepo).

## 15. Maintenance and common recovery

### Restart or inspect the API

```bash
pm2 restart medvoice-api
pm2 status
pm2 logs medvoice-api --lines 200
```

### Inspect Nginx and TLS

```bash
sudo nginx -t
sudo systemctl reload nginx
sudo systemctl status nginx --no-pager
sudo certbot renew --dry-run
```

### Check disk usage and audio uploads

```bash
df -h
du -sh /var/www/medvoice-api/uploads
```

Recordings are stored in `/var/www/medvoice-api/uploads`; keep that directory on persistent storage. Do not run cleanup commands against it unless you intentionally want to delete recordings.

### If the API cannot connect to MongoDB

- Verify the database user/password and URL-encode reserved characters in the password.
- For Atlas, check the IP Access List includes the Droplet's current public IP and verify the URI and cluster status.
- For local MongoDB, run `sudo systemctl status mongod --no-pager`, verify the URI uses `127.0.0.1:27017`, and check `/var/log/mongodb/mongod.log`.
- Inspect API logs with `pm2 logs medvoice-api`.

### If login is not retained in the browser

- Confirm the site uses HTTPS.
- Confirm backend `CLIENT_ORIGIN` exactly matches the frontend origin.
- Confirm backend `COOKIE_SAME_SITE=none` and restart PM2 after edits.
- Check the browser's cookie panel and ensure requests use credentials (already configured in the frontend API client).

### If Socket.IO shows disconnected

- Confirm Nginx contains the `Upgrade`, `Connection`, and `proxy_http_version 1.1` lines above.
- Check Nginx and PM2 logs.
- Ensure the frontend `VITE_API_URL` uses the HTTPS API host and redeploy it.

### If certificate issuance fails

- Check the DNS A record and remove an incorrect AAAA record.
- Confirm inbound 80 and 443 in both Cloud Firewall and UFW.
- Confirm Nginx is active and `server_name` matches the hostname exactly.
- Retry after DNS has propagated; avoid repeated issuance attempts to prevent certificate authority rate limits.

## References

- [DigitalOcean production-ready Droplet setup](https://docs.digitalocean.com/products/droplets/getting-started/recommended-droplet-setup/)
- [DigitalOcean firewall rules](https://docs.digitalocean.com/products/networking/firewalls/how-to/configure-rules/)
- [DigitalOcean Nginx + Let's Encrypt setup](https://www.digitalocean.com/community/tutorials/how-to-secure-nginx-with-let-s-encrypt-on-ubuntu-22-04)
- [MongoDB Atlas connection from Compass](https://www.mongodb.com/docs/atlas/compass-connection/)
- [MongoDB Community installation on Ubuntu](https://www.mongodb.com/docs/v8.0/tutorial/install-mongodb-on-ubuntu/)
- [PM2 startup hook](https://pm2.io/docs/runtime/guide/startup-hook/)
- [Vercel Vite deployment](https://vercel.com/docs/frameworks/frontend/vite)
