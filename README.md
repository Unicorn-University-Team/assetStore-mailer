# assetStore-mailer

Posílá e-maily o reportech z [Asset Store](https://github.com/Unicorn-University-Team/assetStore). Asset Store
běží na AWS, mailer zvlášť na VPS (k3s) na adrese **https://notify-assetstore.fellor-horo.org**.

```
Asset Store (AWS)                                   VPS, namespace assetstore-mail
community ──zjistí adresy u identity──▶ POST /v1/events ──▶ mailer ──▶ Postgres (fronta) ──▶ SMTP (Amazon SES)
             Authorization: Bearer MAILER_API_KEY
```

## API

`POST /v1/events`, hlavička `Authorization: Bearer <MAILER_API_KEY>`:

```json
{
  "type": "reportCreated | reportResolved | reportRejected",
  "report": { "id": "uuid", "assetId": "uuid | null", "assetName": "…", "reason": "copyright" },
  "assetOwner": { "status": "ACTIVE", "confirmedViolations": 2 },
  "recipients": [{ "userId": "uuid", "email": "…", "username": "…", "role": "author | owner | admin" }]
}
```

Po registraci (posílá identity):

```json
{
  "type": "userRegistered",
  "user": { "id": "uuid" },
  "recipients": [{ "userId": "uuid", "email": "…", "username": "…", "role": "user" }]
}
```

`assetOwner` jen u `reportResolved`. Odpověď **202** `{ "queued": true, "emails": 2 }`; stejná událost (typ + report)
(nebo `userRegistered` + uživatel) podruhé → `{ "queued": false }`, nic se nepošle znovu. Špatný klíč **401**, špatné tělo **400**.

| Událost | Komu (podle `role`) |
|---|---|
| `reportCreated` | `author` (potvrzení), `admin` (nový report, odkaz na `/admin/reports/:id`) |
| `reportResolved` | `author` (přijato), `owner` (počet potvrzených porušení z 5, případně zablokování) |
| `reportRejected` | `author` (zamítnuto), `owner` (zamítnuto) |
| `userRegistered` | `user` (uvítání „Welcome on board!“ s odkazem na web) |

Ostatní role se u dané události ignorují; jeden uživatel dostane k události nejvýš jeden e-mail.

`GET /health` → `{ status, database, mailer }`, `mailer` je `smtp` (posílá) nebo `log` (prázdné `SMTP_URL`, jen log).

## Jak to funguje

- Událost a její e-maily se uloží najednou (`src/models/email.model.ts`). Worker každých 5 s pošle, co je na řadě.
- Nepovedené odeslání se zkusí znovu za 1 min, 5 min, 15 min, 1 h, 3 h a 6 h, potom `failed` + `last_error`.
- E-mail se před odesláním zabere, takže ani dva běžící pody ho nepošlou dvakrát. SIGTERM dokončí rozjeté kolo.
- Na rezervované adresy (`.test`, `.example`, `.invalid`, `.localhost`, `.local`, `example.com/.net/.org`) se nic
  nevytváří (`src/deliverable.ts`): demo účty by jen vracely bounce a ty kazí reputaci SES účtu.
- Každý e-mail končí prosbou označit ho jako „Not spam“; uživatelský text je v HTML escapovaný.

## Vývoj

```bash
cp .env.example .env
docker run -d --name mailer-db -p 5433:5432 -e POSTGRES_PASSWORD=dev postgres:17-alpine
npm install && npm run db:deploy && npm run dev     # http://localhost:3000
npm test                                            # bez databáze, Prisma i SMTP jsou v testech nahrazené
```

## Nasazení (VPS, k3s + ArgoCD)

Push do `main` → CI otestuje, sestaví obraz `ghcr.io/unicorn-university-team/assetstore-mailer:<sha>`, zapíše
tag do `deploy/k8s/kustomization.yaml` a ArgoCD ho na serveru nasadí.

Jednou na serveru:

```bash
deploy/create-secrets.sh                              # hesla a API klíč (do gitu nepatří)
kubectl apply -f deploy/argocd/application.yaml       # ArgoCD začne hlídat deploy/k8s
```

DNS: `A notify-assetstore.fellor-horo.org → 185.193.66.154` v Cloudflare. Certifikát vystaví cert-manager sám.

Skutečné odesílání: `SMTP_URL='smtps://…' deploy/create-secrets.sh` (SMTP údaje z Amazon SES, odesílatel
`support@fellor-horo.org`). API klíč pro Asset Store vypíše `deploy/create-secrets.sh` na konci.

Kontrola na serveru:

```bash
kubectl -n assetstore-mail get pods
kubectl -n assetstore-mail logs deploy/assetstore-mailer --tail 50
kubectl -n assetstore-mail exec postgres-0 -- psql -U mailer -c \
  "select status, attempts, last_error, created_at from email order by created_at desc limit 10;"
```
