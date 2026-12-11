// AUR-Updates (nvchecker) – Cinnamon-Desklet
// Startet nvchecker im Repo-Ordner und zeigt alle Pakete an,
// deren neue Version (newver) von der übernommenen (oldver) abweicht.

const Desklet = imports.ui.desklet;
const Settings = imports.ui.settings;
const Tooltips = imports.ui.tooltips;
const Mainloop = imports.mainloop;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;

const COLOR_KEYS = ["bg", "title", "status", "accent", "grid", "name", "old", "new", "ok", "error", "untracked"];
const COLOR_DEFAULTS = {
    bg: [42, 42, 42], title: [238, 238, 238], status: [200, 200, 200],
    accent: [230, 160, 20], grid: [85, 85, 85], name: [238, 238, 238],
    old: [170, 170, 170], new: [138, 226, 52], ok: [138, 226, 52], error: [239, 108, 108],
    untracked: [230, 160, 20]
};

function readText(path) {
    try {
        let [ok, bytes] = GLib.file_get_contents(path);
        if (!ok) return null;
        if (typeof TextDecoder !== "undefined")
            return new TextDecoder("utf-8").decode(bytes);
        return imports.byteArray.toString(bytes);
    } catch (e) {
        return null;
    }
}

// nvchecker-Versionsdatei lesen (Format 2 und altes Format)
function readVersions(path) {
    let text = readText(path);
    if (!text) return {};
    try {
        let j = JSON.parse(text);
        let result = {};
        if (j && j.version === 2 && j.data) {
            for (let name in j.data) {
                let v = j.data[name];
                result[name] = (v && typeof v === "object") ? v.version : v;
            }
        } else {
            for (let name in j) result[name] = j[name];
        }
        return result;
    } catch (e) {
        return {};
    }
}

// "rgb(r,g,b)", "rgba(r,g,b,a)" oder "#rrggbb" -> [r, g, b]
function parseColor(str, fallback) {
    if (str) {
        let m = String(str).match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
        if (m) return [Number(m[1]), Number(m[2]), Number(m[3])];
        let h = String(str).match(/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i);
        if (h) return [parseInt(h[1], 16), parseInt(h[2], 16), parseInt(h[3], 16)];
    }
    return fallback;
}

function NvcheckerDesklet(metadata, deskletId) {
    this._init(metadata, deskletId);
}

NvcheckerDesklet.prototype = {
    __proto__: Desklet.Desklet.prototype,

    _init: function (metadata, deskletId) {
        Desklet.Desklet.prototype._init.call(this, metadata, deskletId);

        this._running = false;
        this._timer = 0;
        this._startTimer = 0;
        this._refreshTimer = 0;
        this._monitors = [];
        this._lastCheck = null;
        this._errorNames = [];

        this.settings = new Settings.DeskletSettings(this, metadata.uuid, deskletId);
        this.settings.bind("repo-dir", "repoDir", () => this._onDirChanged());
        this.settings.bind("config-file", "configFile", () => this._onDirChanged());
        this.settings.bind("pkgbuild-packages", "pkgbuildPackages", () => this._refresh());
        this.settings.bind("ignore-packages", "ignorePackages", () => this._refresh());
        this.settings.bind("interval-minutes", "intervalMinutes", () => this._schedule());
        this.settings.bind("check-on-start", "checkOnStart", null);
        this.settings.bind("width", "boxWidth", () => this._restyle());
        this.settings.bind("font-size", "fontSize", () => this._restyle());
        this.settings.bind("bg-opacity", "bgOpacity", () => this._restyle());
        this.settings.bind("max-rows", "maxRows", () => this._restyle());
        this.settings.bind("overflow-mode", "overflowMode", () => this._restyle());
        for (let key of COLOR_KEYS)
            this.settings.bind("color-" + key, "color_" + key, () => this._restyle());

        this._buildUi();
        this._menu.addAction("Jetzt prüfen", () => this._runCheck());

        this._onDirChanged();
        this._schedule();

        if (this.checkOnStart) {
            this._startTimer = Mainloop.timeout_add_seconds(60, () => {
                this._startTimer = 0;
                this._runCheck();
                return false;
            });
        }
    },

    // ---------- Oberfläche ----------

    _rgb: function (key) {
        let c = parseColor(this["color_" + key], COLOR_DEFAULTS[key]);
        return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")";
    },

    _buildUi: function () {
        // Gesamte Fläche (wie das Muster: eine dunkle, abgerundete Fläche)
        this._box = new St.BoxLayout({ vertical: true });

        // Kopfzeile: links Titel + Anzahl, rechts Uhrzeit + Aktualisieren
        this._header = new St.BoxLayout({ vertical: false, reactive: true });
        this._title = new St.Label({ text: "AUR-Updates" });
        this._count = new St.Label({ text: "" });
        this._time = new St.Label({ text: "" });
        this._refreshIcon = new St.Label({ text: "⟳" });
        this._button = new St.Button({ child: this._refreshIcon, reactive: true, can_focus: true });
        this._button.connect("clicked", () => this._runCheck());
        this._tooltip = new Tooltips.Tooltip(this._header, "");

        this._header.add_actor(this._title);
        this._header.add_actor(this._count);
        this._header.add_actor(new St.Bin({ x_expand: true }));
        this._header.add_actor(this._time);
        this._header.add_actor(this._button);

        // Liste im farbigen Rahmen (bei Bedarf scrollbar)
        this._frame = new St.BoxLayout({ vertical: true });
        this._scroll = new St.ScrollView({ x_fill: true, y_fill: true });
        let policy = St.PolicyType || imports.gi.Gtk.PolicyType;
        this._scroll.set_policy(policy.NEVER, policy.AUTOMATIC);
        this._list = new St.BoxLayout({ vertical: true, x_expand: true });
        // Standard: Liste direkt im Rahmen; nur beim Scrollen in die ScrollView
        this._frame.add_actor(this._list);

        // Fehlerzeile unter dem Rahmen
        this._errors = new St.Label({ text: "" });
        this._errors.clutter_text.line_wrap = true;
        this._errors.hide();

        this._box.add_actor(this._header);
        this._box.add_actor(this._frame);
        this._box.add_actor(this._errors);

        // Hinweis auf Paketordner, die nvchecker nicht überwacht
        this._untracked = new St.Label({ text: "", reactive: true });
        this._untracked.clutter_text.line_wrap = true;
        this._untracked.hide();
        this._untrackedTooltip = new Tooltips.Tooltip(this._untracked, "");
        this._box.add_actor(this._untracked);

        this.setContent(this._box);
        this._applyStyle();
    },

    _applyStyle: function () {
        if (!this._box) return;
        let op = Math.max(0, Math.min(1, Number(this.bgOpacity)));
        let bg = parseColor(this.color_bg, COLOR_DEFAULTS.bg);
        this._box.set_style(
            "width: " + this.boxWidth + "px;" +
            "font-size: " + this.fontSize + "pt;" +
            "padding: 10px 12px 12px 12px;" +
            "border-radius: 10px;" +
            "background-color: rgba(" + bg[0] + "," + bg[1] + "," + bg[2] + "," + op + ");"
        );
        this._header.set_style("padding-bottom: 6px;");
        this._title.set_style("color: " + this._rgb("title") + ";");
        this._count.set_style("color: " + this._rgb("title") + "; padding-left: 10px;");
        this._time.set_style("color: " + this._rgb("status") + ";");
        this._button.set_style("padding-left: 8px;");
        this._refreshIcon.set_style("color: " + this._rgb("status") + ";");
        this._frame.set_style("border: 2px solid " + this._rgb("accent") + ";");
        this._errors.set_style("color: " + this._rgb("error") + "; padding-top: 6px; font-size: 0.9em;");
        this._untracked.set_style("color: " + this._rgb("untracked") + "; padding-top: 6px; font-size: 0.9em;");
    },

    _restyle: function () {
        this._applyStyle();
        this._refresh();
    },

    _separator: function () {
        let line = new St.Widget({ height: 1, x_expand: true });
        line.set_style("background-color: " + this._rgb("grid") + ";");
        this._list.add_actor(line);
    },

    _addRow: function (name, oldVer, newVer) {
        let row = new St.BoxLayout({ vertical: false, x_expand: true });
        row.set_style("padding: 4px 8px;");
        let nameLabel = new St.Label({ text: name });
        nameLabel.set_style("color: " + this._rgb("name") + ";");
        let oldLabel = new St.Label({ text: (oldVer || "–") + "  →  " });
        oldLabel.set_style("color: " + this._rgb("old") + ";");
        let newLabel = new St.Label({ text: String(newVer) });
        newLabel.set_style("color: " + this._rgb("new") + "; font-weight: bold;");
        row.add_actor(nameLabel);
        row.add_actor(new St.Bin({ x_expand: true }));
        row.add_actor(oldLabel);
        row.add_actor(newLabel);
        this._list.add_actor(row);
    },

    _addMessage: function (text, colorKey) {
        let label = new St.Label({ text: text });
        label.clutter_text.line_wrap = true;
        label.set_style("color: " + this._rgb(colorKey) + "; padding: 6px 8px;");
        this._list.add_actor(label);
        return label;
    },

    // Liste zwischen Rahmen (direkt) und ScrollView umhängen
    _useScroll: function (on) {
        let parent = this._list.get_parent();
        if (on && parent !== this._scroll) {
            if (parent) parent.remove_actor(this._list);
            this._scroll.add_actor(this._list);
            this._frame.add_actor(this._scroll);
        } else if (!on && parent !== this._frame) {
            if (parent) parent.remove_actor(this._list);
            if (this._scroll.get_parent()) this._frame.remove_actor(this._scroll);
            this._frame.add_actor(this._list);
        }
    },

    // ungefähre Zeilenhöhe in Pixel (Schrift + Abstand + Trennlinie)
    _rowHeight: function () {
        return Math.round(Number(this.fontSize) * 96 / 72 * 1.35) + 8 + 1;
    },

    // ---------- Pfade ----------

    _repoDir: function () {
        let v = this.repoDir;
        if (!v) return null;
        if (v.indexOf("file://") === 0) v = Gio.File.new_for_uri(v).get_path();
        if (v.indexOf("~") === 0) v = GLib.get_home_dir() + v.slice(1);
        return v;
    },

    _configPath: function () {
        let dir = this._repoDir();
        if (!dir) return null;
        return GLib.build_filenamev([dir, this.configFile || "nvchecker.toml"]);
    },

    // oldver/newver aus [__config__] lesen, sonst Standardnamen
    _verPaths: function () {
        let dir = this._repoDir();
        let cfg = readText(this._configPath()) || "";
        let oldM = cfg.match(/^\s*oldver\s*=\s*["']([^"']+)["']/m);
        let newM = cfg.match(/^\s*newver\s*=\s*["']([^"']+)["']/m);
        let resolve = (p) => {
            if (p.indexOf("~") === 0) p = GLib.get_home_dir() + p.slice(1);
            return GLib.path_is_absolute(p) ? p : GLib.build_filenamev([dir, p]);
        };
        return {
            oldver: resolve(oldM ? oldM[1] : "old_ver.json"),
            newver: resolve(newM ? newM[1] : "new_ver.json")
        };
    },

    // pkgver aus <Repo>/<paket>/PKGBUILD lesen
    _pkgbuildVersion: function (dir, name) {
        let text = readText(GLib.build_filenamev([dir, name, "PKGBUILD"]));
        if (!text) return null;
        let m = text.match(/^\s*pkgver=["']?([^"'\s]+)/m);
        return m ? m[1] : null;
    },

    // Paketordner (mit PKGBUILD) im Repo, die keinen Abschnitt in der
    // nvchecker.toml haben und nicht auf der Ausnahmeliste stehen
    _untrackedPackages: function (dir) {
        let cfg = readText(this._configPath()) || "";
        let known = {};
        let re = /^\s*\[([^\]]+)\]/gm;
        let m;
        while ((m = re.exec(cfg)) !== null) known[m[1].trim().replace(/^["']|["']$/g, "")] = true;
        for (let n of String(this.ignorePackages || "").split(/[,\s]+/)) if (n) known[n] = true;

        let result = [];
        try {
            let en = Gio.File.new_for_path(dir).enumerate_children(
                "standard::name,standard::type", Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null)) !== null) {
                if (info.get_file_type() !== Gio.FileType.DIRECTORY) continue;
                let name = info.get_name();
                if (name.indexOf(".") === 0 || known[name]) continue;
                if (GLib.file_test(GLib.build_filenamev([dir, name, "PKGBUILD"]), GLib.FileTest.EXISTS))
                    result.push(name);
            }
            en.close(null);
        } catch (e) {
            global.logError("nvchecker-Desklet: " + e);
        }
        return result.sort();
    },

    // ---------- Anzeige aktualisieren ----------

    _onDirChanged: function () {
        this._setupMonitors();
        this._refresh();
    },

    _setupMonitors: function () {
        for (let m of this._monitors) {
            try { m.monitor.disconnect(m.id); m.monitor.cancel(); } catch (e) { }
        }
        this._monitors = [];
        if (!this._repoDir()) return;
        // neue/gelöschte Paketordner im Repo sofort bemerken
        try {
            let dmon = Gio.File.new_for_path(this._repoDir()).monitor_directory(Gio.FileMonitorFlags.NONE, null);
            let did = dmon.connect("changed", () => this._queueRefresh());
            this._monitors.push({ monitor: dmon, id: did });
        } catch (e) {
            global.logError("nvchecker-Desklet: " + e);
        }
        let paths = this._verPaths();
        for (let p of [paths.oldver, paths.newver, this._configPath()]) {
            try {
                let mon = Gio.File.new_for_path(p).monitor_file(Gio.FileMonitorFlags.NONE, null);
                let id = mon.connect("changed", () => this._queueRefresh());
                this._monitors.push({ monitor: mon, id: id });
            } catch (e) {
                global.logError("nvchecker-Desklet: " + e);
            }
        }
    },

    _queueRefresh: function () {
        if (this._refreshTimer) return;
        this._refreshTimer = Mainloop.timeout_add(500, () => {
            this._refreshTimer = 0;
            this._refresh();
            return false;
        });
    },

    _fileTime: function (path) {
        try {
            let info = Gio.File.new_for_path(path).query_info("time::modified", Gio.FileQueryInfoFlags.NONE, null);
            return GLib.DateTime.new_from_unix_local(info.get_attribute_uint64("time::modified"));
        } catch (e) {
            return null;
        }
    },

    _formatTime: function (dt) {
        if (!dt) return "–";
        let now = GLib.DateTime.new_now_local();
        let sameDay = now.format("%Y%m%d") === dt.format("%Y%m%d");
        return dt.format(sameDay ? "%H:%M" : "%d.%m. %H:%M");
    },

    _refresh: function () {
        if (!this._frame) return;
        this._list.destroy_all_children();
        this._scroll.set_style("");
        // Liste auf volle Breite im Rahmen ziehen (Breite minus Innenabstand und Rahmen)
        let inner = Number(this.boxWidth) - 24 - 4;
        this._frame.set_style("border: 2px solid " + this._rgb("accent") + "; width: " + inner + "px;");
        this._list.set_style("width: " + inner + "px;");
        this._useScroll(false);
        this._errors.hide();
        this._untracked.hide();
        this._count.set_text("");

        let dir = this._repoDir();
        if (!dir) {
            this._time.set_text("");
            this._addMessage("Bitte in den Einstellungen den Repo-Ordner wählen.", "status");
            return;
        }
        if (!GLib.file_test(this._configPath(), GLib.FileTest.EXISTS)) {
            this._time.set_text("");
            this._addMessage((this.configFile || "nvchecker.toml") + " nicht gefunden.", "error");
            return;
        }

        let paths = this._verPaths();
        let oldV = readVersions(paths.oldver);
        // Für ausgewählte Pakete zählt die pkgver aus der eigenen PKGBUILD
        for (let n of String(this.pkgbuildPackages || "").split(/[,\s]+/)) {
            if (!n) continue;
            let pkgver = this._pkgbuildVersion(dir, n);
            if (pkgver) oldV[n] = pkgver;
        }
        let newV = readVersions(paths.newver);
        let names = Object.keys(newV).sort();
        let updates = names.filter((n) => newV[n] !== undefined && String(newV[n]) !== String(oldV[n]));

        let when = this._lastCheck || this._fileTime(paths.newver);
        this._time.set_text(this._running ? "prüfe …" : this._formatTime(when));
        this._tooltip.set_text(
            names.length + " Pakete überwacht\nStand: " +
            (when ? when.format("%d.%m.%Y %H:%M") : "noch nie") +
            "\nKlick auf ⟳ prüft sofort"
        );

        if (names.length === 0) {
            this._addMessage("Noch keine Ergebnisse – auf ⟳ klicken.", "status");
        } else if (updates.length === 0) {
            this._count.set_text("0");
            this._addMessage("✓ Alles aktuell", "ok");
        } else {
            this._count.set_text(updates.length === 1 ? "1 Update" : updates.length + " Updates");
            let max = Number(this.maxRows) || 0;
            let shown = updates;
            let rest = [];
            if (max > 0 && updates.length > max) {
                if (this.overflowMode === "scroll") {
                    this._useScroll(true);
                    this._scroll.set_style("max-height: " + (max * this._rowHeight()) + "px;");
                    // Platz für den Scrollbalken lassen
                    this._list.set_style("width: " + (inner - 12) + "px;");
                } else {
                    shown = updates.slice(0, max);
                    rest = updates.slice(max);
                }
            }
            shown.forEach((n, i) => {
                if (i > 0) this._separator();
                this._addRow(n, oldV[n], newV[n]);
            });
            if (rest.length > 0) {
                this._separator();
                let more = this._addMessage("… und " + rest.length + " weitere", "status");
                more.reactive = true;
                this._moreTooltip = new Tooltips.Tooltip(more,
                    rest.map((n) => n + "   " + (oldV[n] || "–") + " → " + newV[n]).join("\n"));
            }
        }

        let untracked = this._untrackedPackages(dir);
        if (untracked.length > 0) {
            let n = untracked.length;
            let shown = untracked.slice(0, 5).join(", ") + (n > 5 ? ", …" : "");
            this._untracked.set_text("⚠ " + (n === 1 ? "1 Paket" : n + " Pakete") +
                " nicht überwacht: " + shown);
            this._untrackedTooltip.set_text("In nvchecker.toml eintragen:\n" + untracked.join("\n"));
            this._untracked.show();
        }

        if (this._errorNames.length > 0) {
            this._errors.set_text("Fehler bei: " + this._errorNames.join(", ") + " (siehe nvchecker-fehler.log)");
            this._errors.show();
        }
    },

    // ---------- nvchecker ausführen ----------

    _setRunning: function (running) {
        this._running = running;
        this._button.reactive = !running;
        this._button.opacity = running ? 100 : 255;
        if (running) this._time.set_text("prüfe …");
    },

    _runCheck: function () {
        if (this._running) return;
        let dir = this._repoDir();
        let cfg = this._configPath();
        if (!dir || !GLib.file_test(cfg, GLib.FileTest.EXISTS)) {
            this._refresh();
            return;
        }
        let bin = GLib.find_program_in_path("nvchecker");
        if (!bin) {
            this._list.destroy_all_children();
            this._addMessage("nvchecker ist nicht installiert (sudo pacman -S nvchecker).", "error");
            return;
        }

        let argv = [bin, "-c", cfg];
        let keyfile = GLib.build_filenamev([dir, "keyfile.toml"]);
        if (GLib.file_test(keyfile, GLib.FileTest.EXISTS)) argv.push("-k", keyfile);

        this._setRunning(true);
        try {
            let launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_MERGE
            });
            launcher.set_cwd(dir);
            let proc = launcher.spawnv(argv);
            proc.communicate_utf8_async(null, null, (p, res) => {
                let out = "";
                try {
                    let [, stdout] = p.communicate_utf8_finish(res);
                    out = stdout || "";
                } catch (e) {
                    out = "Fehler: " + e;
                }
                this._finishCheck(dir, out);
            });
        } catch (e) {
            this._finishCheck(dir, "Fehler beim Start von nvchecker: " + e);
        }
    },

    _finishCheck: function (dir, output) {
        output = output.replace(/\x1b\[[0-9;]*m/g, "");
        try {
            GLib.file_set_contents(GLib.build_filenamev([dir, "nvchecker.log"]), output);
        } catch (e) { }

        let names = [];
        let re = /^\[E [^\]]*\]\s+([^:\s]+):/gm;
        let m;
        while ((m = re.exec(output)) !== null) {
            if (names.indexOf(m[1]) < 0) names.push(m[1]);
        }
        if (names.length === 0 && /^Fehler/.test(output)) names.push("nvchecker");
        this._errorNames = names;
        if (names.length > 0) this._appendErrorLog(dir, output);
        this._lastCheck = GLib.DateTime.new_now_local();

        this._setRunning(false);
        this._refresh();
    },

    // Fehlerhafte Prüfungen mit Zeitstempel sammeln (Datei max. ca. 500 KB)
    _appendErrorLog: function (dir, output) {
        let path = GLib.build_filenamev([dir, "nvchecker-fehler.log"]);
        let old = readText(path) || "";
        let stamp = GLib.DateTime.new_now_local().format("%d.%m.%Y %H:%M:%S");
        let text = old + "===== " + stamp + " =====\n" + output + "\n";
        if (text.length > 500000) text = text.slice(text.length - 500000);
        try {
            GLib.file_set_contents(path, text);
        } catch (e) { }
    },

    // ---------- Zeitplan ----------

    _schedule: function () {
        if (this._timer) {
            Mainloop.source_remove(this._timer);
            this._timer = 0;
        }
        let min = Number(this.intervalMinutes) || 0;
        if (min > 0) {
            this._timer = Mainloop.timeout_add_seconds(min * 60, () => {
                this._runCheck();
                return true;
            });
        }
    },

    on_desklet_removed: function () {
        for (let t of ["_timer", "_startTimer", "_refreshTimer"]) {
            if (this[t]) {
                Mainloop.source_remove(this[t]);
                this[t] = 0;
            }
        }
        for (let m of this._monitors) {
            try { m.monitor.disconnect(m.id); m.monitor.cancel(); } catch (e) { }
        }
        this._monitors = [];
        if (this._tooltip) this._tooltip.destroy();
        if (this.settings) this.settings.finalize();
    }
};

function main(metadata, deskletId) {
    return new NvcheckerDesklet(metadata, deskletId);
}
