// A read-only browser for the notebook vault at $AI_NOTEBOOK_PATH, with rendered markdown previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { exec, readTextFile, watchFolder, theme, settings, window, shared, setShared } from "herdr";

// Undefined until read, empty when the variable is not set.
let vault;
// The app's own environment keeps the values from when it started; launchd has the current one.
async function readVault() {
  vault = (await exec("launchctl", ["getenv", "AI_NOTEBOOK_PATH"])).stdout.trim();
}

function location() {
  return { cwd: vault || undefined, on: null };
}
const key = () => JSON.stringify(location());
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;
const WINDOWS = [["30m", 0.5], ["1h", 1], ["3h", 3], ["12h", 12], ["24h", 24], ["2d", 48], ["3d", 72], ["7d", 168], ["All", 0]];
// Herdr kills a script turn that runs too long without running finally, so a load can end without clearing its mark.
const LOAD_EXPIRES = 120000;
// A popup is only as tall as its content; more than any window shrinks to the height mod.json allows.
const OVERLAY_FILL = 10000;
const PREFS = "notebook.prefs";
const VIEWS = ["Folders", "Flat"];
const SORTS = ["Name", "Updated"];
const KINDS = ["All", "MD"];

// A folder takes the newest edit of any file inside it, so folders sort alongside files.
function newest(files) {
  const out = new Map();
  for (const [path, { modified }] of files ?? []) {
    // An ancestor is never older than its child, so the first one already this new ends the climb.
    for (let key = path; key && !(out.get(key) >= modified); key = key.slice(0, Math.max(0, key.lastIndexOf("/")))) out.set(key, modified);
  }
  return out;
}

async function births(root, on) {
  if (!on && window()?.platform === "windows") {
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) $root = (Get-Item -LiteralPath $p).FullName; @(Get-ChildItem -LiteralPath $root -Recurse -File -Force -ErrorAction SilentlyContinue | ForEach-Object { \"$([DateTimeOffset]::new($_.CreationTimeUtc).ToUnixTimeSeconds()) $([DateTimeOffset]::new($_.LastWriteTimeUtc).ToUnixTimeSeconds()) $($_.FullName.Substring($root.Length).TrimStart('\\'))\" }) -join \"`n\" } '" + root.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    return r.code === 0 ? parseBirths(r.stdout.replace(/\\/g, "/")) : null;
  }
  const r = await exec("sh", ["-c", 'cd "$1" && find -L . -mindepth 1 \\( -name ".*" -o -path ./_bulk \\) -prune -o -type f -exec stat -L -f "%B %m %N" {} +', "births", root], { on });
  // find exits non-zero when one subfolder is unreadable but still lists the rest.
  return r.code === 0 || r.stdout ? parseBirths(r.stdout) : null;
}

function parseBirths(stdout) {
  const out = new Map();
  for (const line of stdout.split("\n")) {
    const [birth, modified] = line.split(" ", 2), path = line.slice(birth.length + modified?.length + 2).replace(/^\.\//, "");
    if (!birth || !modified || !path || path.split("/").some(part => part.startsWith("."))) continue;
    out.set(path, { birth: Number(birth), modified: Number(modified) });
  }
  return out;
}

function shown(births, hours, now, mdOnly) {
  if ((!hours && !mdOnly) || births === null) return null;
  const since = now / 1000 - hours * 3600, out = new Set();
  for (const [path, { birth }] of births ?? []) if ((!hours || (birth > 0 && birth >= since)) && (!mdOnly || path.endsWith(".md"))) {
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) out.add(parts.slice(0, i).join("/"));
  }
  return out;
}

const DATED = /^\d{4}-\d{2}-\d{2}/;

const rank = entry => DATED.test(entry.name) ? 1 : entry.dir ? 0 : 2;

function byEntry(a, b) {
  return rank(a) - rank(b) || (rank(a) === 1 ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name));
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object { -not $_.Name.StartsWith('.') } | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    const prefs = shared(PREFS) ?? {}, recency = WINDOWS.findIndex(([label]) => label === (prefs.recency ?? "3h"));
    this.reads = 0; this.times = new Map();
    this.recency = recency >= 0 ? recency : WINDOWS.findIndex(([label]) => label === "3h");
    this.view = VIEWS.includes(prefs.view) ? prefs.view : "Flat";
    this.sort = SORTS.includes(prefs.sort) ? prefs.sort : "Updated";
    this.kind = KINDS.includes(prefs.kind) ? prefs.kind : "MD";
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.spawn(async cx => { await readVault(); this.refresh(cx); cx.notify(); });
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try { while (this.context === context) { await watchFolder(root); if (this.current(context)) this.refresh(cx); } }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort(byEntry));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    if (next !== this.context?.key) {
      const saved = cwd ? shared(PREFS) : null;
      this.context = { key: next, cwd, on }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.show(null); this.births = undefined; this.watched = null; this.error = null; this.limited = false;
      this.loading = 0;
      this.restored = saved?.file;
      if (this.restored) this.show(this.restored, cx);
    }
    if (!cwd || (this.loading && Date.now() - this.loading < LOAD_EXPIRES)) return;
    this.reread(cx);
    const context = this.context, started = Date.now();
    this.loading = started;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          try { await this.loadFolder(path, context); }
          catch (e) {
            if (!path) throw e;
            // A folder that is gone must not stop the rest of the tree from loading.
            if (this.current(context)) { this.folders.delete(path); this.entries.delete(path); }
          }
        }
        const created = await births(cwd, on).catch(() => null);
        if (!this.current(context)) return;
        this.births = created; this.times = newest(created);
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        const marks = {};
        if (top?.code === 0) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          const status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        this.marks = marks; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context && this.loading === started) this.loading = 0; cx.notify(); }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    this.savePrefs();
    cx.notify();
  }

  open(path, cx) {
    this.show(path, cx); this.savePrefs(); cx.notify();
  }

  show(path, cx) {
    this.reset(null); this.file = path; this.reads++;
    if (path && cx) this.reread(cx);
  }

  reset(error) {
    this.code?.release(); this.code = null; this.markdown = null; this.text = null; this.fileError = error;
  }

  preview(path, text) {
    this.reset(null); this.text = text;
    if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
    const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
    const value = text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text;
    if (ext === "md") { this.markdown = value; return; }
    this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, value,
      font_family: settings().font_family, font_size: 12,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
  }

  reread(cx) {
    const path = this.file, context = this.context, read = ++this.reads;
    if (!path) return;
    cx.spawn(async cx => {
      let text = null, error = null;
      try { text = await readTextFile(`${this.root}/${path}`, { on: this.on }); }
      catch { error = "Cannot preview this file (binary, too large, or unreadable)"; }
      if (read !== this.reads || this.file !== path || !this.current(context)) return;
      if (text === null && !error) {
        if (path === this.restored && this.text === null) return this.open(null, cx);
        error = "This file is no longer available";
      }
      if (error) { if (error === this.fileError && this.text === null) return; this.reset(error); }
      else if (text === this.text) return;
      else this.preview(path, text);
      cx.notify();
    });
  }

  obsidianUrl() {
    return `obsidian://open?path=${encodeURIComponent(this.file ? `${this.root}/${this.file}` : this.root)}`;
  }

  // `open file.html` uses the .html handler, which may be an editor; the https handler is the browser.
  async openInBrowser() {
    const browser = await exec("osascript", ["-l", "JavaScript", "-e",
      "ObjC.import('AppKit'); $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('https://example.com')).path.js"]);
    const path = `${this.root}/${this.file}`;
    await exec("open", browser.code === 0 && browser.stdout.trim() ? ["-a", browser.stdout.trim(), path] : [path]);
  }

  link(url, cx) {
    if (/^https?:/i.test(url)) return cx.open_url(url);
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^file:/i.test(url)) return;
    let target = url.replace(/^file:\/\//i, "").split(/[?#]/)[0];
    try { target = decodeURIComponent(target); } catch {}
    if (!target) return;
    if (!target.startsWith("/")) target = `${this.root}/${this.file.split("/").slice(0, -1).join("/")}/${target}`;
    const parts = [];
    for (const part of target.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    const root = this.root.split("/").filter(Boolean);
    if (parts.length <= root.length || root.some((part, i) => parts[i] !== part)) return;
    this.open(parts.slice(root.length).join("/"), cx);
  }

  rows(prefix, depth, out, t, visible) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.sorted(prefix, this.entries.get(prefix) ?? [])) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (visible && !visible.has(path)) continue;
      out.push(this.row(path, entry.name, entry.dir, depth, t));
      if (entry.dir && this.folders.has(path)) this.rows(path, depth + 1, out, t, visible);
    }
    return out;
  }

  byUpdated(a, b) {
    return (this.times.get(b) ?? 0) - (this.times.get(a) ?? 0) || a.localeCompare(b);
  }

  sorted(prefix, entries) {
    const path = name => prefix ? `${prefix}/${name}` : name;
    return this.sort === "Updated" ? [...entries].sort((a, b) => this.byUpdated(path(a.name), path(b.name))) : entries;
  }

  flatRows(t, visible) {
    return [...this.births ?? []].filter(([path]) => !visible || visible.has(path))
      .sort(([a], [b]) => this.sort === "Updated" ? this.byUpdated(a, b) : a.localeCompare(b)).slice(0, TOTAL)
      .map(([path]) => this.row(path, path, false, 0, t));
  }

  row(path, name, dir, depth, t) {
    const open = this.folders.has(path), mark = this.marks[`${this.root}/${path}`];
    return h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
      .hover(s => s.bg(t.hover))
      .on_hover((hovered, cx) => { if (hovered) this.hovered = path; else if (this.hovered === path) this.hovered = null; cx.notify(); })
      .on_click((_e, cx) => dir ? this.toggle(path, cx) : this.copyPath(path, cx))
      .child(dir ? svg(`mods/notebook/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(svg(`mods/notebook/${dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
      .child(dir ? div().flex_1().min_w(0).truncate().child(name)
        : div().id(`open-${path}`).min_w(0).truncate().on_click((_e, cx) => { cx.stop_propagation(); this.open(path, cx); }).child(name))
      .when(!dir, el => el.child(div().flex_1()))
      .when(!dir && this.copied === path, el => el.child(div().text_size(11).text_color(t.dim).child("Copied")))
      .when(!dir && this.hovered === path && this.copied !== path, el => el.child(svg("mods/notebook/copy.svg").size(13).flex_none().text_color(t.dim)))
      .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark)));
  }

  option(id, name, active, pick, t) {
    return div().id(id).cursor_pointer().text_color(active ? t.foreground : t.dim).when(active, s => s.font_semibold()).hover(s => s.text_color(t.foreground))
      .on_click((_e, cx) => { pick(); this.savePrefs(); cx.notify(); }).child(name);
  }

  copyPath(path, cx) {
    cx.write_to_clipboard(`${this.root}/${path}`);
    this.copied = path; cx.notify();
    cx.timer.after(1500, cx => { if (this.copied === path) { this.copied = null; cx.notify(); } });
  }

  savePrefs() {
    setShared(PREFS, { recency: WINDOWS[this.recency][0], view: this.view, sort: this.sort, kind: this.kind, file: this.file, folders: [...this.folders] });
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    const t = theme(), [label, hours] = WINDOWS[this.recency], html = !this.on && /\.html?$/i.test(this.file ?? "");
    const visible = this.file ? null : shown(this.births, hours, Date.now(), this.kind === "MD");
    const rows = this.file ? [] : this.view === "Flat" ? this.flatRows(t, visible) : this.rows("", 0, [], t, visible);
    return v_flex().id("files").w_full().h(OVERLAY_FILL).min_h(0).flex_shrink(1).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => this.open(null, cx)).child("←")))
        .child(div().font_semibold().child("Notebook"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(html, el => el.child(div().id("nb-browser").cursor_pointer().text_size(12).text_color(t.muted).hover(s => s.text_color(t.foreground))
          .on_click(() => this.openInBrowser().catch(() => {})).child("Browser ↗")))
        .when(Boolean(this.root) && !html, el => el.child(div().id("nb-obsidian").cursor_pointer().text_size(12).text_color(t.muted).hover(s => s.text_color(t.foreground))
          .on_click(() => exec("open", [this.obsidianUrl()]).catch(() => {})).child("Obsidian ↗"))))
      .when(!this.file, el => el.child(h_flex().h(30).flex_none().px(14).gap(12).items_center().border_b(1).border_color(t.border).text_size(12)
        .children(WINDOWS.map(([name], i) => div().id(`nb-window-${name}`).cursor_pointer()
          .text_color(i === this.recency ? t.foreground : t.dim).when(i === this.recency, s => s.font_semibold()).hover(s => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.recency = i; this.savePrefs(); cx.notify(); }).child(name)))
        .child(div().flex_1())
        .children(SORTS.map(name => this.option(`nb-sort-${name}`, name, name === this.sort, () => { this.sort = name; }, t)))
        .child(div().text_color(t.border).child("|"))
        .children(KINDS.map(name => this.option(`nb-kind-${name}`, name, name === this.kind, () => { this.kind = name; }, t)))
        .child(div().text_color(t.border).child("|"))
        .children(VIEWS.map(name => this.option(`nb-view-${name}`, name, name === this.view, () => { this.view = name; }, t)))))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(rows)
        .when(Boolean(this.error) || !rows.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (vault === "" ? "AI_NOTEBOOK_PATH is not set" : this.loading || !this.root ? "Loading files…" : hours ? `No files created in the past ${label}` : "No files"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.markdown != null ? v_flex().id("notebook-doc").flex_1().min_h(0).overflow_y_scrollbar().p(12)
        .child(TextView.markdown(`nb-${this.file}`, this.markdown).selectable(true).on_link_click((url, cx) => this.link(url, cx)))
        : this.code ? Editor.new(this.code).flex_1().min_h(0) : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
