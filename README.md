# 🥂 Nytårsmenu – afstemning

En lille afstemningsapp til at vælge takeaway-menu til nytårsaften.

- Hver person vælger sit navn (intet login) og fordeler **præcis 26 point** på menuerne, **maks 8 pr. menu** (0 er tilladt).
- Stemmen låses, når den er afgivet (én stemme pr. navn).
- Resultatet er skjult, indtil admin lukker afstemningen med et kodeord.
- Vinder = flest point. Ved lighed vinder menuen, som **flest personer** gav point. Er der stadig lighed, vises det som uafgjort.

**Arkitektur:** Statisk side på GitHub Pages (`index.html`, `app.js`, `style.css`, `config.js`) + Google Apps Script som JSON-API (`apps-script/Code.gs`) med et Google Sheet som database.

Uden backend-URL kører siden i **demo-tilstand** (data gemmes kun i browseren, admin-kodeord `demo`). Demo kan også tvinges med `?demo` i URL'en.

---

## 1. Google Sheet + Apps Script

1. Opret et nyt Google Sheet, fx "Nytårsmenu".
2. Vælg **Udvidelser → Apps Script**.
3. Slet indholdet i `Code.gs` og indsæt indholdet af [`apps-script/Code.gs`](apps-script/Code.gs). Gem.
4. Vælg funktionen **`setup`** i menuen øverst og klik **Kør**. Godkend adgangen (Google advarer om en "ikke-verificeret app" – det er dit eget script: *Avanceret → Gå til …*).
   Arket får nu fanerne `Config`, `Deltagere`, `Menuer` og `Stemmer`.
5. **Admin-kodeord:** Klik på tandhjulet (**Projektindstillinger**) → **Script Properties** → *Tilføj egenskab*:
   - Egenskab: `ADMIN_PASSWORD`
   - Værdi: dit hemmelige kodeord
   Kodeordet ligger kun her – aldrig i repoet.
6. **Deploy:** **Implementer → Ny implementering** → type **Webapp**:
   - *Udfør som:* **Mig**
   - *Hvem har adgang:* **Alle**
   Klik **Implementer** og kopiér **Webapp-URL'en** (slutter på `/exec`).
   > Hvis `setup` fejler med *Cannot read properties of null*, er scriptet ikke bundet til arket. Sæt så `SHEET_ID` øverst i `Code.gs` til arkets ID.
7. Indsæt URL'en i [`config.js`](config.js) i stedet for `PASTE_APPS_SCRIPT_WEB_APP_URL_HERE` og commit.

> **Ændrer du senere i `Code.gs`:** brug **Implementer → Administrer implementeringer → ✏️ → Version: Ny version**. Så bevares samme URL.

## 2. GitHub Pages

1. Repoet skal være **offentligt** (gratis GitHub Pages).
2. **Settings → Pages → Build and deployment:** *Source* = **Deploy from a branch**, *Branch* = `main` / `(root)`. Gem.
3. Efter et minut ligger siden på `https://bhojland-dev.github.io/new-year-2025/`.

## 3. Indhold: deltagere, menuer og deadline

Udfyld direkte i arket:

| Fane | Kolonner | Eksempel |
|---|---|---|
| `Config` | Nøgle, Værdi | `titel` = Nytårsmenu 2026 · `deadline` = 20-12-2026 20:00 · `status` = åben |
| `Deltagere` | Navn | Anna |
| `Menuer` | Id, Navn, Link | m1, Restaurant Guldkant, https://… |

- `Id` skal være unik og må ikke ændres, når der er stemt.
- `deadline` vises kun som information; afstemningen lukkes manuelt.

…eller via API'et (kræver admin-kodeord). Alle felter er valgfrie; deltagere/menuer kan kun ændres, før nogen har stemt:

```bash
curl -L -H 'Content-Type: text/plain' "$API_URL" -d '{
  "action": "config",
  "password": "…",
  "title": "Nytårsmenu 2026",
  "deadline": "2026-12-20T20:00:00+01:00",
  "participants": ["Anna", "Bo"],
  "menus": [{"name": "Restaurant Guldkant", "link": "https://…"}]
}'
```

## 4. Luk afstemningen og vis resultatet

- Klik **Admin** nederst på siden, skriv kodeordet og klik **Luk afstemningen**. Samme sted kan den genåbnes.
- **Nødløsning:** skriv `lukket` i `Config` → `status` i arket.

Ved afstemning kan man valgfrit angive en mail og få en kvittering sendt fra admins Gmail (mailen gemmes ikke). Det kræver, at scriptet er godkendt til at sende mail.

Fejlstemmer kan rettes ved at slette personens rækker i fanen `Stemmer`.

## API

| Metode | Body / query | Svar |
|---|---|---|
| `GET ?action=state` | – | titel, deadline, status, deltagere (+ har stemt), menuer, resultat (kun når lukket) |
| `POST` `{"action":"vote","name","points":{menuId:point}}` | | ny state |
| `POST` `{"action":"close"/"reopen","password"}` | | ny state |
| `POST` `{"action":"config","password",…}` | | ny state |

POST sendes som `text/plain` for at undgå CORS-preflight.

## Test

```bash
node --test tests/*.test.js
```
