# SKB U12 Team-App (eigener Server)

Läuft ohne Claude: Node.js 22 + SQLite, keine weiteren Abhängigkeiten.

## Starten
```
docker compose up -d --build
```
Danach erreichbar unter http://SERVER:8080

Vorher in `docker-compose.yml` **TEAM_CODE** und **ADMIN_CODE** ändern.
Ohne Angabe erzeugt der Server zufällige Codes und schreibt sie ins Log (`docker compose logs`).

## Anmeldung
- Eltern: Registrieren mit Vorname, Nachname, Passwort und Team-Code, danach Kind(er) auswählen. Die Anmeldung bleibt ein Jahr gespeichert.
- Admins (Patrick Kurzweil, Manfred Mangi, Herbert Jaksch, Dominik Rauch): zusätzlich mit Admin-Code registrieren.
- Admin-Liste später im Reiter „Admin“ änderbar.

## Daten
Alles liegt im Docker-Volume `skb-data` (SQLite-Datei `/data/app.db`). Sicherung:
```
docker compose cp skb-u12:/data/app.db ./backup.db
```
Die Startdaten (Termine, Kader) stehen in `seed.json` und werden nur beim allerersten Start geladen.

## HTTPS
Für den Betrieb im Internet einen Reverse Proxy mit HTTPS davorsetzen (z. B. Caddy oder nginx) und `COOKIE_SECURE: "1"` setzen.
Passwörter werden mit scrypt gespeichert, Zugriffsrechte prüft der Server.

## Passwort vergessen
Nicht eingebaut. Notlösung: Konto in der SQLite-Datei löschen (Tabelle `users`) und neu registrieren.
