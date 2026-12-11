# nvchecker für das lokale AUR-Repo

Überwacht die Pakete meines lokalen AUR-Repos auf neue Upstream-Versionen
und zeigt sie in einem Cinnamon-Desklet an.

| Ordner | Inhalt |
|---|---|
| `nvchecker/` | `nvchecker.toml` – Konfiguration mit allen überwachten Paketen |
| `desklet/nvchecker@lokal/` | Cinnamon-Desklet „AUR-Updates (nvchecker)“ |
| `hook/` | Pacman-Hook, der installierte Pakete automatisch als erledigt markiert |

## Voraussetzungen

```
sudo pacman -S nvchecker
```

## Einrichten

**1. Konfiguration** in den Repo-Ordner kopieren (hier `/storage/AUR-Packages/AUR-lokal`):

```
cp nvchecker/nvchecker.toml /storage/AUR-Packages/AUR-lokal/
```

Daneben eine `keyfile.toml` mit einem GitHub-Token anlegen (classic, ohne Berechtigungen):

```toml
[keys]
github = "ghp_..."
```

```
chmod 600 /storage/AUR-Packages/AUR-lokal/keyfile.toml
```

**2. Desklet** installieren:

```
cp -r desklet/nvchecker@lokal ~/.local/share/cinnamon/desklets/
```

Cinnamon neu starten (Alt+F2, `r`), Desklet über „Desklets hinzufügen“ auf den
Desktop ziehen und in den Einstellungen den Repo-Ordner wählen.

**3. Pacman-Hook** installieren (Pfad `REPO_DIR` im Skript ggf. anpassen):

```
sudo install -Dm755 hook/nvchecker-take-hook /usr/local/bin/nvchecker-take-hook
sudo install -Dm644 hook/nvchecker-take.hook /etc/pacman.d/hooks/nvchecker-take.hook
pacman -Qq | sudo /usr/local/bin/nvchecker-take-hook   # einmaliger Abgleich
```

## Benutzung

| Befehl | Zweck |
|---|---|
| `nvchecker -c nvchecker.toml` | auf neue Versionen prüfen |
| `nvcmp -c nvchecker.toml` | Updates anzeigen |
| `nvtake -c nvchecker.toml <paket>` | Paket als erledigt markieren (macht der Hook automatisch) |

## Besonderheiten

- **chirp-next:** Der Download-Server blockt Programme (403), die Version kommt
  aus dem AUR (Epoche „1:“ wird abgeschnitten). Das Desklet vergleicht sie mit
  `pkgver` aus der eigenen PKGBUILD (Einstellung „Alte Version aus der PKGBUILD
  lesen für“).
- **claude-desktop-extra:** Die Patch-Nummer im Tag (`v…-2`) entspricht der
  `pkgrel` und bleibt erhalten; Releases ohne Patch-Nummer bekommen `-1`.
- **-git-Pakete:** Verglichen wird der Commit (`g<hash>`, 7 Zeichen).
- **Feste Versionen** (`source = "manual"`): Pakete ohne prüfbare Quelle oder
  bewusst eingefrorene Versionen (z. B. masterpdfeditor 4.3.89).

Nicht im Repo (siehe `.gitignore`): `keyfile.toml`, `old_ver.json`,
`new_ver.json` und Logdateien.
